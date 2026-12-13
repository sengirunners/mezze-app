import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId, ScheduledTaskId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import * as SecretRequests from "../../secrets/SecretRequests.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as Automations from "./Automations.ts";
import { ensureTables as AutomationStoreEnsure } from "./AutomationStore.ts";
import * as AutomationStore from "./AutomationStore.ts";
import * as DefinitionWrites from "./DefinitionWrites.ts";
import * as LocalTaskState from "./LocalTaskState.ts";
import * as OutcomeJudge from "./outcomeJudge.ts";
import * as ReasonJudge from "./reasonJudge.ts";
import * as Repair from "./repair.ts";
import { isNotFound, isUnclear } from "./runTargets.ts";
import * as ScopeRepos from "./scope.ts";
import { ZmPublishLookups } from "./publishLookups.ts";
import * as RecordLinks from "./RecordLinks.ts";
import { ZmAutomationRecordStore } from "./ZmStoreScheduledTasks.ts";
import { ZmScopeRepos, type ZmScopeReposShape } from "./scope.ts";
import * as ZmScheduledTaskHooks from "./ScheduledTaskHooks.ts";
import {
  type AcquireInput,
  type ApprovalAsk,
  type NoteAsk,
  acquireArgs,
  askNewArgs,
  askShowArgs,
  askWithdrawArgs,
  releaseArgs,
  statusArgs,
  requestIdFor,
  type RunTargetHandle,
  ZmRunTargets,
  type ZmRunTargetsShape,
} from "./runTargets.ts";
import { ZmError } from "@t3tools/zm-client/schema";
import * as CloudRuns from "../cloudRuns/CloudRuns.ts";
import { CloudRunError } from "../cloudRuns/contract.ts";

const NOW = "2026-11-05T12:00:00.000Z";
const TASK = ScheduledTaskId.make("task-a");

const insertTask = (
  sql: SqlClient.SqlClient,
  input: { readonly next: string | null; readonly schedule?: string },
) =>
  sql`INSERT INTO scheduled_tasks ${sql.insert({
    task_id: TASK,
    title: "nightly triage",
    prompt: "Triage",
    enabled: 1,
    schedule_json: input.schedule ?? '{"type":"interval","everyMs":3600000}',
    project_id: "project:test",
    thread_id: null,
    workspace_strategy_json: '{"type":"root"}',
    model_selection_json: '{"instanceId":"codex","model":"gpt-5"}',
    runtime_mode: "full-access",
    interaction_mode: "default",
    created_by: "user",
    creation_source: "web",
    created_at: NOW,
    updated_at: NOW,
    next_run_at: input.next,
    last_run_at: null,
    last_run_status: "never",
    last_run_error: null,
    run_count: 0,
  })}`;

/** The projection rows a launched thread has while its turn runs. */
const projectTurn = (
  sql: SqlClient.SqlClient,
  input: {
    readonly threadId: string;
    readonly messageId: string;
    readonly status: string;
    readonly completedAt?: string;
    readonly ordinal?: number;
    readonly model?: string;
    readonly continues?: string;
  },
) =>
  Effect.gen(function* () {
    yield* sql`INSERT OR IGNORE INTO orchestration_v2_projection_threads ${sql.insert({
      thread_id: input.threadId,
      project_id: "project:test",
      title: "nightly triage",
      default_provider: "codex",
      runtime_mode: "full-access",
      interaction_mode: "default",
      active_provider_thread_id: null,
      created_at: NOW,
      updated_at: NOW,
      archived_at: null,
      deleted_at: null,
      payload_json: "{}",
    })}`;
    yield* sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
      run_id: `run-of:${input.messageId}`,
      thread_id: input.threadId,
      ordinal: input.ordinal ?? 1,
      provider: "codex",
      provider_thread_id: null,
      status: input.status,
      requested_at: NOW,
      completed_at: input.completedAt ?? null,
      payload_json: JSON.stringify({
        userMessageId: input.messageId,
        ...(input.model === undefined ? {} : { modelSelection: { model: input.model } }),
        ...(input.continues === undefined ? {} : { restartContinuationOfRunId: input.continues }),
      }),
    })}
    ON CONFLICT (run_id) DO UPDATE SET status = excluded.status, completed_at = excluded.completed_at`;
  });

const runRows = (sql: SqlClient.SqlClient) =>
  sql<{
    trigger: string;
    status: string;
    thread_id: string | null;
    message_id: string | null;
    result: string | null;
    error: string | null;
    created_by: string | null;
  }>`SELECT trigger, status, thread_id, message_id, result, error, created_by FROM zm_automation_runs ORDER BY started_at`;

/** A zm that was never asked: agent tasks must not reach it. */
const noTargets: ZmRunTargetsShape = {
  acquire: () => Effect.die("no run target expected"),
  status: () => Effect.die("no run target expected"),
  release: () => Effect.die("no run target expected"),
  askNew: () => Effect.die("no ask expected"),
  askShow: () => Effect.die("no ask expected"),
  askWithdraw: () => Effect.die("no ask expected"),
  askNote: () => Effect.die("no ask expected"),
  workComment: () => Effect.die("no comment expected"),
  workShow: () => Effect.die("no bead read expected"),
  workSetStatus: () => Effect.die("no bead write expected"),
  fileWork: () => Effect.die("no bead expected"),
};

const servicesLayer = (
  launch: ThreadLaunchService.ThreadLaunchService["Service"]["launch"],
  threads: Partial<ThreadManagementService.ThreadManagementService["Service"]> = {},
  targets: ZmRunTargetsShape = noTargets,
  settings: Parameters<typeof ServerSettings.layerTest>[0] = {},
  scopes: ZmScopeReposShape = ScopeRepos.unavailable,
  cloud: Partial<CloudRuns.CloudRunsShape> | null = null,
) =>
  Layer.provideMerge(
    ScheduledTaskService.layer,
    Layer.mergeAll(
      ManagedPolicy.layerTest(),
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({ launch }),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/projects",
        isScratchProject: () => Effect.succeed(false),
      }),
      Layer.mock(ThreadManagementService.ThreadManagementService)(threads),
      Layer.mock(SecretRequests.SecretRequests)({}),
      NodeCrypto.layer,
      Scheduler.layer,
      Layer.provideMerge(
        ZmScheduledTaskHooks.layerWith,
        Layer.mergeAll(
          Layer.succeed(ZmRunTargets, targets),
          Layer.succeed(ZmScopeRepos, scopes),
          ServerSettings.layerTest(settings),
          cloud === null ? Layer.empty : Layer.mock(CloudRuns.ZmCloudRuns)(cloud),
        ),
      ),
    ),
  );

const launchThreads = (count: Ref.Ref<number>) =>
  (() =>
    Ref.updateAndGet(count, (n) => n + 1).pipe(
      Effect.map((n) => ({ threadId: ThreadId.make(`thread:${n}`) })),
    )) as unknown as ThreadLaunchService.ThreadLaunchService["Service"]["launch"];

/** Posts to a webhook task and waits until its run is recorded. */
const postTo = (
  scheduled: ScheduledTaskService.ScheduledTaskService["Service"],
  taskId: string,
  token: string,
) =>
  Effect.fn("postTo")(function* (body: string, runs: number) {
    const done = yield* scheduled.subscribeList().pipe(
      Stream.filter(({ tasks }) => (tasks[0]?.runCount ?? 0) >= runs),
      Stream.runHead,
      Effect.forkScoped,
    );
    yield* TestClock.adjust("1 second");
    yield* scheduled.triggerWebhook({
      hookId: taskId,
      token,
      method: "POST",
      path: `/api/hooks/${taskId}`,
      query: "",
      headers: { "content-type": "application/json" },
      body: new TextEncoder().encode(body),
      bodyText: body,
    });
    yield* Fiber.join(done);
  });

it.effect(
  "records a run per firing, skips while the last run is going, and ends it from the thread",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
      yield* TestClock.setTime(Date.parse(NOW));
      const launched = yield* Ref.make(0);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(servicesLayer(launchThreads(launched)));
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
            Effect.provideContext(context),
          );
          const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));

          yield* scheduled.runNow({ id: TASK });
          const [first] = yield* runRows(sql);
          assert.deepInclude(first, {
            trigger: "manual",
            status: "running",
            thread_id: "thread:1",
            created_by: "user",
          });
          const messageId = first?.message_id ?? "";
          yield* projectTurn(sql, { threadId: "thread:1", messageId, status: "running" });

          yield* TestClock.adjust("1 second");
          const overlapping = yield* Effect.exit(scheduled.runNow({ id: TASK }));
          assert.isTrue(Exit.isFailure(overlapping));
          assert.isTrue(String(overlapping).includes(ZmScheduledTaskHooks.STILL_RUNNING));
          assert.equal(yield* Ref.get(launched), 1);

          yield* projectTurn(sql, { threadId: "thread:1", messageId, status: "completed" });
          yield* sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({
            message_id: "message:answer",
            thread_id: "thread:1",
            run_id: `run-of:${messageId}`,
            node_id: null,
            role: "assistant",
            streaming: 0,
            created_at: NOW,
            updated_at: NOW,
            payload_json: JSON.stringify({
              text: "\n## 3 new Sentry issues filed.\nDetails follow.",
            }),
          })}`;
          yield* automations.tick();
          const [settled] = yield* runRows(sql);
          assert.deepInclude(settled, {
            status: "succeeded",
            result: "3 new Sentry issues filed.",
          });

          yield* TestClock.adjust("1 second");
          yield* scheduled.runNow({ id: TASK });
          assert.equal(yield* Ref.get(launched), 2);
          const { automations: listed } = yield* automations.list();
          assert.deepEqual(
            listed[0]?.runs.map((run) => run.status),
            ["running", "succeeded"],
          );
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a run a restart cut short follows the turn Mezze continues it in", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
    yield* TestClock.setTime(Date.parse(NOW));
    const launched = yield* Ref.make(0);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(servicesLayer(launchThreads(launched)));
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
          Effect.provideContext(context),
        );
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));

        yield* scheduled.runNow({ id: TASK });
        const messageId = (yield* runRows(sql))[0]?.message_id ?? "";
        const cutRunId = `run-of:${messageId}`;
        yield* projectTurn(sql, {
          threadId: "thread:1",
          messageId,
          status: "cancelled",
          completedAt: NOW,
        });
        // Shutdown recovery queues the continuation with the cancel; it starts after the restart.
        yield* sql`INSERT INTO orchestration_v2_effect_outbox ${sql.insert({
          effect_id: `effect:restart-continuation:${cutRunId}`,
          command_id: "command:recovery",
          thread_id: "thread:1",
          effect_type: "provider-runtime.continue",
          payload_json: JSON.stringify({
            type: "provider-runtime.continue",
            sourceRunId: cutRunId,
          }),
          status: "pending",
          available_at: NOW,
          created_at: NOW,
          updated_at: NOW,
        })}`;
        yield* automations.tick();
        assert.deepInclude((yield* runRows(sql))[0], { status: "running", message_id: messageId });

        const continuation = `message:restart-continuation:${cutRunId}`;
        yield* projectTurn(sql, {
          threadId: "thread:1",
          messageId: continuation,
          status: "running",
          ordinal: 2,
          continues: cutRunId,
        });
        yield* automations.tick();
        assert.deepInclude((yield* runRows(sql))[0], {
          status: "running",
          message_id: continuation,
        });

        yield* projectTurn(sql, {
          threadId: "thread:1",
          messageId: continuation,
          status: "completed",
          ordinal: 2,
          continues: cutRunId,
        });
        yield* automations.tick();
        assert.equal((yield* runRows(sql))[0]?.status, "succeeded");

        // A continuation Z3 decided not to start leaves the cut run failed.
        yield* TestClock.adjust("1 minute");
        yield* scheduled.runNow({ id: TASK });
        const secondRow = (yield* runRows(sql))[1];
        const second = secondRow?.message_id ?? "";
        yield* projectTurn(sql, {
          threadId: secondRow?.thread_id ?? "",
          messageId: second,
          status: "cancelled",
          completedAt: NOW,
        });
        yield* sql`INSERT INTO orchestration_v2_effect_outbox ${sql.insert({
          effect_id: `effect:restart-continuation:run-of:${second}`,
          command_id: "command:recovery-2",
          thread_id: secondRow?.thread_id ?? "",
          effect_type: "provider-runtime.continue",
          payload_json: "{}",
          status: "succeeded",
          available_at: NOW,
          created_at: NOW,
          updated_at: NOW,
        })}`;
        yield* automations.tick();
        assert.equal((yield* runRows(sql))[1]?.status, "failed");
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "an agent task's done conditions reach its prompt, and a run that misses them fails",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
      yield* TestClock.setTime(Date.parse(NOW));
      yield* AutomationStoreEnsure();
      yield* AutomationStore.writeMeta(TASK, {
        ...AutomationStore.DEFAULT_META,
        skills: ["sentry-triage"],
        done: ["Each new issue has a bead"],
      });
      const sent = yield* Ref.make<ReadonlyArray<string>>([]);
      const launch = ((input: { readonly initialMessage: { readonly text: string } }) =>
        Ref.update(sent, (all) => [...all, input.initialMessage.text]).pipe(
          Effect.as({ threadId: ThreadId.make("thread:1") }),
        )) as unknown as ThreadLaunchService.ThreadLaunchService["Service"]["launch"];
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(servicesLayer(launch));
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
            Effect.provideContext(context),
          );
          const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
          yield* scheduled.runNow({ id: TASK });
          const [text] = yield* Ref.get(sent);
          assert.isTrue(text?.startsWith("Use these skills for this task: sentry-triage."));
          assert.include(text ?? "", "- Each new issue has a bead");

          const messageId = (yield* runRows(sql))[0]?.message_id ?? "";
          yield* projectTurn(sql, { threadId: "thread:1", messageId, status: "completed" });
          yield* sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({
            message_id: messageId,
            thread_id: "thread:1",
            run_id: `run-of:${messageId}`,
            node_id: null,
            role: "user",
            streaming: 0,
            created_at: NOW,
            updated_at: NOW,
            payload_json: JSON.stringify({ text }),
          })}`;
          yield* sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({
            message_id: "message:answer",
            thread_id: "thread:1",
            run_id: `run-of:${messageId}`,
            node_id: null,
            role: "assistant",
            streaming: 0,
            created_at: NOW,
            updated_at: NOW,
            payload_json: JSON.stringify({ text: "Filed 2 beads.\nDONE: no (ENG-3 has no bead)" }),
          })}`;
          yield* automations.tick();
          assert.deepInclude((yield* runRows(sql))[0], {
            status: "failed",
            error: "Not done: ENG-3 has no bead",
          });
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

/** A failed turn as its adapter classified it: the error item the projection keeps. */
const failTurn = (
  sql: SqlClient.SqlClient,
  input: {
    readonly threadId: string;
    readonly messageId: string;
    /** The task's own message, or a continuation's (no task id). */
    readonly text: string;
    readonly failure: { readonly class: string; readonly message: string };
    readonly at: string;
    readonly ordinal?: number;
    readonly model?: string;
  },
) =>
  Effect.gen(function* () {
    yield* projectTurn(sql, { ...input, status: "failed", completedAt: input.at });
    yield* sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({
      message_id: input.messageId,
      thread_id: input.threadId,
      run_id: `run-of:${input.messageId}`,
      node_id: null,
      role: "user",
      streaming: 0,
      created_at: input.at,
      updated_at: input.at,
      payload_json: JSON.stringify(
        input.text === "Triage"
          ? { text: input.text, scheduledTaskId: TASK }
          : { text: input.text },
      ),
    })}`;
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items ${sql.insert({
      turn_item_id: `error-of:${input.messageId}`,
      thread_id: input.threadId,
      run_id: `run-of:${input.messageId}`,
      node_id: null,
      ordinal: 1,
      type: "error",
      status: "failed",
      updated_at: input.at,
      payload_json: JSON.stringify({
        failure: { ...input.failure, code: null, retryable: null },
      }),
    })}`;
  });

it.effect.each([
  "API Error: Can't reach the API server (ENOTFOUND)",
  "connect ECONNREFUSED 127.0.0.1:443",
  "read ECONNRESET",
  "Connection reset by peer",
])("offline provider failures do not pause the task: %s", (error) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
    yield* TestClock.setTime(Date.parse(NOW));
    const launched = yield* Ref.make(0);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(servicesLayer(launchThreads(launched)));
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
          Effect.provideContext(context),
        );
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        for (let index = 0; index < 4; index++) {
          yield* scheduled.runNow({ id: TASK });
          const row = (yield* runRows(sql)).at(-1);
          yield* failTurn(sql, {
            threadId: row?.thread_id ?? "",
            messageId: row?.message_id ?? "",
            text: "Triage",
            failure: { class: "provider_error", message: error },
            at: DateTime.formatIso(yield* DateTime.now),
          });
          yield* automations.tick();
          yield* TestClock.adjust("1 second");
        }
        assert.deepInclude((yield* automations.list()).automations[0], {
          health: "degraded",
          failureStreak: 0,
          autoPausedAt: null,
          incidentAt: null,
        });
        assert.isTrue((yield* scheduled.list()).tasks[0]?.enabled);
        assert.deepInclude((yield* runRows(sql)).at(-1), { status: "failed", error });
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "a provider failure keeps its own words on the run, for the repair and the fix agent",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
      yield* TestClock.setTime(Date.parse(NOW));
      const launched = yield* Ref.make(0);
      const refused =
        'The agent did not accept the model "grok-4.7". Choose another model for this provider, then retry.';
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(servicesLayer(launchThreads(launched)));
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
            Effect.provideContext(context),
          );
          const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
          yield* scheduled.runNow({ id: TASK });
          const row = (yield* runRows(sql)).at(-1);
          yield* failTurn(sql, {
            threadId: row?.thread_id ?? "",
            messageId: row?.message_id ?? "",
            text: "Triage",
            failure: { class: "provider_error", message: refused },
            at: DateTime.formatIso(yield* DateTime.now),
          });
          yield* automations.tick();
          assert.deepInclude((yield* runRows(sql)).at(-1), { status: "failed", error: refused });
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a task with no fallback follows an account switch, and fails once none can come", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
    yield* TestClock.setTime(Date.parse(NOW));
    yield* AutomationStoreEnsure();
    const launched = yield* Ref.make(0);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(
          servicesLayer(launchThreads(launched), {}, noTargets, {
            fallbackToAvailableAccounts: true,
          }),
        );
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
          Effect.provideContext(context),
        );
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        const limit = { class: "usage_limit", message: "You've hit your usage limit." };

        yield* scheduled.runNow({ id: TASK });
        const first = (yield* runRows(sql))[0];
        yield* failTurn(sql, {
          threadId: first?.thread_id ?? "",
          messageId: first?.message_id ?? "",
          text: "Triage",
          failure: limit,
          at: NOW,
        });
        // The switch has not landed yet: the run waits for it instead of failing.
        yield* automations.tick();
        assert.deepInclude((yield* runRows(sql))[0], { status: "running" });
        yield* projectTurn(sql, {
          threadId: first?.thread_id ?? "",
          messageId: "limit-switch:switched",
          status: "completed",
          ordinal: 2,
        });
        yield* automations.tick();
        yield* automations.tick();
        assert.deepInclude((yield* runRows(sql))[0], {
          status: "succeeded",
          message_id: "limit-switch:switched",
        });

        yield* TestClock.adjust("1 minute");
        yield* scheduled.runNow({ id: TASK });
        const second = (yield* runRows(sql))[1];
        const at = DateTime.formatIso(yield* DateTime.now);
        yield* failTurn(sql, {
          threadId: second?.thread_id ?? "",
          messageId: second?.message_id ?? "",
          text: "Triage",
          failure: limit,
          at,
        });
        yield* TestClock.adjust("11 minutes");
        yield* automations.tick();
        assert.deepInclude((yield* runRows(sql))[1], { status: "failed" });
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "an engine out of credits hands the run to the next one, and only every engine failing fails it",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
      yield* TestClock.setTime(Date.parse(NOW));
      yield* AutomationStoreEnsure();
      const sonnet = {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-sonnet-5-5",
      };
      yield* AutomationStore.writeMeta(TASK, {
        ...AutomationStore.DEFAULT_META,
        engineFallback: [sonnet],
      });
      const launches = yield* Ref.make<
        ReadonlyArray<{ readonly model: string; readonly text: string; readonly task: unknown }>
      >([]);
      const launch = ((input: {
        readonly modelSelection: { readonly model: string };
        readonly initialMessage: { readonly text: string; readonly scheduledTaskId?: string };
      }) =>
        Ref.updateAndGet(launches, (all) => [
          ...all,
          {
            model: input.modelSelection.model,
            text: input.initialMessage.text,
            task: input.initialMessage.scheduledTaskId,
          },
        ]).pipe(
          Effect.map((all) => ({ threadId: ThreadId.make(`thread:${all.length}`) })),
        )) as unknown as ThreadLaunchService.ThreadLaunchService["Service"]["launch"];
      const settles = yield* Ref.make<ReadonlyArray<unknown>>([]);
      const orchestrator = {
        dispatch: (command: { readonly threadId: string; readonly expectedLatestRunId?: string }) =>
          Ref.update(settles, (all) => [
            ...all,
            { threadId: command.threadId, latest: command.expectedLatestRunId },
          ]),
      } as unknown as Orchestrator.OrchestratorV2["Service"];
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(servicesLayer(launch));
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
            Effect.provideContext(context),
          );
          const automations = yield* Automations.makeWith.pipe(
            Effect.provideService(Orchestrator.OrchestratorV2, orchestrator),
            Effect.provideContext(context),
          );
          const lastRun = Effect.map(automations.list(), (list) => list.automations[0]?.runs[0]);

          yield* scheduled.runNow({ id: TASK });
          const firstMessage = (yield* runRows(sql))[0]?.message_id ?? "";
          yield* failTurn(sql, {
            threadId: "thread:1",
            messageId: firstMessage,
            text: "Triage",
            failure: { class: "usage_limit", message: "You have used all available credits." },
            at: NOW,
            model: "gpt-5.1",
          });
          yield* automations.tick();
          // The old thread settles first, so nothing resumes it beside the new engine.
          assert.deepEqual(yield* Ref.get(settles), [
            { threadId: "thread:1", latest: `run-of:${firstMessage}` },
          ]);
          assert.deepEqual((yield* Ref.get(launches))[1], {
            model: "claude-sonnet-5-5",
            text: "Triage",
            task: TASK,
          });
          const handedOver = (yield* runRows(sql))[0];
          assert.deepInclude(handedOver, { status: "running", thread_id: "thread:2" });

          yield* projectTurn(sql, {
            threadId: "thread:2",
            messageId: handedOver?.message_id ?? "",
            status: "completed",
          });
          yield* automations.tick();
          assert.deepInclude(yield* lastRun, {
            status: "succeeded",
            engine: "claude-sonnet-5-5",
            fellBackFrom: [
              { engine: "gpt-5.1", reason: "Out of usage: You have used all available credits." },
            ],
          });

          // Another account carries the run on in its thread: the row follows that turn.
          yield* TestClock.adjust("1 minute");
          yield* scheduled.runNow({ id: TASK });
          const third = (yield* runRows(sql))[1];
          const at = DateTime.formatIso(yield* DateTime.now);
          yield* failTurn(sql, {
            threadId: third?.thread_id ?? "",
            messageId: third?.message_id ?? "",
            text: "Triage",
            failure: { class: "usage_limit", message: "Grok usage limit reached." },
            at,
          });
          yield* projectTurn(sql, {
            threadId: third?.thread_id ?? "",
            messageId: "limit-switch:thread:3",
            status: "running",
            ordinal: 2,
          });
          yield* automations.tick();
          assert.deepInclude((yield* runRows(sql))[1], {
            status: "running",
            thread_id: "thread:3",
            message_id: "limit-switch:thread:3",
          });
          assert.lengthOf(yield* Ref.get(launches), 3);

          // Every engine fails: one failed run that names each, and no third launch.
          yield* failTurn(sql, {
            threadId: "thread:3",
            messageId: "limit-switch:thread:3",
            text: "Continue where you left off.",
            failure: { class: "permission_error", message: "Grok is signed out." },
            at,
            ordinal: 2,
          });
          yield* automations.tick();
          assert.deepEqual((yield* Ref.get(launches))[3]?.text, "Triage");
          const fourth = (yield* runRows(sql))[1];
          assert.deepInclude(fourth, { status: "running", thread_id: "thread:4" });
          yield* failTurn(sql, {
            threadId: "thread:4",
            messageId: fourth?.message_id ?? "",
            text: "Triage",
            failure: { class: "usage_limit", message: "Claude usage limit reached." },
            at,
          });
          yield* automations.tick();
          assert.lengthOf(yield* Ref.get(launches), 4);
          const failed = yield* lastRun;
          assert.equal(failed?.status, "failed");
          assert.include(failed?.error ?? "", "gpt-5 (Signed out: Grok is signed out.)");
          assert.include(failed?.error ?? "", "claude-sonnet-5-5 (Out of usage");

          // A failure no other engine fixes is not handed on.
          yield* TestClock.adjust("1 minute");
          yield* scheduled.runNow({ id: TASK });
          const fifth = (yield* runRows(sql))[2];
          yield* failTurn(sql, {
            threadId: fifth?.thread_id ?? "",
            messageId: fifth?.message_id ?? "",
            text: "Triage",
            failure: { class: "provider_error", message: "Internal error" },
            at: DateTime.formatIso(yield* DateTime.now),
          });
          yield* automations.tick();
          assert.equal((yield* lastRun)?.status, "failed");
          assert.lengthOf(yield* Ref.get(launches), 5);
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("skips a scheduled firing while the last run is going and moves to the next slot", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, { next: NOW });
    yield* TestClock.setTime(Date.parse(NOW) - 60_000);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(servicesLayer(launchThreads(yield* Ref.make(0))));
        yield* ZmScheduledTaskHooks.ZmScheduledTaskHooks.pipe(Effect.provideContext(context));
        yield* sql`INSERT INTO zm_automation_runs ${sql.insert({
          run_id: "run:earlier",
          task_id: TASK,
          trigger: "scheduled",
          status: "running",
          started_at: "2026-11-05T11:00:00.000Z",
          thread_id: "thread:earlier",
          message_id: "message:earlier",
        })}`;
        yield* projectTurn(sql, {
          threadId: "thread:earlier",
          messageId: "message:earlier",
          status: "running",
        });
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
          Effect.provideContext(context),
        );
        const moved = yield* scheduled.subscribeList().pipe(
          Stream.filter(({ tasks }) => (tasks[0]?.nextRunAt ?? NOW) > NOW),
          Stream.runHead,
          Effect.forkScoped,
        );
        yield* TestClock.adjust("70 seconds");
        yield* Fiber.join(moved);
      }),
    );
    const rows = yield* runRows(sql);
    assert.deepEqual(
      rows.map((row) => [row.trigger, row.status, row.result]),
      [
        ["scheduled", "running", null],
        ["scheduled", "skipped", ZmScheduledTaskHooks.STILL_RUNNING],
      ],
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("pauses a task after three failures in a row and counts afresh once turned back on", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
    yield* AutomationStoreEnsure();
    yield* AutomationStore.writeMeta(TASK, { ...AutomationStore.DEFAULT_META, owner: "zm-ab1.2" });
    yield* TestClock.setTime(Date.parse(NOW));
    const failingLaunch = (() =>
      Effect.die(
        new Error("provider unavailable"),
      )) as unknown as ThreadLaunchService.ThreadLaunchService["Service"]["launch"];
    const noteAsks: NoteAsk[] = [];
    const targets: ZmRunTargetsShape = {
      ...noTargets,
      askNote: (input) => {
        noteAsks.push(input);
        return Effect.succeed({ id: `ask-${noteAsks.length}` });
      },
    };
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(servicesLayer(failingLaunch, {}, targets));
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
          Effect.provideContext(context),
        );
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        for (const _ of [1, 2]) {
          yield* scheduled.runNow({ id: TASK });
          yield* TestClock.adjust("1 second");
        }
        yield* automations.tick();
        const degraded = (yield* automations.list()).automations[0];
        assert.deepInclude(degraded, { health: "degraded", failureStreak: 2 });
        const incident = degraded?.incidentAt ?? null;
        assert.isNotNull(incident);
        assert.deepEqual(noteAsks, []);

        yield* TestClock.adjust("1 second");
        yield* scheduled.runNow({ id: TASK });
        yield* automations.tick();
        const paused = (yield* automations.list()).automations[0];
        // One incident from the first failure through the pause; asking is heal's job.
        assert.deepInclude(paused, { health: "paused", failureStreak: 3, incidentAt: incident });
        assert.isNotNull(paused?.autoPausedAt ?? null);
        assert.isFalse((yield* scheduled.list()).tasks[0]?.enabled);
        assert.deepEqual(noteAsks, []);

        yield* scheduled.setEnabled({ id: TASK, enabled: true });
        yield* TestClock.adjust("1 second");
        yield* scheduled.runNow({ id: TASK });
        yield* automations.tick();
        const again = (yield* automations.list()).automations[0];
        assert.deepInclude(again, { health: "degraded", failureStreak: 1, autoPausedAt: null });
        assert.isNotNull(again?.incidentAt ?? null);
        assert.notEqual(again?.incidentAt, incident);
        assert.isTrue((yield* scheduled.list()).tasks[0]?.enabled);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "repairs a paused agent task's prompt once and runs it; a failure that day asks the owner",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
      yield* AutomationStoreEnsure();
      yield* AutomationStore.writeMeta(TASK, {
        ...AutomationStore.DEFAULT_META,
        owner: "zm-ab1.2",
      });
      yield* TestClock.setTime(Date.parse(NOW));
      const failingLaunch = (() =>
        Effect.die(
          new Error("provider unavailable"),
        )) as unknown as ThreadLaunchService.ThreadLaunchService["Service"]["launch"];
      const noteAsks: NoteAsk[] = [];
      const comments: string[] = [];
      const targets: ZmRunTargetsShape = {
        ...noTargets,
        askNote: (input) => {
          noteAsks.push(input);
          return Effect.succeed({ id: `ask-${noteAsks.length}` });
        },
        workComment: (input) => {
          comments.push(`${input.work}: ${input.body}`);
          return Effect.succeed({});
        },
      };
      const proposals: string[] = [];
      const repairer = {
        digest: () => Effect.die("no digest expected"),
        propose: (prompt: string) => {
          proposals.push(prompt);
          return Effect.succeed({
            kind: "cutoff" as const,
            prompt: "Triage at most ten issues.",
            why: "Runs ran out of time; the cutoff stops at ten.",
          });
        },
      };
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(servicesLayer(failingLaunch, {}, targets));
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
            Effect.provideContext(context),
          );
          const automations = yield* Automations.makeWith.pipe(
            Effect.provideContext(context),
            Effect.provideService(Repair.ZmAutomationModel, repairer),
          );
          for (const _ of [1, 2, 3]) {
            yield* scheduled.runNow({ id: TASK });
            yield* TestClock.adjust("1 second");
          }
          yield* automations.tick();
          assert.lengthOf(proposals, 1);
          assert.include(proposals[0], "Triage");
          const repaired = (yield* scheduled.list()).tasks[0];
          assert.deepInclude(repaired, { enabled: true, prompt: "Triage at most ten issues." });
          assert.strictEqual(repaired?.runCount, 4);
          assert.deepEqual(noteAsks, []);
          assert.lengthOf(comments, 1);
          assert.include(comments[0], "zm-ab1.2: AGENT DECISION");
          assert.include(
            comments[0],
            "Old prompt:\nTriage\n\nNew prompt:\nTriage at most ten issues.",
          );

          // The run after the repair fails too: paused again at once, and no second repair.
          yield* TestClock.adjust("1 second");
          yield* automations.tick();
          assert.lengthOf(proposals, 1);
          assert.isFalse((yield* scheduled.list()).tasks[0]?.enabled);
          assert.deepInclude((yield* automations.list()).automations[0], {
            health: "paused",
            failureStreak: 1,
          });
          assert.deepEqual(noteAsks, []);
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "a repair or digest edit the store cannot take now changes nothing and keeps its day",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
      yield* AutomationStoreEnsure();
      yield* AutomationStore.writeMeta(TASK, { ...AutomationStore.DEFAULT_META, digest: "3 runs" });
      yield* TestClock.setTime(Date.parse(NOW));
      const failingLaunch = (() =>
        Effect.die(
          new Error("provider unavailable"),
        )) as unknown as ThreadLaunchService.ThreadLaunchService["Service"]["launch"];
      const edit = { kind: "cutoff" as const, prompt: "Triage at most ten.", why: "cutoff" };
      const repairer = {
        digest: () =>
          Effect.succeed({ noOps: 0, changed: "All failed.", suggestions: [], promptEdit: edit }),
        propose: () => Effect.succeed(edit),
      };
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(servicesLayer(failingLaunch));
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
            Effect.provideContext(context),
          );
          const definitions = yield* DefinitionWrites.makeLocal.pipe(
            Effect.provideContext(context),
          );
          const automations = yield* Automations.makeWith.pipe(
            Effect.provideContext(context),
            Effect.provideService(Repair.ZmAutomationModel, repairer),
            Effect.provideService(DefinitionWrites.DefinitionWrites, {
              ...definitions,
              ready: () => Effect.succeed(false),
            }),
          );
          for (const _ of [1, 2, 3]) {
            yield* scheduled.runNow({ id: TASK });
            yield* TestClock.adjust("1 second");
          }
          yield* automations.tick();
          assert.deepInclude((yield* scheduled.list()).tasks[0], {
            enabled: false,
            prompt: "Triage",
            runCount: 3,
          });
          assert.isNull((yield* AutomationStore.readMeta(TASK)).repairedAt);
          yield* automations.digestDue();
          assert.isDefined((yield* AutomationStore.latestDigests()).get(TASK));
          assert.strictEqual((yield* scheduled.list()).tasks[0]?.prompt, "Triage");
          assert.isNull((yield* AutomationStore.readMeta(TASK)).repairedAt);
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

/** Runs of the task fail to launch; fix agents start as `fix:<n>` and are recorded. */
const healHarness = () => {
  const lanes: ThreadLaunchService.ThreadLaunchInput[] = [];
  const launch = ((input: ThreadLaunchService.ThreadLaunchInput) => {
    if (!input.commandId.startsWith("zm-automation-fix:")) {
      return Effect.die(new Error("provider unavailable"));
    }
    lanes.push(input);
    return Effect.succeed({ threadId: ThreadId.make(`fix:${lanes.length}`) });
  }) as unknown as ThreadLaunchService.ThreadLaunchService["Service"]["launch"];
  const state = {
    askStatus: "open",
    decision: null as string | null,
    beads: 0,
    beadFails: false,
    askFails: [] as Array<string | null>,
    withdrawn: [] as string[],
    /** zm work statuses by bead; a bead not listed is open. */
    beadStatus: {} as Record<string, string>,
    /** zm work titles by bead; a bead not listed is Z3's own owner item. */
    beadTitle: {} as Record<string, string>,
    statusSets: [] as string[],
    shows: 0,
    /** zm refuses this many status changes before taking one. */
    setFails: 0,
    comments: [] as string[],
    /** The project each `ask show` named. */
    shownIn: [] as Array<string | null>,
    /** What `ask show` says zm counted on a keyed card; null: a card with no repeat key. */
    repeat: null as { key: string; last_seen: string } | null,
    /** The open card zm counts a keyed ask on (as zm would); null: zm files a fresh one. */
    keyedId: null as string | null,
  };
  const noteAsks: NoteAsk[] = [];
  // zm's one ask per item and topic: an answered ask keeps its slot; only a withdrawal frees it.
  const slots = new Map<string, string>();
  const targets: ZmRunTargetsShape = {
    ...noTargets,
    fileWork: () => {
      state.beads += 1;
      return state.beadFails
        ? Effect.fail(new ZmError({ reason: "command_failed", message: "bd: no project" }))
        : Effect.succeed("zm-own1");
    },
    askNote: (input) => {
      // zm refuses a card on an item listed here.
      if (state.askFails.includes(input.work)) {
        return Effect.fail(new ZmError({ reason: "command_failed", message: "refused" }));
      }
      if (input.repeatKey !== undefined && input.repeatKey === state.repeat?.key) {
        if (state.keyedId !== null) {
          noteAsks.push(input);
          return Effect.succeed({ id: state.keyedId });
        }
      }
      const slot = `${input.work}|${input.topic}`;
      if (slots.has(slot)) {
        return Effect.fail(
          new ZmError({ reason: "command_failed", message: "conflict: this was already asked" }),
        );
      }
      noteAsks.push(input);
      const id = `ask-${noteAsks.length}`;
      slots.set(slot, id);
      return Effect.succeed({ id });
    },
    askShow: (input) => {
      state.shownIn.push(input.project);
      return Effect.succeed({
        id: input.id,
        status: state.askStatus,
        decision: state.decision === null ? null : { decision: state.decision },
        ...(state.repeat === null ? {} : { repeat: state.repeat }),
      });
    },
    askWithdraw: (input) => {
      state.withdrawn.push(input.id);
      for (const [slot, id] of slots) if (id === input.id) slots.delete(slot);
      return Effect.succeed({});
    },
    workShow: (input) => {
      state.shows += 1;
      return Effect.succeed({
        status: state.beadStatus[input.work] ?? "open",
        title: state.beadTitle[input.work] ?? "Automation: nightly triage",
      });
    },
    workSetStatus: (input) => {
      if (state.setFails > 0) {
        state.setFails -= 1;
        return Effect.fail(new ZmError({ reason: "command_failed", message: "zm is down" }));
      }
      state.beadStatus[input.work] = input.status;
      state.statusSets.push(`${input.work}: ${input.status}`);
      return Effect.succeed({});
    },
    workComment: (input) => {
      state.comments.push(`${input.work}: ${input.body}`);
      return Effect.succeed({});
    },
  };
  return { lanes, launch, state, noteAsks, targets };
};

/** The fix agent's turn ended with these last words. */
const endLane = (
  sql: SqlClient.SqlClient,
  lane: ThreadLaunchService.ThreadLaunchInput,
  n: number,
  text: string,
) =>
  Effect.gen(function* () {
    const messageId = lane.initialMessage?.messageId ?? "";
    yield* projectTurn(sql, { threadId: `fix:${n}`, messageId, status: "completed" });
    yield* sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({
      message_id: `answer:${n}`,
      thread_id: `fix:${n}`,
      run_id: `run-of:${messageId}`,
      node_id: null,
      role: "assistant",
      streaming: 0,
      created_at: NOW,
      updated_at: NOW,
      payload_json: JSON.stringify({ text }),
    })}`;
  });

it.effect(
  "a first failure files an owner bead and starts a fix agent; one that cannot fix it ends in one ask",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
      yield* TestClock.setTime(Date.parse(NOW));
      const h = healHarness();
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(servicesLayer(h.launch, {}, h.targets));
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
            Effect.provideContext(context),
          );
          const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
          const summary = () =>
            automations.list().pipe(Effect.map((listed) => listed.automations[0]));

          yield* scheduled.runNow({ id: TASK });
          yield* automations.tick();
          yield* automations.heal();
          assert.strictEqual(h.state.beads, 1);
          assert.deepInclude(yield* summary(), {
            owner: "zm-own1",
            fixThreadId: "fix:1",
            askId: null,
          });
          const first = h.lanes[0];
          assert.deepInclude(first, { runtimeMode: "full-access", title: "Fix nightly triage" });
          assert.deepInclude(first?.modelSelection, { model: "claude-opus-5-5" });
          assert.strictEqual(first?.modelSelection.instanceId, "claudeAgent");
          assert.include(first?.initialMessage?.text, "--work bd:zm-own1");
          assert.include(first?.initialMessage?.text, "its last run failed.");
          assert.include(first?.initialMessage?.text, "provider unavailable");

          // One lane at a time.
          yield* TestClock.adjust("1 minute");
          yield* automations.heal();
          assert.lengthOf(h.lanes, 1);

          // The agent asked a person: the row shows the ask until it is answered.
          yield* endLane(sql, first!, 1, "The sign-in expired.\n**ASKED: ask-agent-1**");
          yield* automations.heal();
          assert.deepInclude(yield* summary(), { fixThreadId: null, askId: "ask-agent-1" });
          yield* TestClock.adjust("6 minutes");
          yield* automations.heal();
          assert.lengthOf(h.lanes, 1);

          // Answered: an agent starts with the answer.
          h.state.askStatus = "answered";
          yield* TestClock.adjust("6 minutes");
          yield* automations.heal();
          assert.lengthOf(h.lanes, 2);
          assert.include(h.lanes[1]?.initialMessage?.text, "zm ask show ask-agent-1");
          assert.deepInclude(yield* summary(), { fixThreadId: "fix:2", askId: null });

          // FIXED without a rerun: Z3 runs the job once, and that run decides. It fails after
          // the agent started, so its fix did not hold: the next agent starts, told of the others.
          yield* endLane(sql, h.lanes[1]!, 2, "FIXED: bumped the timeout");
          yield* automations.heal();
          assert.lengthOf(h.lanes, 2);
          assert.strictEqual((yield* scheduled.list()).tasks[0]?.runCount, 2);
          assert.deepEqual(h.noteAsks, []);
          yield* TestClock.adjust("1 second");
          yield* automations.heal();
          assert.lengthOf(h.lanes, 3);
          assert.include(h.lanes[2]?.initialMessage?.text, "2 earlier fix agents");
          assert.deepEqual(h.noteAsks, []);

          // The day's budget spent and it still fails: one ask, recommending another agent.
          yield* endLane(sql, h.lanes[2]!, 3, "FIXED: pinned the tool");
          yield* automations.heal();
          assert.strictEqual((yield* scheduled.list()).tasks[0]?.runCount, 3);
          yield* TestClock.adjust("1 second");
          yield* automations.heal();
          assert.lengthOf(h.lanes, 3);
          assert.deepEqual(
            h.noteAsks.map((ask) => [
              ask.work,
              ask.topic.startsWith("automation-fix-"),
              ask.recommend,
            ]),
            [["zm-own1", true, "a"]],
          );
          assert.include(h.noteAsks[0]?.context, "tried 3 times in the last day");
          assert.deepInclude(yield* summary(), { fixThreadId: null, askId: "ask-1" });
          h.state.askStatus = "open";
          yield* TestClock.adjust("6 minutes");
          yield* automations.heal();
          assert.lengthOf(h.noteAsks, 1);
          assert.strictEqual(h.state.beads, 1);

          // "Turn it off" on Z3's own card needs no agent: the job stays off, the trouble ends.
          h.state.askStatus = "answered";
          h.state.decision = "b";
          yield* TestClock.adjust("6 minutes");
          yield* automations.heal();
          assert.lengthOf(h.lanes, 3);
          assert.isFalse((yield* scheduled.list()).tasks[0]?.enabled);
          assert.deepInclude(yield* summary(), { health: "paused", failureStreak: 0, askId: null });
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

/** A finished run of the task, recorded as the hooks would. */
const recordRun = (
  startedAt: string,
  status: "failed" | "succeeded",
  error: string | null = null,
) =>
  AutomationStore.insertRun({
    taskId: TASK,
    createdBy: "user",
    trigger: "scheduled",
    status,
    startedAt,
    endedAt: startedAt,
    error,
  });

const OFFLINE_REPLY = "API Error: Can't reach the API server (ENOTFOUND)";

it.effect("a fix agent the network cut off is tried again later and spends none of the day's", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
    yield* AutomationStoreEnsure();
    yield* AutomationStore.writeMeta(TASK, { ...AutomationStore.DEFAULT_META, owner: "zm-ab1.2" });
    yield* TestClock.setTime(Date.parse(NOW));
    const h = healHarness();
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(servicesLayer(h.launch, {}, h.targets));
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        yield* recordRun("2026-11-05T11:00:00.000Z", "failed", "exit 2: make not found");
        yield* automations.heal();
        yield* endLane(sql, h.lanes[0]!, 1, "The sign-in expired.\n**ASKED: ask-agent-1**");
        yield* automations.heal();
        h.state.askStatus = "answered";
        yield* TestClock.adjust("6 minutes");
        yield* automations.heal();
        assert.lengthOf(h.lanes, 2);
        assert.include(h.lanes[1]?.initialMessage?.text, "zm ask show ask-agent-1");
        // Z3 restarts while that agent works: the answer it carries is on disk.
        const restarted = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        // Claude Code says an unreachable API in a reply of its own.
        yield* endLane(sql, h.lanes[1]!, 2, OFFLINE_REPLY);
        yield* restarted.heal();
        assert.lengthOf(h.lanes, 2);
        yield* TestClock.adjust("5 minutes");
        yield* restarted.heal();
        // The retry spends nothing and still carries the owner's answer.
        assert.lengthOf(h.lanes, 3);
        assert.include(h.lanes[2]?.initialMessage?.text, "zm ask show ask-agent-1");
        assert.include(h.lanes[2]?.initialMessage?.text, "An earlier fix agent");
        // A turn that failed on the network, as its adapter classified it: the wait doubles.
        yield* failTurn(sql, {
          threadId: "fix:3",
          messageId: h.lanes[2]?.initialMessage?.messageId ?? "",
          text: "Fix it",
          failure: { class: "provider_error", message: "getaddrinfo ENOTFOUND api.anthropic.com" },
          at: DateTime.formatIso(yield* DateTime.now),
        });
        yield* restarted.heal();
        yield* TestClock.adjust("5 minutes");
        yield* restarted.heal();
        assert.lengthOf(h.lanes, 3);
        yield* TestClock.adjust("5 minutes");
        yield* restarted.heal();
        assert.lengthOf(h.lanes, 4);
        // The first agent and the running one count; the two cut off do not.
        assert.lengthOf((yield* AutomationStore.readMeta(TASK)).fixStarts, 2);
        // An agent that worked and then wrote about a network error spends one.
        yield* sql`INSERT INTO orchestration_v2_projection_turn_items ${sql.insert({
          turn_item_id: "work-of:fix:4",
          thread_id: "fix:4",
          run_id: `run-of:${h.lanes[3]?.initialMessage?.messageId ?? ""}`,
          node_id: null,
          ordinal: 1,
          type: "command_execution",
          status: "completed",
          updated_at: NOW,
          payload_json: JSON.stringify({ input: "psql -c 'select 1'" }),
        })}`;
        yield* endLane(sql, h.lanes[3]!, 4, OFFLINE_REPLY);
        yield* restarted.heal();
        assert.lengthOf((yield* AutomationStore.readMeta(TASK)).fixStarts, 2);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("cut-off fix agents count again 12 hours into an outage, and no new window opens", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
    yield* AutomationStoreEnsure();
    yield* AutomationStore.writeMeta(TASK, { ...AutomationStore.DEFAULT_META, owner: "zm-ab1.2" });
    yield* TestClock.setTime(Date.parse(NOW));
    const h = healHarness();
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(servicesLayer(h.launch, {}, h.targets));
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        yield* recordRun("2026-11-05T11:00:00.000Z", "failed", "exit 2: make not found");
        yield* automations.heal();
        for (let n = 1; n <= 12; n++) {
          yield* endLane(sql, h.lanes[n - 1]!, n, OFFLINE_REPLY);
          yield* automations.heal();
          yield* TestClock.adjust("1 hour");
          yield* automations.heal();
        }
        assert.lengthOf(h.lanes, 13);
        // Only the running agent counts.
        assert.lengthOf((yield* AutomationStore.readMeta(TASK)).fixStarts, 1);
        assert.deepEqual(h.noteAsks, []);
        // Twelve hours after the first cut-off: this one counts.
        yield* endLane(sql, h.lanes[12]!, 13, OFFLINE_REPLY);
        yield* automations.heal();
        assert.lengthOf((yield* AutomationStore.readMeta(TASK)).fixStarts, 1);
        // The job fails again: the next agent starts at once, and its cut-off counts too.
        h.state.askStatus = "withdrawn";
        yield* recordRun(DateTime.formatIso(yield* DateTime.now), "failed", "exit 2");
        yield* TestClock.adjust("6 minutes");
        yield* automations.heal();
        assert.lengthOf(h.lanes, 14);
        yield* endLane(sql, h.lanes[13]!, 14, OFFLINE_REPLY);
        yield* automations.heal();
        assert.lengthOf((yield* AutomationStore.readMeta(TASK)).fixStarts, 2);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each([
  {
    owner: "Mezze's own item",
    title: "Automation: nightly triage",
    status: "open",
    moves: ["done", "open"],
  },
  { owner: "a person's item", title: "Billing follow-ups", status: "open", moves: [] },
  { owner: "a held item", title: "Automation: nightly triage", status: "claimed", moves: [] },
])(
  "$owner: Mezze closes its own once the job passes again, reopens it on a failure",
  ({ title, status, moves }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
      yield* AutomationStoreEnsure();
      yield* AutomationStore.writeMeta(TASK, { ...AutomationStore.DEFAULT_META, owner: "zm-own1" });
      yield* TestClock.setTime(Date.parse(NOW));
      const h = healHarness();
      h.state.beadTitle["zm-own1"] = title;
      h.state.beadStatus["zm-own1"] = status;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(servicesLayer(h.launch, {}, h.targets));
          const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
          yield* recordRun("2026-11-05T08:00:00.000Z", "failed", "exit 2: make not found");
          yield* automations.heal();
          yield* endLane(sql, h.lanes[0]!, 1, "FIXED: installed make");
          for (const hour of ["09", "10"])
            yield* recordRun(`2026-11-05T${hour}:00:00.000Z`, "succeeded");
          yield* automations.heal();
          yield* automations.heal();
          // Two green runs are not yet a recovery.
          assert.deepEqual(h.state.statusSets, []);
          yield* recordRun("2026-11-05T11:00:00.000Z", "succeeded");
          yield* automations.heal();
          yield* automations.heal();
          assert.deepEqual(
            h.state.statusSets,
            moves.slice(0, 1).map((to) => `zm-own1: ${to}`),
          );
          yield* recordRun("2026-11-05T11:30:00.000Z", "failed", "exit 2: make not found");
          yield* automations.heal();
          assert.deepEqual(
            h.state.statusSets,
            moves.map((to) => `zm-own1: ${to}`),
          );
          // Read once at the first failure, once at the recovery, once at the new failure.
          assert.strictEqual(h.state.shows, 3);
          if (moves.length > 0) {
            assert.isTrue(h.state.comments.some((line) => line.includes("passed its last runs")));
            assert.isTrue(h.state.comments.some((line) => line.startsWith("zm-own1: REOPENED")));
          }
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("an owner item zm would not close is tried again later, and says closed only once", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
    yield* AutomationStoreEnsure();
    yield* AutomationStore.writeMeta(TASK, { ...AutomationStore.DEFAULT_META, owner: "zm-own1" });
    yield* TestClock.setTime(Date.parse(NOW));
    const h = healHarness();
    h.state.setFails = 1;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(servicesLayer(h.launch, {}, h.targets));
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        for (const hour of ["09", "10", "11"]) {
          yield* recordRun(`2026-11-05T${hour}:00:00.000Z`, "succeeded");
        }
        yield* automations.heal();
        yield* automations.heal();
        assert.deepEqual(h.state.statusSets, []);
        assert.deepEqual(h.state.comments, []);
        assert.strictEqual(h.state.shows, 1);
        yield* TestClock.adjust("5 minutes");
        yield* automations.heal();
        yield* automations.heal();
        assert.deepEqual(h.state.statusSets, ["zm-own1: done"]);
        assert.lengthOf(h.state.comments, 1);
        assert.strictEqual(h.state.shows, 2);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a fix agent's FIXED on a job Mezze paused turns it back on and ends the pause", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
    yield* AutomationStoreEnsure();
    yield* AutomationStore.writeMeta(TASK, { ...AutomationStore.DEFAULT_META, owner: "zm-ab1.2" });
    yield* TestClock.setTime(Date.parse(NOW));
    const h = healHarness();
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(servicesLayer(h.launch, {}, h.targets));
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
          Effect.provideContext(context),
        );
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        yield* recordRun("2026-11-05T11:00:00.000Z", "failed", "exit 2: make not found");
        yield* AutomationStore.markAutoPaused(TASK, "2026-11-05T11:00:01.000Z");
        yield* scheduled.setEnabled({ id: TASK, enabled: false });
        yield* automations.heal();
        assert.lengthOf(h.lanes, 1);
        yield* endLane(sql, h.lanes[0]!, 1, "FIXED: installed make");
        yield* recordRun("2026-11-05T12:00:30.000Z", "succeeded");
        yield* automations.heal();
        assert.isTrue((yield* scheduled.list()).tasks[0]?.enabled);
        assert.isNull((yield* AutomationStore.readMeta(TASK)).autoPausedAt);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "a flip gets another agent when a run fails after the last one; the same failure again gets an agent too",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
      yield* AutomationStoreEnsure();
      yield* AutomationStore.writeMeta(TASK, {
        ...AutomationStore.DEFAULT_META,
        owner: "zm-ab1.2",
      });
      yield* TestClock.setTime(Date.parse(NOW));
      const h = healHarness();
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(servicesLayer(h.launch, {}, h.targets));
          const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
          const summary = () =>
            automations.list().pipe(Effect.map((listed) => listed.automations[0]));

          yield* recordRun("2026-11-05T11:00:00.000Z", "failed", "exit 2: make not found\nmore");
          yield* automations.heal();
          yield* automations.heal();
          assert.lengthOf(h.lanes, 1);
          // The agent fixed it and its rerun worked: the flip is over.
          yield* endLane(sql, h.lanes[0]!, 1, "FIXED: installed make");
          yield* recordRun("2026-11-05T12:00:30.000Z", "succeeded");
          yield* automations.heal();
          assert.deepInclude(yield* summary(), { failureStreak: 0, fixThreadId: null });

          // It flips back the same way (numbers aside): the fix did not hold, so a second agent
          // works it, told of the first, rather than a person.
          yield* TestClock.adjust("1 minute");
          yield* recordRun("2026-11-05T13:00:00.000Z", "failed", "exit 127: make not found");
          yield* automations.heal();
          assert.lengthOf(h.lanes, 2);
          assert.include(h.lanes[1]?.initialMessage?.text, "An earlier fix agent");
          assert.deepEqual(h.noteAsks, []);
          yield* endLane(sql, h.lanes[1]!, 2, "FIXED: put make on the runner image");

          // It recovers, then fails another way: that flip gets the day's third agent.
          yield* recordRun("2026-11-05T14:00:00.000Z", "succeeded");
          yield* automations.heal();
          yield* TestClock.adjust("1 minute");
          yield* recordRun("2026-11-05T15:00:00.000Z", "failed", "gh: not logged in");
          yield* automations.heal();
          assert.lengthOf(h.lanes, 3);
          assert.deepEqual(h.noteAsks, []);
          yield* endLane(sql, h.lanes[2]!, 3, "FIXED: signed gh in");

          // Budget spent and it fails again: now a person, and the card says it repeats.
          yield* recordRun("2026-11-05T16:00:00.000Z", "succeeded");
          yield* automations.heal();
          yield* recordRun("2026-11-05T17:00:00.000Z", "failed", "gh: not logged in");
          yield* automations.heal();
          assert.lengthOf(h.lanes, 3);
          assert.lengthOf(h.noteAsks, 1);
          assert.include(h.noteAsks[0]?.context, "fails the same way it did before");
          assert.strictEqual(h.noteAsks[0]?.recommend, "a");
          assert.deepInclude(yield* summary(), { askId: "ask-1" });

          // One card per broken job while it stays broken (zm-eakh.54.27): keyed to the job.
          assert.strictEqual(h.noteAsks[0]?.repeatKey, "automation:task-a");
          assert.strictEqual(h.noteAsks[0]?.latest, "Its last run failed.");
          h.state.repeat = { key: "automation:task-a", last_seen: "2026-11-05T17:00:05.000Z" };
          h.state.keyedId = "ask-1";
          // One green run is no recovery: the card stays rather than being withdrawn and filed
          // again at the next failure.
          yield* recordRun("2026-11-05T18:00:00.000Z", "succeeded");
          yield* automations.heal();
          assert.deepEqual(h.state.withdrawn, []);
          // It fails again: asked with the key, zm counts it on the open card and files nothing.
          yield* recordRun("2026-11-05T19:00:00.000Z", "failed", "gh: not logged in");
          yield* TestClock.adjust("6 minutes");
          yield* automations.heal();
          assert.lengthOf(h.noteAsks, 2);
          assert.strictEqual(h.noteAsks[1]?.repeatKey, "automation:task-a");
          assert.lengthOf(h.lanes, 3);
          assert.deepInclude(yield* summary(), { askId: "ask-1" });
          // Counted already: the same failure is not counted twice.
          h.state.repeat = { key: "automation:task-a", last_seen: "2026-11-05T19:00:05.000Z" };
          yield* TestClock.adjust("6 minutes");
          yield* automations.heal();
          assert.lengthOf(h.noteAsks, 2);
          // A keyed ask zm filed as a fresh card is taken back: the job never has two.
          h.state.keyedId = null;
          yield* recordRun("2026-11-05T19:30:00.000Z", "failed", "gh: not logged in");
          yield* TestClock.adjust("6 minutes");
          yield* automations.heal();
          assert.lengthOf(h.noteAsks, 3);
          assert.deepEqual(h.state.withdrawn, ["ask-3"]);
          assert.deepInclude(yield* summary(), { askId: "ask-1" });
          // Tried once for that failure: the next pass does not file and withdraw another.
          yield* TestClock.adjust("6 minutes");
          yield* automations.heal();
          assert.lengthOf(h.noteAsks, 3);
          // Three green runs in a row are a recovery: now the card goes.
          for (const at of ["20", "21", "22"]) {
            yield* recordRun(`2026-11-05T${at}:00:00.000Z`, "succeeded");
          }
          yield* automations.heal();
          assert.deepEqual(h.state.withdrawn, ["ask-3", "ask-1"]);
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "a signal job reports its red on its bead once a flip; a failure a live bead holds waits for it",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
      yield* AutomationStoreEnsure();
      yield* AutomationStore.writeMeta(TASK, {
        ...AutomationStore.DEFAULT_META,
        owner: "zm-ab1.2",
        signal: "harbor-sig1",
      });
      yield* TestClock.setTime(Date.parse(NOW));
      const h = healHarness();
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(servicesLayer(h.launch, {}, h.targets));
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
            Effect.provideContext(context),
          );
          const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
          const summary = () =>
            automations.list().pipe(Effect.map((listed) => listed.automations[0]));

          for (const hour of ["09", "10", "11"]) {
            yield* recordRun(`2026-11-05T${hour}:00:00.000Z`, "failed", "block year refused");
          }
          // Its red is its report: never paused, no agent, no ask, one comment for the flip.
          yield* automations.tick();
          assert.isTrue((yield* scheduled.list()).tasks[0]?.enabled);
          yield* automations.heal();
          yield* automations.heal();
          assert.lengthOf(h.lanes, 0);
          assert.deepEqual(h.noteAsks, []);
          assert.lengthOf(h.state.comments, 1);
          assert.include(h.state.comments[0], "harbor-sig1: REPORT:");
          assert.include(h.state.comments[0], "block year refused");
          assert.deepInclude(yield* summary(), { reportingTo: "harbor-sig1", heldBy: null });

          // Its bead closed while it is still red: trouble again, and an agent takes it.
          h.state.beadStatus["harbor-sig1"] = "closed";
          yield* TestClock.adjust("6 minutes");
          yield* automations.heal();
          assert.lengthOf(h.lanes, 1);
          assert.deepInclude(yield* summary(), { reportingTo: null });

          // The agent finds a live bead that owns the cause: the job waits on it.
          yield* endLane(sql, h.lanes[0]!, 1, "HELD: bd:harbor-hold1.");
          yield* automations.heal();
          assert.deepInclude(yield* summary(), { heldBy: "harbor-hold1", fixThreadId: null });
          yield* TestClock.adjust("6 minutes");
          yield* automations.heal();
          assert.lengthOf(h.lanes, 1);
          assert.deepEqual(h.noteAsks, []);

          // Its holder closed it and the job still fails: an agent checks it again.
          h.state.beadStatus["harbor-hold1"] = "done";
          yield* TestClock.adjust("6 minutes");
          yield* automations.heal();
          assert.lengthOf(h.lanes, 2);
          assert.deepInclude(yield* summary(), { heldBy: null });
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("an advisory job an agent cannot fix gets one ask: pause it, or make it a signal", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
    yield* AutomationStoreEnsure();
    yield* AutomationStore.writeMeta(TASK, {
      ...AutomationStore.DEFAULT_META,
      owner: "zm-ab1.2",
      labels: ["tests", "advisory"],
    });
    yield* TestClock.setTime(Date.parse(NOW));
    const h = healHarness();
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(servicesLayer(h.launch, {}, h.targets));
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
          Effect.provideContext(context),
        );
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        yield* recordRun("2026-11-05T11:00:00.000Z", "failed", "bench: sudo refused");
        yield* automations.heal();
        yield* endLane(sql, h.lanes[0]!, 1, "Tried; the runner has no sudo.");
        yield* automations.heal();
        yield* TestClock.adjust("6 minutes");
        yield* automations.heal();
        assert.lengthOf(h.lanes, 1);
        assert.lengthOf(h.noteAsks, 1);
        assert.include(h.noteAsks[0]?.question, "advisory");
        assert.include(h.noteAsks[0]?.choices[1], "Pause it");
        assert.strictEqual(h.noteAsks[0]?.recommend, "a");
        // "Pause it" needs no agent.
        h.state.askStatus = "answered";
        h.state.decision = "b";
        yield* TestClock.adjust("6 minutes");
        yield* automations.heal();
        assert.lengthOf(h.lanes, 1);
        assert.isFalse((yield* scheduled.list()).tasks[0]?.enabled);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a person's pause ends the trouble; a retired job stays off", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
    yield* AutomationStoreEnsure();
    yield* AutomationStore.writeMeta(TASK, { ...AutomationStore.DEFAULT_META, owner: "zm-ab1.2" });
    yield* TestClock.setTime(Date.parse(NOW));
    const h = healHarness();
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(servicesLayer(h.launch, {}, h.targets));
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
          Effect.provideContext(context),
        );
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        const summary = () =>
          automations.list().pipe(Effect.map((listed) => listed.automations[0]));

        yield* scheduled.runNow({ id: TASK });
        yield* automations.tick();
        yield* scheduled.setEnabled({ id: TASK, enabled: false });
        yield* automations.heal();
        assert.lengthOf(h.lanes, 0);
        assert.deepInclude(yield* summary(), { health: "paused", failureStreak: 0 });
        yield* scheduled.setEnabled({ id: TASK, enabled: true });
        assert.deepInclude(yield* summary(), { health: "healthy", failureStreak: 0 });

        yield* TestClock.adjust("1 second");
        yield* scheduled.runNow({ id: TASK });
        yield* automations.tick();
        yield* automations.heal();
        assert.lengthOf(h.lanes, 1);
        assert.strictEqual(h.state.beads, 0);
        yield* endLane(sql, h.lanes[0]!, 1, "It was a one-off.\nRETIRED: the job is done");
        yield* automations.heal();
        assert.isFalse((yield* scheduled.list()).tasks[0]?.enabled);
        assert.deepInclude(yield* summary(), {
          health: "paused",
          failureStreak: 0,
          fixThreadId: null,
          askId: null,
        });
        yield* automations.heal();
        assert.lengthOf(h.lanes, 1);
        assert.deepEqual(h.noteAsks, []);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("no fix agent can start: one ask, without the item when zm refuses it there", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
    yield* AutomationStoreEnsure();
    yield* AutomationStore.writeMeta(TASK, {
      ...AutomationStore.DEFAULT_META,
      owner: "harbor-gone",
    });
    yield* TestClock.setTime(Date.parse(NOW));
    const h = healHarness();
    h.state.askFails = ["harbor-gone"];
    const noLaunch = (() =>
      Effect.die(
        new Error("provider unavailable"),
      )) as unknown as ThreadLaunchService.ThreadLaunchService["Service"]["launch"];
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(servicesLayer(noLaunch, {}, h.targets));
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
          Effect.provideContext(context),
        );
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        yield* scheduled.runNow({ id: TASK });
        yield* automations.tick();
        yield* automations.heal();
        assert.deepEqual(
          h.noteAsks.map((ask) => [ask.work, ask.recommend]),
          [[null, "a"]],
        );
        assert.include(h.noteAsks[0]?.context, "could not start a fix agent");
        assert.deepInclude((yield* automations.list()).automations[0], { askId: "ask-1" });
        // The failed launch counts against the day: no retry storm while the ask is open.
        yield* TestClock.adjust("6 minutes");
        yield* automations.heal();
        assert.lengthOf(h.noteAsks, 1);
        // Filed without its item, the ask still lives in the item's project, where show looks.
        assert.strictEqual(h.noteAsks[0]?.project, "harbor");
        assert.deepEqual(h.state.shownIn, ["harbor"]);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a job still broken after its answered card gets a new card on the same item", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
    yield* AutomationStoreEnsure();
    yield* AutomationStore.writeMeta(TASK, { ...AutomationStore.DEFAULT_META, owner: "zm-ab1.2" });
    yield* TestClock.setTime(Date.parse(NOW));
    const h = healHarness();
    const noLaunch = (() =>
      Effect.die(
        new Error("provider unavailable"),
      )) as unknown as ThreadLaunchService.ThreadLaunchService["Service"]["launch"];
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(servicesLayer(noLaunch, {}, h.targets));
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
          Effect.provideContext(context),
        );
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        yield* scheduled.runNow({ id: TASK });
        yield* automations.tick();
        yield* automations.heal();
        assert.deepEqual(
          h.noteAsks.map((ask) => ask.work),
          ["zm-ab1.2"],
        );
        // "Try again", but no agent can start: the person is asked again, on the same item.
        h.state.askStatus = "answered";
        h.state.decision = "a";
        yield* TestClock.adjust("6 minutes");
        yield* automations.heal();
        assert.deepEqual(
          h.noteAsks.map((ask) => ask.work),
          ["zm-ab1.2", "zm-ab1.2"],
        );
        assert.notStrictEqual(h.noteAsks[0]?.topic, h.noteAsks[1]?.topic);
        assert.deepInclude((yield* automations.list()).automations[0], { askId: "ask-2" });
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a policy block is asked about at once, and a recovered job's ask is withdrawn", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
    yield* AutomationStoreEnsure();
    yield* AutomationStore.writeMeta(TASK, { ...AutomationStore.DEFAULT_META, owner: "zm-ab1.2" });
    yield* TestClock.setTime(Date.parse(NOW));
    const h = healHarness();
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(servicesLayer(h.launch, {}, h.targets));
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
          Effect.provideContext(context),
        );
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        const [task] = (yield* scheduled.list()).tasks;
        const blocked = { ...task!, blockedByPolicy: "Webhooks are off here." };
        const blockedScheduled = {
          ...scheduled,
          list: () => Effect.succeed({ tasks: [blocked] }),
        } as typeof scheduled;
        const blockedAutomations = yield* Automations.makeWith.pipe(
          Effect.provideService(ScheduledTaskService.ScheduledTaskService, blockedScheduled),
          Effect.provideContext(context),
        );
        yield* blockedAutomations.heal();
        assert.lengthOf(h.lanes, 0);
        assert.deepEqual(
          h.noteAsks.map((ask) => ask.work),
          ["zm-ab1.2"],
        );
        assert.include(h.noteAsks[0]?.context, "a policy keeps it from running");
        // The block lifted: nothing needs the ask any more.
        yield* automations.heal();
        assert.deepEqual(h.state.withdrawn, ["ask-1"]);
        assert.deepInclude((yield* automations.list()).automations[0], { askId: null });
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("an answer read before a job recovers is kept, then forgotten once it has", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
    yield* AutomationStoreEnsure();
    yield* AutomationStore.writeMeta(TASK, { ...AutomationStore.DEFAULT_META, owner: "zm-ab1.2" });
    yield* TestClock.setTime(Date.parse(NOW));
    const h = healHarness();
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(servicesLayer(h.launch, {}, h.targets));
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        const answeredAsk = () =>
          AutomationStore.readMeta(TASK).pipe(Effect.map((meta) => meta.answeredAskId));
        yield* recordRun("2026-11-05T11:00:00.000Z", "failed", "exit 2");
        yield* AutomationStore.setAsk(TASK, "ask-9", { byZ3: true });
        // One green run, then the person's "try again": kept for the next failure's agent.
        yield* recordRun("2026-11-05T12:00:00.000Z", "succeeded");
        h.state.askStatus = "answered";
        h.state.decision = "a";
        yield* automations.heal();
        assert.deepEqual(h.state.withdrawn, []);
        assert.strictEqual(yield* answeredAsk(), "ask-9");
        // Recovered: the answer is about trouble that passed, so no later agent starts on it.
        yield* recordRun("2026-11-05T13:00:00.000Z", "succeeded");
        yield* recordRun("2026-11-05T14:00:00.000Z", "succeeded");
        yield* automations.heal();
        assert.isNull(yield* answeredAsk());
        assert.lengthOf(h.lanes, 0);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("an answer to a job's card while it is green is acted on, never withdrawn unread", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
    yield* AutomationStoreEnsure();
    yield* AutomationStore.writeMeta(TASK, { ...AutomationStore.DEFAULT_META, owner: "zm-ab1.2" });
    yield* TestClock.setTime(Date.parse(NOW));
    const h = healHarness();
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(servicesLayer(h.launch, {}, h.targets));
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
          Effect.provideContext(context),
        );
        const [task] = (yield* scheduled.list()).tasks;
        const blockedScheduled = {
          ...scheduled,
          list: () =>
            Effect.succeed({ tasks: [{ ...task!, blockedByPolicy: "Webhooks are off." }] }),
        } as typeof scheduled;
        const blockedAutomations = yield* Automations.makeWith.pipe(
          Effect.provideService(ScheduledTaskService.ScheduledTaskService, blockedScheduled),
          Effect.provideContext(context),
        );
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        yield* blockedAutomations.heal();
        assert.lengthOf(h.noteAsks, 1);
        // Turned off on Z3's own card, read once the trouble passed: the job stays off.
        h.state.askStatus = "answered";
        h.state.decision = "b";
        yield* automations.heal();
        assert.deepEqual(h.state.withdrawn, []);
        assert.isFalse((yield* scheduled.list()).tasks[0]!.enabled);
        assert.deepInclude((yield* automations.list()).automations[0], { askId: null });
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "writes a digest every N runs, applies its prompt edit and asks about the rest, once",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
      yield* AutomationStoreEnsure();
      yield* AutomationStore.writeMeta(TASK, {
        ...AutomationStore.DEFAULT_META,
        owner: "zm-ab1.2",
        digest: "2 runs",
      });
      yield* TestClock.setTime(Date.parse(NOW));
      const failingLaunch = (() =>
        Effect.die(
          new Error("provider unavailable"),
        )) as unknown as ThreadLaunchService.ThreadLaunchService["Service"]["launch"];
      const noteAsks: NoteAsk[] = [];
      const comments: string[] = [];
      const targets: ZmRunTargetsShape = {
        ...noTargets,
        askNote: (input) => {
          noteAsks.push(input);
          return Effect.succeed({ id: `ask-${noteAsks.length}` });
        },
        workComment: (input) => {
          comments.push(input.body);
          return Effect.succeed({});
        },
      };
      const prompts: string[] = [];
      const model = {
        propose: () => Effect.die("no repair expected"),
        digest: (prompt: string) => {
          prompts.push(prompt);
          return Effect.succeed({
            noOps: 0,
            changed: "Both runs failed to start.",
            suggestions: ["Run it every other hour."],
            promptEdit: {
              kind: "dedupe" as const,
              prompt: "Triage, skipping issues already filed.",
              why: "Runs refiled the same issues.",
            },
          });
        },
      };
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(servicesLayer(failingLaunch, {}, targets));
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
            Effect.provideContext(context),
          );
          const automations = yield* Automations.makeWith.pipe(
            Effect.provideContext(context),
            Effect.provideService(Repair.ZmAutomationModel, model),
          );
          yield* scheduled.runNow({ id: TASK });
          yield* TestClock.adjust("1 second");
          yield* automations.tick();
          yield* automations.digestDue();
          assert.deepEqual(prompts, []);

          yield* scheduled.runNow({ id: TASK });
          yield* TestClock.adjust("1 second");
          yield* automations.tick();
          yield* automations.digestDue();
          assert.lengthOf(prompts, 1);
          assert.include(prompts[0], "--- failed run started");
          assert.deepInclude((yield* automations.list()).automations[0]?.digest, {
            runs: 2,
            failures: 2,
            noOps: 0,
            changed: "Both runs failed to start.",
            suggestions: ["Run it every other hour."],
          });
          const task = (yield* scheduled.list()).tasks[0];
          assert.deepInclude(task, {
            enabled: true,
            prompt: "Triage, skipping issues already filed.",
          });
          assert.lengthOf(comments, 1);
          assert.include(
            comments[0],
            "DIGEST of nightly triage (2 runs, 2 failed, 0 found nothing)",
          );
          assert.include(comments[0], "Old prompt:\nTriage\n\nNew prompt:\nTriage, skipping");
          assert.deepEqual(
            noteAsks.map((ask) => [ask.topic, ask.context.includes("1. Run it every other hour.")]),
            [["automation-digest", true]],
          );

          yield* automations.digestDue();
          assert.lengthOf(prompts, 1);
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("digests a script job from what it reported, and never asks to edit a prompt", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
    yield* AutomationStoreEnsure();
    yield* AutomationStore.writeMeta(TASK, {
      ...AutomationStore.DEFAULT_META,
      action: "report",
      owner: "zm-ab1.2",
      digest: "1 run",
    });
    yield* TestClock.setTime(Date.parse(NOW));
    yield* AutomationStore.insertRun({
      taskId: TASK,
      createdBy: "test",
      trigger: "report",
      status: "succeeded",
      startedAt: "2026-11-05T11:00:00.000Z",
      endedAt: "2026-11-05T11:01:00.000Z",
      result: "Paused three wasteful search terms.",
    });
    const noteAsks: NoteAsk[] = [];
    const targets: ZmRunTargetsShape = {
      ...noTargets,
      askNote: (input) => {
        noteAsks.push(input);
        return Effect.succeed({ id: "ask-1" });
      },
      workComment: () => Effect.succeed({}),
    };
    const prompts: string[] = [];
    const model = {
      propose: () => Effect.die("no repair expected"),
      digest: (prompt: string) => {
        prompts.push(prompt);
        return Effect.succeed({
          noOps: 0,
          changed: "It paused three search terms.",
          suggestions: ["Review the paused terms weekly."],
          promptEdit: { kind: "dedupe" as const, prompt: "Something else.", why: "Repeats." },
        });
      },
    };
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(
          servicesLayer(launchThreads(yield* Ref.make(0)), {}, targets),
        );
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
          Effect.provideContext(context),
        );
        const automations = yield* Automations.makeWith.pipe(
          Effect.provideContext(context),
          Effect.provideService(Repair.ZmAutomationModel, model),
        );
        yield* automations.digestDue();
        assert.lengthOf(prompts, 1);
        assert.include(prompts[0], "What the runs reported, newest first:");
        assert.include(prompts[0], "Paused three wasteful search terms.");
        assert.deepInclude((yield* scheduled.list()).tasks[0], { prompt: "Triage" });
        assert.deepEqual(
          noteAsks.map((ask) => [
            ask.context.includes("Review the paused terms"),
            ask.context.includes("Edit the prompt"),
          ]),
          [[true, false]],
        );
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "records what a reporting job posts instead of starting an agent, and never pauses it",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* TestClock.setTime(Date.parse(NOW));
      const launched = yield* Ref.make(0);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(servicesLayer(launchThreads(launched))).pipe(
            Effect.provideService(
              ScheduledTaskService.ScheduledTaskWebhookOrigin,
              Effect.succeed({ relayHookBaseUrl: "https://hooks.example/api/hooks" }),
            ),
          );
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
            Effect.provideContext(context),
          );
          const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
          const { taskId, webhookUrl } = yield* automations.putFile({
            text: "---\nname: e2e\non: 17 9 * * * UTC\naction: report\nproject: project:test\nruntime-mode: full-access\n---\n",
          });
          const task = (yield* scheduled.list()).tasks[0];
          // A loader gets the link a report posts to from the save, not from Settings (zm-sdrs).
          assert.match(webhookUrl ?? "", /^https:\/\/hooks\.example\/api\/hooks\/.+\/.+/);
          assert.equal(webhookUrl, task?.webhook?.url);
          const post = (body: string, runs: number) =>
            Effect.gen(function* () {
              const done = yield* scheduled.subscribeList().pipe(
                Stream.filter(({ tasks }) => (tasks[0]?.runCount ?? 0) >= runs),
                Stream.runHead,
                Effect.forkScoped,
              );
              yield* TestClock.adjust("1 second");
              yield* scheduled.triggerWebhook({
                hookId: taskId,
                token: task?.webhook?.path.split("/").at(-1) ?? "",
                method: "POST",
                path: `/api/hooks/${taskId}`,
                query: "",
                headers: { "content-type": "application/json" },
                body: new TextEncoder().encode(body),
                bodyText: body,
              });
              yield* Fiber.join(done);
            });

          yield* post(
            JSON.stringify({
              status: "failure",
              summary: "2 specs failed: login, schedule export",
              url: "https://github.com/acme/app/actions/runs/1",
            }),
            1,
          );
          const [failed] = yield* runRows(sql);
          assert.deepInclude(failed, {
            trigger: "report",
            status: "failed",
            result: "2 specs failed: login, schedule export",
            thread_id: null,
          });
          const afterFailure = (yield* scheduled.list()).tasks[0];
          assert.equal(afterFailure?.lastRunStatus, "failed");
          assert.equal(afterFailure?.lastRunError, "2 specs failed: login, schedule export");

          yield* post('{"exit": 1}', 2);
          yield* post("not json", 3);
          yield* automations.tick();
          const summary = (yield* automations.list()).automations[0];
          assert.deepInclude(summary, { health: "degraded", failureStreak: 3 });
          assert.isTrue((yield* scheduled.list()).tasks[0]?.enabled);

          yield* post('{"conclusion": "success", "summary": "all green"}', 4);
          const latest = (yield* automations.list()).automations[0]?.runs[0];
          assert.deepInclude(latest, {
            status: "succeeded",
            result: "all green",
            trigger: "report",
          });

          // GitHub's workflow_run webhook (the github-workflow preset) reports its run.
          yield* post(
            JSON.stringify({
              action: "completed",
              workflow_run: {
                name: "PR gate",
                run_number: 41,
                status: "completed",
                conclusion: "failure",
                head_branch: "fix/login",
                html_url: "https://github.com/acme/app/actions/runs/41",
              },
              repository: { full_name: "acme/app" },
            }),
            5,
          );
          const gate = (yield* automations.list()).automations[0]?.runs[0];
          assert.deepInclude(gate, {
            status: "failed",
            result: "PR gate #41 failure on fix/login",
            url: "https://github.com/acme/app/actions/runs/41",
          });
          assert.equal(yield* Ref.get(launched), 0);

          // zm-7amz.5.6: a report's blocks are queued for the desk; a bad one leaves the report.
          const queued = () =>
            sql<{
              readonly blocks_json: string;
            }>`SELECT blocks_json FROM zm_automation_pending_blocks`;
          const block = { type: "text", title: "Notes", as_of: NOW, markdown: "All green." };
          yield* post(JSON.stringify({ status: "ok", blocks: { notes: block } }), 6);
          yield* post(JSON.stringify({ status: "ok", blocks: { notes: { type: "html" } } }), 7);
          assert.deepEqual(
            (yield* queued()).map((row) => JSON.parse(row.blocks_json)),
            [{ notes: block }],
          );
          assert.equal((yield* automations.list()).automations[0]?.runs[0]?.status, "succeeded");
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "sends a later event with the same session key into the thread the first one started",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* TestClock.setTime(Date.parse(NOW));
      const launched = yield* Ref.make(0);
      const sent = yield* Ref.make<ReadonlyArray<string>>([]);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(
            servicesLayer(launchThreads(launched), {
              getThreadShell: () => Effect.succeed({ deletedAt: null } as never),
              sendToThread: (input) =>
                Ref.update(sent, (all) => [...all, input.threadId]).pipe(Effect.as({} as never)),
            }),
          );
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
            Effect.provideContext(context),
          );
          const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
          const { taskId } = yield* automations.putFile({
            text: '---\nname: sentry-issues\non:\n  webhook: {session-key: "issue {{body.issue}}"}\nproject: project:test\nruntime-mode: full-access\n---\n\nLook at {{body.issue}}.\n',
          });
          const task = (yield* scheduled.list()).tasks[0];
          const post = postTo(scheduled, taskId, task?.webhook?.path.split("/").at(-1) ?? "");

          yield* post('{"issue": "A"}', 1);
          const [first] = yield* runRows(sql);
          // A's turn is still going when B and A's next event arrive.
          yield* projectTurn(sql, {
            threadId: "thread:1",
            messageId: first?.message_id ?? "",
            status: "running",
          });
          yield* post('{"issue": "B"}', 2);
          yield* post('{"issue": "A"}', 3);
          yield* post("{}", 4);
          assert.equal(yield* Ref.get(launched), 3);
          assert.deepEqual(yield* Ref.get(sent), ["thread:1"]);
          assert.deepEqual(
            (yield* runRows(sql)).map((row) => [row.trigger, row.status, row.thread_id]),
            [
              ["webhook", "running", "thread:1"],
              ["webhook", "running", "thread:2"],
              ["webhook", "running", "thread:1"],
              ["webhook", "running", "thread:3"],
            ],
          );

          // Once A's thread is deleted, A's next event starts a new one.
          yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = ${NOW} WHERE thread_id = 'thread:1'`;
          yield* post('{"issue": "A"}', 5);
          assert.equal(yield* Ref.get(launched), 4);
          assert.deepEqual(yield* Ref.get(sent), ["thread:1"]);
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a scoped webhook task runs only for its scope's repos and is told which they are", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const sent = yield* Ref.make<ReadonlyArray<string>>([]);
    const launch = ((input: { readonly initialMessage: { readonly text: string } }) =>
      Ref.updateAndGet(sent, (all) => [...all, input.initialMessage.text]).pipe(
        Effect.map((all) => ({ threadId: ThreadId.make(`thread:${all.length}`) })),
      )) as unknown as ThreadLaunchService.ThreadLaunchService["Service"]["launch"];
    const scopes = { repos: () => Effect.succeed(["example-org/harbor", "example-org/z3-ui"]) };
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(servicesLayer(launch, {}, noTargets, {}, scopes));
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
          Effect.provideContext(context),
        );
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        const { taskId } = yield* automations.putFile({
          text: '---\nname: ci-red\non:\n  webhook:\n    filters:\n      - {path: body.repository.full_name, op: in, value: ["{{scope.repos}}"]}\nscope: harbor\nproject: project:test\nruntime-mode: full-access\n---\n\n{{body.repository.full_name}} is red; the scope is {{scope.repos}}.\n',
        });
        const token = (yield* scheduled.list()).tasks[0]?.webhook?.path.split("/").at(-1) ?? "";
        const body = '{"repository": {"full_name": "other/repo"}}';
        const outside = yield* scheduled.triggerWebhook({
          hookId: taskId,
          token,
          method: "POST",
          path: `/api/hooks/${taskId}`,
          query: "",
          headers: { "content-type": "application/json" },
          body: new TextEncoder().encode(body),
          bodyText: body,
        });
        assert.deepInclude(outside, { outcome: "filtered" });
        yield* postTo(
          scheduled,
          taskId,
          token,
        )('{"repository": {"full_name": "Example-org/harbor"}}', 1);
        const [text] = yield* Ref.get(sent);
        assert.include(text, "is red; the scope is example-org/harbor, example-org/z3-ui.");
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

/** A zm that answers what the test says, and remembers what it was asked. */
const makeFakeTargets = () => {
  const fake = {
    acquired: [] as AcquireInput[],
    released: [] as Array<{ handle: string; project: string | null }>,
    statusCalls: [] as Array<{ handle: string; project: string | null }>,
    refuse: null as string | null,
    statusFails: false,
    /** A persistent, specific failure of status; wins over statusFails. */
    statusError: null as ZmError | null,
    /** Failures for the next acquire calls, in order; then `refuse`, then success. */
    acquireErrors: [] as ZmError[],
    releaseFails: false,
    /** Runs when acquire answers, before its answer (a row ending meanwhile). */
    onAcquire: null as Effect.Effect<void> | null,
    statusDies: false,
    releaseAnswers: true,
    answer: { state: "running" } as Omit<RunTargetHandle, "handle">,
    /** Asks opened, withdrawn; and what `ask show` answers (null: still open). */
    asks: [] as ApprovalAsk[],
    withdrawn: [] as string[],
    decision: null as string | null,
    askShowFails: false,
    /** A specific failure of `ask show`; wins over askShowFails. */
    askShowError: null as ZmError | null,
    askNewError: null as ZmError | null,
    withdrawFails: false,
    /** Runs while `ask new` answers (a firing racing its own ask). */
    onAskNew: null as Effect.Effect<void> | null,
    targets: undefined as unknown as ZmRunTargetsShape,
  };
  const byRequest = new Map<string, string>();
  fake.targets = {
    acquire: (input) => {
      fake.acquired.push(input);
      const queued = fake.acquireErrors.shift();
      if (queued !== undefined) return Effect.fail(queued);
      if (fake.refuse !== null) {
        return Effect.fail(new ZmError({ reason: "command_failed", message: fake.refuse }));
      }
      // The same request id answers the same handle, as zm does.
      const handle =
        byRequest.get(input.requestId) ?? `run:${input.binding}/r${byRequest.size + 1}`;
      byRequest.set(input.requestId, handle);
      const answer = { handle, state: "running" };
      return (fake.onAcquire ?? Effect.void).pipe(Effect.orDie, Effect.as(answer));
    },
    status: (input) => {
      fake.statusCalls.push(input);
      if (fake.statusDies) return Effect.die("boom");
      if (fake.statusError !== null) return Effect.fail(fake.statusError);
      return fake.statusFails
        ? Effect.fail(new ZmError({ reason: "command_failed", message: "zm is restarting" }))
        : Effect.succeed({ handle: input.handle, ...fake.answer });
    },
    release: (input) => {
      fake.released.push(input);
      if (fake.releaseFails) {
        return Effect.fail(new ZmError({ reason: "command_failed", message: "zm is restarting" }));
      }
      return Effect.succeed({ handle: input.handle, released: fake.releaseAnswers });
    },
    askNew: (input) => {
      if (fake.askNewError !== null) return Effect.fail(fake.askNewError);
      fake.asks.push(input);
      return (fake.onAskNew ?? Effect.void).pipe(
        Effect.as({ id: `ask-${fake.asks.length}`, status: "open" }),
      );
    },
    askShow: (input) => {
      if (fake.askShowError !== null) return Effect.fail(fake.askShowError);
      if (fake.askShowFails) {
        return Effect.fail(new ZmError({ reason: "command_failed", message: "zm is restarting" }));
      }
      return Effect.succeed(
        fake.withdrawn.includes(input.id)
          ? { id: input.id, status: "withdrawn" }
          : fake.decision === null
            ? { id: input.id, status: "open" }
            : { id: input.id, status: "answered", decision: { decision: fake.decision } },
      );
    },
    askWithdraw: (input) => {
      if (fake.withdrawFails) {
        return Effect.fail(new ZmError({ reason: "command_failed", message: "zm is restarting" }));
      }
      fake.withdrawn.push(input.id);
      return Effect.succeed({});
    },
    askNote: () => Effect.die("no note ask expected"),
    workComment: () => Effect.die("no comment expected"),
    workShow: () => Effect.die("no bead read expected"),
    workSetStatus: () => Effect.die("no bead write expected"),
    fileWork: () => Effect.die("no bead expected"),
  };
  return fake;
};

const RUN_FILE =
  "---\nname: nightly-e2e\non: {manual: true}\naction: run\nrun: {script: test:e2e, ref: release, args: [--shard, 1/4]}\ntarget: run:pc/e2e-box\ntimeout-minutes: 10\nproject: project:test\nruntime-mode: full-access\n---\n";

const targetRows = (sql: SqlClient.SqlClient) =>
  sql<{
    run_id: string;
    status: string;
    started_at: string;
    result: string | null;
    error: string | null;
    target_handle: string | null;
    target_project: string | null;
  }>`SELECT run_id, status, started_at, result, error, target_handle, target_project FROM zm_automation_runs ORDER BY started_at`;

it.effect(
  "starts an action: run task on its run target, records the handle, and skips while it runs",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* TestClock.setTime(Date.parse(NOW));
      const launched = yield* Ref.make(0);
      const fake = makeFakeTargets();
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(
            servicesLayer(launchThreads(launched), {}, fake.targets),
          );
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
            Effect.provideContext(context),
          );
          const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
          const { taskId } = yield* automations.putFile({ text: RUN_FILE });

          yield* scheduled.runNow({ id: ScheduledTaskId.make(taskId) });
          const [first] = yield* targetRows(sql);
          assert.deepInclude(first, {
            status: "running",
            target_handle: "run:e2e-box/r1",
            target_project: "pc",
          });
          assert.equal(fake.acquired.length, 1);
          assert.deepEqual(fake.acquired[0], {
            binding: "e2e-box",
            project: "pc",
            script: "test:e2e",
            ref: "release",
            requestId: requestIdFor(taskId, first?.started_at ?? ""),
            ttlMinutes: 10,
            args: ["--shard", "1/4"],
          });
          assert.equal(yield* Ref.get(launched), 0);
          assert.equal((yield* scheduled.list()).tasks[0]?.lastRunStatus, "succeeded");

          // Skip-while-running holds for run tasks: zm still says the script runs.
          yield* TestClock.adjust("1 second");
          const overlapping = yield* Effect.exit(
            scheduled.runNow({ id: ScheduledTaskId.make(taskId) }),
          );
          assert.isTrue(String(overlapping).includes(ZmScheduledTaskHooks.STILL_RUNNING));
          assert.equal(fake.acquired.length, 1);

          // It ends from `zm target status`.
          fake.answer = { state: "ended", exit: 0, log: "s3://logs/r1" };
          yield* automations.tick();
          assert.deepInclude((yield* targetRows(sql))[0], {
            status: "succeeded",
            result: "exit 0 (log: s3://logs/r1)",
          });

          // A fresh firing starts a new run with a new request id.
          yield* TestClock.adjust("1 second");
          yield* scheduled.runNow({ id: ScheduledTaskId.make(taskId) });
          assert.equal(fake.acquired.length, 2);
          assert.notEqual(fake.acquired[0]?.requestId, fake.acquired[1]?.requestId);

          // A script that wrote its publish file: the ended status carries it, and its blocks
          // reach the desk's queue; one that fails the schema queues nothing.
          const queued = () =>
            sql<{
              readonly blocks_json: string;
            }>`SELECT blocks_json FROM zm_automation_pending_blocks`;
          const before = (yield* queued()).length;
          fake.answer = {
            state: "ended",
            exit: 0,
            publish: {
              s: { type: "text", title: "S", as_of: "2026-11-05T12:00:00Z", markdown: "x" },
            },
          };
          yield* automations.tick();
          const after = yield* queued();
          assert.equal(after.length, before + 1);
          assert.include(after.at(-1)?.blocks_json ?? "", '"markdown":"x"');
          assert.equal((yield* targetRows(sql))[1]?.status, "succeeded");

          yield* TestClock.adjust("1 second");
          yield* scheduled.runNow({ id: ScheduledTaskId.make(taskId) });
          fake.answer = { state: "ended", exit: 0, publish: { s: { type: "nope" } } };
          yield* automations.tick();
          assert.equal((yield* queued()).length, before + 1);
          assert.equal((yield* targetRows(sql))[2]?.status, "succeeded");
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

const APPROVE_FILE = RUN_FILE.replace(
  "timeout-minutes: 10\n",
  "timeout-minutes: 10\napprove: owner\n",
);

/** A firing of an approve task, with a fake zm; `body` drives it. */
const withApproveTask = <E>(
  fake: ReturnType<typeof makeFakeTargets>,
  file: string,
  body: (input: {
    readonly sql: SqlClient.SqlClient;
    readonly taskId: string;
    readonly fire: Effect.Effect<void>;
    /** The firing's outcome as text. */
    readonly fireExit: Effect.Effect<string>;
    readonly automations: Effect.Success<typeof Automations.makeWith>;
  }) => Effect.Effect<void, E>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* TestClock.setTime(Date.parse(NOW));
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(
          servicesLayer(launchThreads(yield* Ref.make(0)), {}, fake.targets),
        );
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
          Effect.provideContext(context),
        );
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        const { taskId } = yield* automations.putFile({ text: file });
        const runNow = scheduled.runNow({ id: ScheduledTaskId.make(taskId) });
        const fire = runNow.pipe(Effect.asVoid, Effect.orDie);
        yield* body({
          sql,
          taskId,
          fire,
          fireExit: Effect.exit(runNow).pipe(Effect.map(String)),
          automations,
        });
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory));

it.effect("an approve task opens one ask and acquires nothing, and skips while waiting", () => {
  const fake = makeFakeTargets();
  return withApproveTask(fake, APPROVE_FILE, ({ sql, fire, fireExit, automations }) =>
    Effect.gen(function* () {
      yield* fire;
      assert.equal(fake.acquired.length, 0);
      assert.equal(fake.asks.length, 1);
      assert.equal(fake.asks[0]?.project, "pc");
      assert.include(fake.asks[0]?.question, "nightly-e2e");
      assert.include(fake.asks[0]?.question, "test:e2e");
      assert.include(fake.asks[0]?.question, "release");
      assert.include(fake.asks[0]?.question, "e2e-box");
      assert.include(fake.asks[0]?.context, "someone pressing Run now");
      assert.include(fake.asks[0]?.context, "passes 2 arguments");
      assert.include(fake.asks[0]?.context, "up to 10 minutes");
      const [row] = yield* sql<{
        status: string;
        target_ask: string | null;
        result: string | null;
      }>`
        SELECT status, target_ask, result FROM zm_automation_runs`;
      assert.deepInclude(row, { status: "running", target_ask: "ask-1" });

      // Still waiting: another firing is skipped and opens no second ask.
      yield* automations.tick();
      yield* TestClock.adjust("1 second");
      const overlapping = yield* fireExit;
      assert.include(overlapping, ZmScheduledTaskHooks.STILL_RUNNING);
      assert.equal(fake.asks.length, 1);
      assert.equal(fake.acquired.length, 0);
      assert.equal((yield* targetRows(sql)).length, 1);
    }),
  );
});

it.effect(
  "an approved firing acquires once, with its own request id, and then runs normally",
  () => {
    const fake = makeFakeTargets();
    return withApproveTask(fake, APPROVE_FILE, ({ sql, taskId, fire, automations }) =>
      Effect.gen(function* () {
        yield* fire;
        const [waiting] = yield* targetRows(sql);
        fake.decision = "a";
        fake.askShowFails = true;
        yield* automations.tick();
        assert.equal(fake.acquired.length, 0, "zm down: still waiting");
        fake.askShowFails = false;
        yield* TestClock.adjust("2 hours");
        yield* automations.tick();
        yield* automations.tick();
        yield* automations.tick();
        assert.equal(fake.acquired.length, 1);
        assert.deepEqual(fake.acquired[0], {
          binding: "e2e-box",
          project: "pc",
          script: "test:e2e",
          ref: "release",
          requestId: requestIdFor(taskId, waiting?.started_at ?? ""),
          ttlMinutes: 10,
          args: ["--shard", "1/4"],
          waitSeconds: 30,
        });
        const [row] = yield* targetRows(sql);
        assert.deepInclude(row, { status: "running", target_handle: "run:e2e-box/r1" });
        // The time limit counts from the approval, not the firing.
        assert.notEqual(row?.started_at, waiting?.started_at);
        assert.equal(fake.released.length, 0);
        // It settles like any run.
        fake.answer = { state: "ended", exit: 0 };
        yield* automations.tick();
        assert.equal((yield* targetRows(sql))[0]?.status, "succeeded");
      }),
    );
  },
);

it.effect("a declined approval ends the firing skipped without acquiring", () => {
  const fake = makeFakeTargets();
  return withApproveTask(fake, APPROVE_FILE, ({ sql, fire, automations }) =>
    Effect.gen(function* () {
      yield* fire;
      fake.decision = "b";
      yield* automations.tick();
      assert.deepInclude((yield* targetRows(sql))[0], {
        status: "skipped",
        result: "Declined by the owner.",
      });
      assert.equal(fake.acquired.length, 0);
      // Not running: the next firing asks again.
      yield* TestClock.adjust("1 second");
      yield* fire;
      assert.equal(fake.asks.length, 2);
    }),
  );
});

it.effect("an unanswered approval is withdrawn at the task's timeout, or after a day", () => {
  const fake = makeFakeTargets();
  return withApproveTask(fake, APPROVE_FILE, ({ sql, fire, automations }) =>
    Effect.gen(function* () {
      yield* fire;
      yield* TestClock.adjust("9 minutes");
      yield* automations.tick();
      assert.equal(fake.withdrawn.length, 0);
      yield* TestClock.adjust("2 minutes");
      yield* automations.tick();
      assert.deepEqual(fake.withdrawn, ["ask-1"]);
      assert.deepInclude((yield* targetRows(sql))[0], {
        status: "skipped",
        result: "No decision in time.",
      });
      assert.equal(fake.acquired.length, 0);
    }),
  ).pipe(
    Effect.andThen(() => {
      const noTimeout = makeFakeTargets();
      return withApproveTask(
        noTimeout,
        APPROVE_FILE.replace("timeout-minutes: 10\n", ""),
        ({ sql, fire, automations }) =>
          Effect.gen(function* () {
            yield* fire;
            yield* TestClock.adjust("23 hours");
            yield* automations.tick();
            assert.equal(noTimeout.withdrawn.length, 0);
            yield* TestClock.adjust("2 hours");
            yield* automations.tick();
            assert.deepEqual(noTimeout.withdrawn, ["ask-1"]);
            assert.equal((yield* targetRows(sql))[0]?.status, "skipped");
          }),
      );
    }),
  );
});

it.effect("a losing settle pass releases nothing the winner holds, but a dead row's run", () => {
  const fake = makeFakeTargets();
  return withApproveTask(fake, APPROVE_FILE, ({ sql, fire, automations }) =>
    Effect.gen(function* () {
      yield* fire;
      const [first] = yield* targetRows(sql);
      const runId = first?.run_id ?? "";
      fake.decision = "a";
      // Another pass records the same handle between our acquire and our write.
      fake.onAcquire = AutomationStore.startApprovedRun(
        runId,
        "run:e2e-box/r1",
        "2026-11-05T12:30:00.000Z",
      ).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie, Effect.asVoid);
      yield* automations.tick();
      assert.equal(fake.acquired.length, 1);
      assert.equal(fake.released.length, 0, "the winner's live run stays");
      assert.deepInclude((yield* targetRows(sql))[0], { status: "running" });

      // A row that ended meanwhile gives its run back.
      fake.onAcquire = null;
      fake.answer = { state: "ended", exit: 0 };
      yield* automations.tick();
      fake.decision = "a";
      yield* TestClock.adjust("1 second");
      yield* fire;
      const row = (yield* targetRows(sql)).find((r) => r.target_handle === null);
      fake.onAcquire = AutomationStore.finishRun({
        runId: row?.run_id ?? "",
        status: "skipped",
        endedAt: NOW,
        result: null,
        error: null,
      }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie);
      yield* automations.tick();
      assert.equal(fake.released.length, 1);
    }),
  );
});

it.effect("an ask zm cannot read or withdraw ends the row once the deadline passes", () => {
  const fake = makeFakeTargets();
  return withApproveTask(fake, APPROVE_FILE, ({ sql, fire, automations }) =>
    Effect.gen(function* () {
      yield* fire;
      fake.askShowError = new ZmError({
        reason: "command_failed",
        message: "zm ask show exited 1: zm: not_found: no such ask",
      });
      // Before the deadline even not_found keeps waiting.
      yield* TestClock.adjust("5 minutes");
      yield* automations.tick();
      assert.equal((yield* targetRows(sql))[0]?.status, "running");
      yield* TestClock.adjust("6 minutes");
      yield* automations.tick();
      assert.deepInclude((yield* targetRows(sql))[0], {
        status: "skipped",
        result: "No decision in time.",
      });
    }),
  ).pipe(
    Effect.andThen(() => {
      const down = makeFakeTargets();
      return withApproveTask(down, APPROVE_FILE, ({ sql, fire, automations }) =>
        Effect.gen(function* () {
          yield* fire;
          down.askShowFails = true;
          down.withdrawFails = true;
          yield* TestClock.adjust("11 minutes");
          yield* automations.tick();
          assert.equal((yield* targetRows(sql))[0]?.status, "running", "zm down: still tries");
          yield* TestClock.adjust("1 hour");
          yield* automations.tick();
          assert.deepInclude((yield* targetRows(sql))[0], {
            status: "skipped",
            result: "No decision in time.",
          });
          assert.equal(down.acquired.length, 0);
        }),
      );
    }),
  );
});

it.effect(
  "a withdrawn ask, a free-text answer and a sent-back ask all end the firing skipped",
  () => {
    const fake = makeFakeTargets();
    return withApproveTask(fake, APPROVE_FILE, ({ sql, fire, automations }) =>
      Effect.gen(function* () {
        yield* fire;
        fake.withdrawn.push("ask-1");
        yield* automations.tick();
        assert.deepInclude((yield* targetRows(sql))[0], {
          status: "skipped",
          result: "The approval ask was withdrawn.",
        });
        yield* TestClock.adjust("1 second");
        yield* fire;
        fake.decision = "other";
        yield* automations.tick();
        assert.deepInclude((yield* targetRows(sql))[1], {
          status: "skipped",
          result: "Declined by the owner.",
        });
        yield* TestClock.adjust("1 second");
        yield* fire;
        fake.decision = "needs_context";
        yield* automations.tick();
        assert.deepInclude((yield* targetRows(sql))[2], {
          status: "skipped",
          result: "Sent back for more context; nothing was approved.",
        });
        assert.equal(fake.acquired.length, 0);
      }),
    );
  },
);

it.effect(
  "the row exists before the ask: a failed ask fails it, a lost row withdraws the ask",
  () => {
    const fake = makeFakeTargets();
    return withApproveTask(fake, APPROVE_FILE, ({ sql, fire, automations }) =>
      Effect.gen(function* () {
        // The row exists while the ask opens, so an overlapping firing is skipped by it.
        let during = 0;
        fake.onAskNew = AutomationStore.runningRuns().pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.orDie,
          Effect.tap((runs) => Effect.sync(() => (during = runs.length))),
          Effect.asVoid,
        );
        yield* fire;
        assert.equal(during, 1, "the row exists before zm is asked");
        assert.equal(fake.asks.length, 1);
        assert.deepInclude((yield* targetRows(sql))[0], { status: "running" });
        yield* automations.tick();
        assert.equal((yield* targetRows(sql))[0]?.status, "running");

        // zm refuses to open an ask: the row fails, nothing is left waiting.
        fake.onAskNew = null;
        fake.decision = "b";
        yield* automations.tick();
        fake.decision = null;
        fake.askNewError = new ZmError({
          reason: "command_failed",
          message: "zm ask new exited 1: zm: unavailable: try later",
        });
        yield* TestClock.adjust("1 minute");
        yield* Effect.exit(fire);
        const rows = yield* targetRows(sql);
        assert.deepInclude(rows.at(-1), { status: "failed" });
        assert.include(rows.at(-1)?.error, "Could not ask the owner");
        assert.equal(fake.asks.length, 1);

        // The row ended while its ask opened: the ask is taken back.
        fake.askNewError = null;
        yield* TestClock.adjust("1 minute");
        fake.onAskNew =
          sql`UPDATE zm_automation_runs SET status = 'lost' WHERE target_ask = 'opening'`.pipe(
            Effect.orDie,
            Effect.asVoid,
          );
        yield* fire;
        assert.equal(fake.asks.length, 2);
        assert.deepEqual(fake.withdrawn, ["ask-2"]);
      }),
    );
  },
);

it("builds zm ask argv: a card with approve (a) and decline (b), scoped to the project", () => {
  const args = askNewArgs({
    project: "pc",
    title: "T",
    question: "Q?",
    context: "C",
    background: "",
  });
  assert.deepEqual(args.slice(0, 2), ["ask", "new"]);
  assert.equal(args[2], "Q?");
  assert.deepEqual(args.slice(-3), ["--json", "-P", "pc"]);
  assert.equal(args.filter((arg) => arg === "--choice").length, 2);
  assert.isTrue(args[args.indexOf("--choice") + 1]?.startsWith("Approve"));
  assert.equal(args[args.indexOf("--recommend") + 1], "b");
  assert.deepEqual(askShowArgs({ id: "m1", project: null }), ["ask", "show", "m1", "--json"]);
  assert.deepEqual(askWithdrawArgs({ id: "m1", project: "pc" }), [
    "ask",
    "withdraw",
    "m1",
    "--json",
    "-P",
    "pc",
  ]);
});

it("derives one single-word request id per firing, within zm's size limit", () => {
  const id = requestIdFor("task-a", "2026-11-05T12:00:00.000Z");
  assert.equal(id, requestIdFor("task-a", "2026-11-05T12:00:00.000Z"));
  assert.notEqual(id, requestIdFor("task-a", "2026-11-05T12:00:01.000Z"));
  assert.notEqual(id, requestIdFor("task-b", "2026-11-05T12:00:00.000Z"));
  assert.match(id, /^[A-Za-z0-9._-]+$/);
  const long = requestIdFor("t ".repeat(300), "2026-11-05T12:00:00.000Z");
  assert.isAtMost(new TextEncoder().encode(long).length, 200);
  assert.match(long, /^[A-Za-z0-9._-]+$/);
  assert.equal(long, requestIdFor("t ".repeat(300), "2026-11-05T12:00:00.000Z"));
});

it.effect("sets and clears a task's plain-words description without touching the rest", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const fake = makeFakeTargets();
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(
          servicesLayer(launchThreads(yield* Ref.make(0)), {}, fake.targets),
        );
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        const { taskId, text } = yield* automations.putFile({ text: RUN_FILE });
        yield* automations.describe(taskId, "  Runs the end-to-end tests.  ");
        const described = (yield* automations.getFile(taskId)).text;
        assert.include(described, "description: Runs the end-to-end tests.\n");
        assert.equal(described.replace("description: Runs the end-to-end tests.\n", ""), text);
        yield* automations.describe(taskId, "");
        assert.equal((yield* automations.getFile(taskId)).text, text);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("records zm's refusal as a failed run and counts it", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* TestClock.setTime(Date.parse(NOW));
    const fake = makeFakeTargets();
    fake.refuse = "zm target exited 1: zm: forbidden: script not allowed";
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(
          servicesLayer(launchThreads(yield* Ref.make(0)), {}, fake.targets),
        );
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
          Effect.provideContext(context),
        );
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        const { taskId } = yield* automations.putFile({ text: RUN_FILE });
        yield* scheduled.runNow({ id: ScheduledTaskId.make(taskId) });
        const [failed] = yield* targetRows(sql);
        assert.deepInclude(failed, {
          status: "failed",
          error: "zm target exited 1: zm: forbidden: script not allowed",
          target_handle: null,
        });
        const task = (yield* scheduled.list()).tasks[0];
        assert.equal(task?.lastRunStatus, "failed");
        yield* automations.tick();
        assert.deepInclude((yield* automations.list()).automations[0], { failureStreak: 1 });
        // A failed run is not running: the next firing is not skipped.
        yield* TestClock.adjust("1 second");
        yield* scheduled.runNow({ id: ScheduledTaskId.make(taskId) });
        assert.equal(fake.acquired.length, 2);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

const CLOUD_FILE =
  "---\nname: cloud-fix\non: {manual: true}\nengine: {id: claudeAgent, model: claude-haiku-5-5}\ntarget: cloud:claude-cloud\ntimeout-minutes: 60\nproject: project:test\nruntime-mode: full-access\n---\n\nFix the flaky test.\n";

it.effect(
  "an agent task with a cloud target runs as a cloud run and settles by its pull request",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* TestClock.setTime(Date.parse(NOW));
      const launches = yield* Ref.make(0);
      const launched: Array<{ cwd: string; prompt: string; cloud: string }> = [];
      let removed = false;
      let status: {
        state: "running" | "pr-opened" | "ready" | "failed";
        pullRequest: { url: string; summary: string } | null;
        diff?: { files: number; added: number; removed: number };
      } = { state: "running", pullRequest: null };
      let prState = "OPEN";
      const cloud: Partial<CloudRuns.CloudRunsShape> = {
        cloudNames: Effect.succeed(["claude-cloud", "codex-cloud", "cursor-cloud", "team-pool"]),
        launch: (input) =>
          removed && input.cloud === "team-pool"
            ? Effect.fail(
                new CloudRunError({ message: "No cloud target or environment named team-pool." }),
              )
            : Effect.sync(() => {
                launched.push({ cwd: input.cwd, prompt: input.prompt, cloud: input.cloud });
                return {
                  runId: `z3run${launched.length}`,
                  target: "claude-cloud" as const,
                  environment: input.cloud === "team-pool" ? "team-pool" : null,
                  sessionId: "s",
                  sessionUrl: "https://claude.ai/code/s",
                  repo: "acme/app",
                  threadId: null,
                  bead: null,
                  launchedAt: 0,
                  notice: null,
                  recorded: true,
                  recordedOnBead: false,
                };
              }),
        status: (runId) =>
          Effect.succeed({
            runId,
            target: "claude-cloud" as const,
            environment: null,
            sessionId: "s",
            sessionUrl: "https://claude.ai/code/s",
            repo: "acme/app",
            threadId: null,
            bead: null,
            launchedAt: 0,
            note: null,
            state: status.state,
            pullRequest:
              status.pullRequest === null
                ? null
                : { ...status.pullRequest, headSha: "abc", state: prState },
            diff: status.diff ?? null,
          }),
      };
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(
            servicesLayer(
              launchThreads(launches),
              {},
              noTargets,
              {},
              ScopeRepos.unavailable,
              cloud,
            ),
          );
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
            Effect.provideContext(context),
          );
          const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
          const { taskId } = yield* automations.putFile({ text: CLOUD_FILE });
          const task = (yield* scheduled.list()).tasks.find((entry) => entry.id === taskId);
          yield* sql`INSERT INTO projection_projects ${sql.insert({
            project_id: task!.projectId,
            title: "Test",
            workspace_root: "/repo/test",
            scripts_json: "[]",
            created_at: NOW,
            updated_at: NOW,
            deleted_at: null,
          })}`;
          const last = () => targetRows(sql).pipe(Effect.map((rows) => rows[rows.length - 1]));
          const fire = Effect.gen(function* () {
            yield* TestClock.adjust("1 second");
            yield* scheduled.runNow({ id: ScheduledTaskId.make(taskId) });
          });

          yield* fire;
          assert.equal(yield* Ref.get(launches), 0);
          assert.deepEqual(
            launched.map((entry) => [entry.cwd, entry.cloud]),
            [["/repo/test", "claude-cloud"]],
          );
          assert.include(launched[0]?.prompt, "Fix the flaky test.");
          assert.deepInclude(yield* last(), { status: "running", target_handle: "cloud:z3run1" });

          yield* automations.tick();
          assert.equal((yield* last())?.status, "running");
          status = {
            state: "pr-opened",
            pullRequest: {
              url: "https://github.com/acme/app/pull/7",
              summary: "Pinned the clock.",
            },
          };
          yield* automations.tick();
          assert.deepInclude(yield* last(), {
            status: "succeeded",
            result: "https://github.com/acme/app/pull/7 Pinned the clock.",
          });

          // Its pull request closed unmerged: the run failed.
          status = {
            state: "pr-opened",
            pullRequest: { url: "https://github.com/acme/app/pull/8", summary: "" },
          };
          prState = "CLOSED";
          yield* fire;
          yield* automations.tick();
          assert.deepInclude(yield* last(), {
            status: "failed",
            error: "The run's pull request was closed without merging.",
          });
          prState = "OPEN";

          // No pull request within the task's timeout: expired.
          status = { state: "running", pullRequest: null };
          yield* fire;
          yield* TestClock.adjust("61 minutes");
          yield* automations.tick();
          assert.equal((yield* last())?.status, "expired");

          // A target that reports its own end (Codex cloud) settles without a pull request.
          status = { state: "ready", pullRequest: null, diff: { files: 2, added: 12, removed: 3 } };
          yield* fire;
          yield* automations.tick();
          assert.deepInclude(yield* last(), {
            status: "succeeded",
            result: "https://claude.ai/code/s Finished with a diff: +12 -3 in 2 files.",
          });
          status = { state: "failed", pullRequest: null };
          yield* fire;
          yield* automations.tick();
          assert.deepInclude(yield* last(), { status: "failed", error: "The cloud run failed." });

          // A named environment removed after the file was saved: the run is refused, saying why.
          yield* automations.putFile({
            taskId,
            text: CLOUD_FILE.replace("cloud:claude-cloud", "cloud:team-pool"),
          });
          removed = true;
          yield* fire;
          assert.deepInclude(yield* last(), {
            status: "failed",
            error: "No cloud target or environment named team-pool.",
          });
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("settles a run by its target's state, and releases one past its timeout", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* TestClock.setTime(Date.parse(NOW));
    const fake = makeFakeTargets();
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(
          servicesLayer(launchThreads(yield* Ref.make(0)), {}, fake.targets),
        );
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
          Effect.provideContext(context),
        );
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        const { taskId } = yield* automations.putFile({
          text: RUN_FILE.replace("run:pc/e2e-box", "run:e2e-box"),
        });
        const last = () => targetRows(sql).pipe(Effect.map((rows) => rows[rows.length - 1]));
        const fire = Effect.gen(function* () {
          yield* TestClock.adjust("1 second");
          yield* scheduled.runNow({ id: ScheduledTaskId.make(taskId) });
        });

        yield* fire;
        assert.equal((yield* last())?.target_project, null);
        assert.equal(fake.acquired[0]?.project, null);

        // Still running and zm briefly unreachable: stays running.
        fake.statusFails = true;
        yield* automations.tick();
        assert.equal((yield* last())?.status, "running");
        fake.statusFails = false;

        fake.answer = { state: "ended", exit: 3 };
        yield* automations.tick();
        assert.deepInclude(yield* last(), { status: "failed", error: "exit 3" });
        assert.deepEqual(fake.statusCalls.at(-1), { handle: "run:e2e-box/r1", project: null });

        for (const [answer, status, message] of [
          [{ state: "expired", exit: 124 }, "expired", "time limit"],
          [{ state: "reclaimed" }, "failed", "owner took the compute back"],
          [{ state: "lost" }, "lost", "lost track"],
        ] as const) {
          yield* fire;
          fake.answer = answer;
          yield* automations.tick();
          const row = yield* last();
          assert.equal(row?.status, status);
          assert.include(row?.error ?? "", message);
        }

        // Past timeout-minutes (10): release, then expired. A release zm refuses leaves it running.
        yield* fire;
        fake.answer = { state: "running" };
        yield* automations.tick();
        assert.equal((yield* last())?.status, "running");
        assert.equal(fake.released.length, 0);
        yield* TestClock.adjust("11 minutes");
        fake.releaseAnswers = false;
        yield* automations.tick();
        assert.equal((yield* last())?.status, "running");
        fake.releaseAnswers = true;
        yield* automations.tick();
        assert.equal((yield* last())?.status, "expired");
        assert.include((yield* last())?.error ?? "", "Still running after 10 minutes");
        assert.deepEqual(fake.released.at(-1), { handle: "run:e2e-box/r5", project: null });
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("adds the run target columns to an older runs table, once", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE zm_automation_runs (
      run_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, trigger TEXT NOT NULL, status TEXT NOT NULL,
      started_at TEXT NOT NULL, ended_at TEXT, thread_id TEXT, message_id TEXT, result TEXT,
      error TEXT, url TEXT, counted INTEGER NOT NULL DEFAULT 0
    )`;
    yield* AutomationStoreEnsure();
    yield* AutomationStoreEnsure();
    const columns = (yield* sql<{ name: string }>`PRAGMA table_info(zm_automation_runs)`).map(
      (column) => column.name,
    );
    assert.includeMembers(columns, ["target_handle", "target_project", "session_key"]);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it("spells the zm target commands as zm's SPEC 20 CLI takes them", () => {
  const input = {
    binding: "e2e-box",
    project: "pc",
    script: "test:e2e",
    ref: "release",
    requestId: "z3-task-a",
    ttlMinutes: 10,
    args: ["--shard", "1/4"],
  };
  assert.deepEqual(acquireArgs(input), [
    "target",
    "acquire",
    "e2e-box",
    "--script",
    "test:e2e",
    "--ref",
    "release",
    "--request-id",
    "z3-task-a",
    "--ttl",
    "10m",
    "--json",
    "-P",
    "pc",
    "--",
    "--shard",
    "1/4",
  ]);
  assert.deepEqual(acquireArgs({ ...input, project: null, ttlMinutes: null, args: [] }), [
    "target",
    "acquire",
    "e2e-box",
    "--script",
    "test:e2e",
    "--ref",
    "release",
    "--request-id",
    "z3-task-a",
    "--json",
  ]);
  const where = { handle: "run:e2e-box/r1", project: "pc" };
  assert.deepEqual(statusArgs(where), ["target", "status", "run:e2e-box/r1", "--json", "-P", "pc"]);
  assert.deepEqual(releaseArgs({ ...where, project: null }), [
    "target",
    "release",
    "run:e2e-box/r1",
    "--json",
  ]);
});

const timedOut = () =>
  new ZmError({
    reason: "command_failed",
    message: "zm target did not answer within 6 minutes.",
  });
const notFound = () =>
  new ZmError({
    reason: "command_failed",
    message: 'zm target exited 1: zm: not_found: no handle "run:e2e-box/r1"',
  });

/** Runs `body` with a started automation from `file`, a fake zm and the services. */
const withRunTask = <A, E, R>(
  file: string,
  body: (input: {
    sql: SqlClient.SqlClient;
    fake: ReturnType<typeof makeFakeTargets>;
    taskId: string;
    scheduled: ScheduledTaskService.ScheduledTaskService["Service"];
    automations: Automations.Automations;
    fire: Effect.Effect<
      void,
      Effect.Error<ReturnType<ScheduledTaskService.ScheduledTaskService["Service"]["runNow"]>>
    >;
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* TestClock.setTime(Date.parse(NOW));
    const fake = makeFakeTargets();
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(
          servicesLayer(launchThreads(yield* Ref.make(0)), {}, fake.targets),
        );
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
          Effect.provideContext(context),
        );
        const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
        const { taskId } = yield* automations.putFile({ text: file });
        const fire = Effect.gen(function* () {
          yield* TestClock.adjust("1 second");
          yield* scheduled.runNow({ id: ScheduledTaskId.make(taskId) });
        });
        return yield* body({ sql, fake, taskId, scheduled, automations, fire });
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory));

const NO_TIMEOUT_FILE = RUN_FILE.replace("timeout-minutes: 10\n", "");

it.effect("a run zm no longer knows is lost; other status failures wait for the timeout", () =>
  withRunTask(RUN_FILE, ({ sql, fake, automations, fire }) =>
    Effect.gen(function* () {
      const last = () => targetRows(sql).pipe(Effect.map((rows) => rows[rows.length - 1]));
      yield* fire;
      fake.statusError = notFound();
      yield* automations.tick();
      assert.deepInclude(yield* last(), { status: "lost", error: "zm no longer knows this run." });

      // Persistent failure inside the timeout: still running.
      fake.statusError = timedOut();
      yield* fire;
      yield* automations.tick();
      assert.equal((yield* last())?.status, "running");
      // Past it, and release also fails: lost.
      yield* TestClock.adjust("11 minutes");
      fake.releaseFails = true;
      yield* automations.tick();
      assert.equal((yield* last())?.status, "lost");

      // Past it, and release works: expired.
      fake.releaseFails = false;
      yield* fire;
      yield* TestClock.adjust("11 minutes");
      yield* automations.tick();
      assert.equal((yield* last())?.status, "expired");
      assert.equal(fake.released.length, 2);
    }),
  ),
);

it.effect("a task with no timeout stays running through a failing status", () =>
  withRunTask(NO_TIMEOUT_FILE, ({ sql, fake, automations, fire }) =>
    Effect.gen(function* () {
      yield* fire;
      fake.statusError = timedOut();
      yield* TestClock.adjust("3 days");
      yield* automations.tick();
      assert.equal((yield* targetRows(sql))[0]?.status, "running");
      assert.equal(fake.released.length, 0);
    }),
  ),
);

it.effect("asks again with the same request id when acquire timed out, and uses the handle", () =>
  withRunTask(RUN_FILE, ({ sql, fake, fire }) =>
    Effect.gen(function* () {
      fake.acquireErrors = [timedOut()];
      yield* fire;
      assert.equal(fake.acquired.length, 2);
      assert.equal(fake.acquired[0]?.requestId, fake.acquired[1]?.requestId);
      assert.deepInclude((yield* targetRows(sql))[0], {
        status: "running",
        target_handle: "run:e2e-box/r1",
      });
    }),
  ),
);

it.effect("keeps a twice timed-out acquire running and settles it by asking again", () =>
  withRunTask(RUN_FILE, ({ sql, fake, automations, scheduled, taskId, fire }) =>
    Effect.gen(function* () {
      const last = () => targetRows(sql).pipe(Effect.map((rows) => rows[rows.length - 1]));
      fake.acquireErrors = [timedOut(), timedOut()];
      yield* fire;
      assert.deepInclude(yield* last(), { status: "running", target_handle: null });
      assert.equal((yield* scheduled.list()).tasks[0]?.lastRunStatus, "succeeded");
      // Later firings skip while it is unresolved, and the skip check asks zm once more with
      // the same request id (still silent): no second run under a new request id.
      fake.acquireErrors = [timedOut()];
      const skipped = yield* Effect.exit(scheduled.runNow({ id: ScheduledTaskId.make(taskId) }));
      assert.isTrue(Exit.isFailure(skipped));
      assert.equal((yield* last())?.target_handle, null);
      assert.equal(new Set(fake.acquired.map((a) => a.requestId)).size, 1);

      // zm answers: the row learns the handle and settles by status.
      yield* automations.tick();
      assert.equal((yield* last())?.target_handle, "run:e2e-box/r1");
      fake.answer = { state: "ended", exit: 0 };
      yield* automations.tick();
      assert.equal((yield* last())?.status, "succeeded");

      // Never confirmed by the timeout: lost, and the row says what zm last answered.
      fake.acquireErrors = [timedOut(), timedOut()];
      yield* fire;
      assert.deepInclude(yield* last(), { status: "running", target_handle: null });
      assert.include((yield* last())?.result, "zm target did not answer within 6 minutes.");
      yield* TestClock.adjust("11 minutes");
      fake.acquireErrors = [
        new ZmError({ reason: "command_failed", message: "zm: driver local: no slot free" }),
      ];
      yield* automations.tick();
      assert.equal((yield* last())?.status, "lost");
      assert.include((yield* last())?.error, "zm: driver local: no slot free");
    }),
  ),
);

it.effect("a clear refusal after a timeout-free acquire stays a failed row", () =>
  withRunTask(RUN_FILE, ({ sql, fake, fire }) =>
    Effect.gen(function* () {
      fake.refuse = "zm target exited 1: zm: forbidden: script not allowed";
      yield* fire;
      assert.equal(fake.acquired.length, 1);
      assert.deepInclude((yield* targetRows(sql))[0], { status: "failed", target_handle: null });
    }),
  ),
);

it.effect("releases a started run whose row could not be recorded", () =>
  withRunTask(RUN_FILE, ({ sql, fake, scheduled, taskId }) =>
    Effect.gen(function* () {
      yield* sql`CREATE TRIGGER no_runs BEFORE INSERT ON zm_automation_runs
        BEGIN SELECT RAISE(ABORT, 'disk full'); END`;
      yield* scheduled.runNow({ id: ScheduledTaskId.make(taskId) }).pipe(Effect.ignore);
      assert.equal(fake.acquired.length, 1);
      assert.deepEqual(fake.released, [{ handle: "run:e2e-box/r1", project: "pc" }]);
    }),
  ),
);

it.effect("a webhook run task with a session key still skips while the last run goes", () =>
  withRunTask(
    "---\nname: hooked\non: {webhook: true}\naction: run\nrun: {script: test}\ntarget: run:e2e-box\nproject: project:test\nruntime-mode: full-access\n---\n",
    ({ sql, fake, scheduled, taskId, automations }) =>
      Effect.gen(function* () {
        const withSql = Effect.provideService(SqlClient.SqlClient, sql);
        const { meta } = yield* AutomationStore.readMeta(taskId).pipe(withSql);
        yield* AutomationStore.writeMeta(taskId, { ...meta, sessionKey: "{{body.a}}" }).pipe(
          withSql,
        );
        const token = (yield* scheduled.list()).tasks[0]?.webhook?.path.split("/").at(-1) ?? "";
        const hit = (body: string) =>
          scheduled.triggerWebhook({
            hookId: taskId,
            token,
            method: "POST",
            path: `/api/hooks/${taskId}`,
            query: "",
            headers: { "content-type": "application/json" },
            body: new TextEncoder().encode(body),
            bodyText: body,
          });
        yield* hit('{"a":"1"}');
        yield* TestClock.adjust("1 second");
        yield* hit('{"a":"2"}');
        yield* TestClock.adjust("1 second");
        yield* automations.tick();
        assert.equal(fake.acquired.length, 1);
        assert.deepEqual(
          (yield* targetRows(sql)).map((row) => row.status),
          ["running", "skipped"],
        );
      }),
  ),
);

const zmFailure = (code: string, message: string) =>
  new ZmError({
    reason: "command_failed",
    message: `zm target exited 1: zm: ${code}: ${message}`,
  });

it("classifies zm's stderr codes: unclear, refusal or not found", () => {
  const unclear = [
    zmFailure("unavailable", "zm-run-tart did not answer acquire; retry with the same request_id"),
    zmFailure("unavailable", "busy"),
    zmFailure("internal", "boom"),
    zmFailure("forbidden", "x; retry with the same request_id"),
    timedOut(),
    new ZmError({ reason: "unexpected_output", message: "zm printed JSON T3 cannot read" }),
  ];
  const refusals = ["bad_request", "forbidden", "conflict", "not_implemented", "not_found"].map(
    (code) => zmFailure(code, "no"),
  );
  for (const error of unclear) assert.isTrue(isUnclear(error), error.message);
  for (const error of refusals) assert.isFalse(isUnclear(error), error.message);
  assert.isTrue(isNotFound(zmFailure("not_found", 'no handle "run:vm/r9"')));
  // Only the code counts, not words in the message.
  assert.isFalse(isNotFound(zmFailure("forbidden", "script not found, 404")));
  assert.isFalse(isNotFound(zmFailure("unavailable", "not_found upstream")));
  assert.isFalse(
    isUnclear(new ZmError({ reason: "not_installed", message: "zm is not installed" })),
  );
});

it.effect("an acquire that zm says to retry, or that fails internally, is never a failed row", () =>
  withRunTask(RUN_FILE, ({ sql, fake, fire }) =>
    Effect.gen(function* () {
      const last = () => targetRows(sql).pipe(Effect.map((rows) => rows[rows.length - 1]));
      for (const error of [
        zmFailure(
          "unavailable",
          "zm-run-tart did not answer acquire; retry with the same request_id",
        ),
        zmFailure("internal", "boom"),
      ]) {
        const before = fake.acquired.length;
        fake.acquireErrors = [error, error];
        yield* fire.pipe(Effect.ignore);
        assert.equal(fake.acquired.length - before, 2);
        assert.deepInclude(yield* last(), { status: "running", target_handle: null });
        // Free the slot for the next case.
        yield* sql`UPDATE zm_automation_runs SET status = 'lost' WHERE status = 'running'`;
      }
      // One unavailable then success: the retry's handle is used.
      fake.acquireErrors = [zmFailure("unavailable", "busy")];
      yield* fire;
      assert.equal((yield* last())?.target_handle, "run:e2e-box/r1");
    }),
  ),
);

it.effect("bad_request, forbidden, conflict and not_implemented refuse at once", () =>
  withRunTask(RUN_FILE, ({ sql, fake, fire }) =>
    Effect.gen(function* () {
      for (const code of ["bad_request", "forbidden", "conflict", "not_implemented"]) {
        const before = fake.acquired.length;
        fake.acquireErrors = [zmFailure(code, "nope")];
        yield* fire.pipe(Effect.ignore);
        assert.equal(fake.acquired.length - before, 1, code);
        const rows = yield* targetRows(sql);
        assert.deepInclude(rows[rows.length - 1], { status: "failed", target_handle: null });
        assert.include(rows[rows.length - 1]?.error ?? "", `zm: ${code}:`);
      }
    }),
  ),
);

it.effect(
  "settles a pending row from its stored payload, with short waits and a refusal ending it",
  () =>
    withRunTask(RUN_FILE, ({ sql, fake, automations, taskId, fire }) =>
      Effect.gen(function* () {
        const withSql = Effect.provideService(SqlClient.SqlClient, sql);
        const last = () => targetRows(sql).pipe(Effect.map((rows) => rows[rows.length - 1]));
        fake.acquireErrors = [timedOut(), timedOut()];
        yield* fire;
        const original = fake.acquired[0];
        // The file changes while the row is pending: the retry still asks for the first call's run.
        const { meta } = yield* AutomationStore.readMeta(taskId).pipe(withSql);
        yield* AutomationStore.writeMeta(taskId, {
          ...meta,
          run: { script: "other" },
          target: "run:elsewhere",
          timeoutMinutes: 10,
        }).pipe(withSql);
        fake.acquireErrors = [zmFailure("unavailable", "busy")];
        yield* automations.tick();
        assert.equal((yield* last())?.status, "running");
        const retry = fake.acquired.at(-1);
        assert.deepEqual(
          { ...retry, waitSeconds: undefined },
          { ...original, waitSeconds: undefined },
        );
        assert.equal(retry?.waitSeconds, 30);

        // A refusal on the retry ends the row failed.
        fake.acquireErrors = [zmFailure("forbidden", "script not allowed")];
        yield* automations.tick();
        assert.deepInclude(yield* last(), { status: "failed" });
      }),
    ),
);

it.effect("a pending row with no timeout-minutes is lost after 60 minutes", () =>
  withRunTask(NO_TIMEOUT_FILE, ({ sql, fake, automations, fire }) =>
    Effect.gen(function* () {
      const last = () => targetRows(sql).pipe(Effect.map((rows) => rows[rows.length - 1]));
      fake.acquireErrors = [timedOut(), timedOut()];
      yield* fire;
      yield* TestClock.adjust("59 minutes");
      fake.acquireErrors = [timedOut()];
      yield* automations.tick();
      assert.equal((yield* last())?.status, "running");
      yield* TestClock.adjust("2 minutes");
      fake.acquireErrors = [timedOut()];
      yield* automations.tick();
      assert.equal((yield* last())?.status, "lost");
    }),
  ),
);

it.effect("releases a handle learned for a pending row that already ended", () =>
  withRunTask(RUN_FILE, ({ sql, fake, automations, fire }) =>
    Effect.gen(function* () {
      fake.acquireErrors = [timedOut(), timedOut()];
      yield* fire;
      fake.onAcquire =
        sql`UPDATE zm_automation_runs SET status = 'lost' WHERE status = 'running'`.pipe(
          Effect.orDie,
          Effect.asVoid,
        );
      yield* automations.tick();
      assert.deepEqual(fake.released, [{ handle: "run:e2e-box/r1", project: "pc" }]);
    }),
  ),
);

it.effect("a defect while settling a run task skips the firing instead of starting another", () =>
  withRunTask(RUN_FILE, ({ fake, scheduled, taskId, fire }) =>
    Effect.gen(function* () {
      yield* fire;
      fake.statusDies = true;
      yield* TestClock.adjust("1 second");
      const result = yield* Effect.exit(scheduled.runNow({ id: ScheduledTaskId.make(taskId) }));
      assert.isTrue(String(result).includes(ZmScheduledTaskHooks.STILL_RUNNING));
      assert.equal(fake.acquired.length, 1);
    }),
  ),
);

it.effect(
  "an agent task on zm:<machine> launches through that machine's zm instance, else fails",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertTask(sql, { next: null });
      yield* AutomationStoreEnsure();
      yield* AutomationStore.writeMeta(TASK, {
        ...AutomationStore.DEFAULT_META,
        action: "agent",
        target: "zm:dev-05",
      });
      yield* TestClock.setTime(Date.parse(NOW));
      const selections: unknown[] = [];
      const launch = ((input: { readonly modelSelection: unknown }) => {
        selections.push(input.modelSelection);
        return Effect.succeed({ threadId: ThreadId.make(`thread:${selections.length}`) });
      }) as unknown as ThreadLaunchService.ThreadLaunchService["Service"]["launch"];
      const zm = (machine: string, enabled = true) => ({
        driver: "zm",
        enabled,
        config: { enabled, machine },
      });
      const fire = (instances: Record<string, unknown>) =>
        Effect.scoped(
          Effect.gen(function* () {
            const context = yield* Layer.build(
              servicesLayer(launch, {}, noTargets, { providerInstances: instances } as never),
            );
            const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
              Effect.provideContext(context),
            );
            yield* TestClock.adjust("1 second");
            return yield* Effect.exit(scheduled.runNow({ id: TASK }));
          }),
        );

      yield* fire({
        "zm-mac": zm(""),
        "zm-dev05-off": zm("dev-05", false),
        "zm-dev05": zm("dev-05"),
      });
      assert.deepEqual(selections, [{ instanceId: "zm-dev05", model: "codex:gpt-5" }]);

      yield* fire({ "zm-mac": zm("") });
      assert.lengthOf(selections, 1, "no zm instance on dev-05: nothing launches");
      const [, failed] = yield* runRows(sql);
      assert.equal(failed?.status, "failed");
      assert.include(failed?.error ?? "", "target zm:dev-05 needs an enabled zm provider");
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

describe("catch-up (zm-eakh.16.37)", () => {
  const HOUR = 3_600_000;
  // 09:00 in the server's zone, the zone upstream reads times of day in.
  const nineOn = (daysFromSlot: number) =>
    DateTime.toEpochMillis(
      DateTime.setParts(
        DateTime.add(
          DateTime.makeZonedUnsafe(Date.parse(NOW), { timeZone: DateTime.zoneMakeLocal() }),
          { days: daysFromSlot },
        ),
        { hour: 9, minute: 0, second: 0, millisecond: 0 },
      ),
    );
  const SLOT = nineOn(0);
  /** A UTC instant's time of day in the server's zone. */
  const localTime = (text: string) => {
    const parts = DateTime.toParts(
      DateTime.makeZonedUnsafe(Date.parse(text), { timeZone: DateTime.zoneMakeLocal() }),
    );
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${pad(parts.hour)}:${pad(parts.minute)}`;
  };
  const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

  /** The server starts at `now` with `dueAt` stored; how many runs launch, and the next slot. */
  const restartLate = (input: {
    readonly dueAt: number;
    readonly now: number;
    readonly catchUp: string | null;
    readonly weekdays?: ReadonlyArray<number>;
    /** A run started earlier whose thread is still working. */
    readonly stillRunning?: boolean;
  }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertTask(sql, {
        next: iso(input.dueAt),
        schedule: JSON.stringify({
          type: "fixed_time",
          timeOfDay: "09:00",
          ...(input.weekdays === undefined ? {} : { weekdays: input.weekdays }),
        }),
      });
      yield* AutomationStoreEnsure();
      if (input.stillRunning === true) {
        yield* sql`INSERT INTO zm_automation_runs ${sql.insert({
          run_id: "run:earlier",
          task_id: TASK,
          trigger: "scheduled",
          status: "running",
          started_at: iso(input.dueAt - 24 * HOUR),
          thread_id: "thread:earlier",
          message_id: "message:earlier",
        })}`;
        yield* projectTurn(sql, {
          threadId: "thread:earlier",
          messageId: "message:earlier",
          status: "running",
        });
      }
      if (input.catchUp !== null) {
        yield* AutomationStore.writeMeta(TASK, {
          ...AutomationStore.DEFAULT_META,
          catchUp: input.catchUp,
        });
      }
      yield* TestClock.setTime(input.now);
      const launched = yield* Ref.make(0);
      const nextRunAt = yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(servicesLayer(launchThreads(launched)));
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
            Effect.provideContext(context),
          );
          const moved = yield* scheduled.subscribeList().pipe(
            Stream.filter(({ tasks }) => (tasks[0]?.nextRunAt ?? "") > iso(input.now)),
            Stream.runHead,
            Effect.forkScoped,
          );
          yield* TestClock.adjust("1 second");
          const list = yield* Fiber.join(moved);
          return list._tag === "Some" ? (list.value.tasks[0]?.nextRunAt ?? null) : null;
        }),
      );
      const skipped = (yield* runRows(sql)).filter((row) => row.status === "skipped").length;
      return { runs: yield* Ref.get(launched), nextRunAt, skipped };
    }).pipe(Effect.provide(SqlitePersistence.layerMemory));

  const TOMORROW = iso(nineOn(1));

  it.effect.each([
    ["3h late with catch-up: 12h runs once", SLOT, SLOT + 3 * HOUR, "12h", 1],
    ["3h late with no catch-up skips", SLOT, SLOT + 3 * HOUR, null, 0],
    ["13h late with catch-up: 12h skips", SLOT, SLOT + 13 * HOUR, "12h", 0],
    ["5 min late with no catch-up runs, as upstream", SLOT, SLOT + 5 * 60_000, null, 1],
    // Down since two days before the slot: three missed slots, the newest 3h ago, run once.
    [
      "three missed slots, the newest inside the window, run once",
      nineOn(-2),
      SLOT + 3 * HOUR,
      "12h",
      1,
    ],
  ] as const)("%s", ([, dueAt, now, catchUp, runs]) =>
    Effect.gen(function* () {
      const result = yield* restartLate({ dueAt, now, catchUp });
      assert.equal(result.runs, runs);
      // Run or skipped, the task moves to the next slot after now, never back to a missed one.
      assert.equal(result.nextRunAt, TOMORROW);
    }),
  );

  it.effect("a catch-up meets skip-while-running: skipped, moved to the next slot", () =>
    Effect.gen(function* () {
      const result = yield* restartLate({
        dueAt: SLOT,
        now: SLOT + 3 * HOUR,
        catchUp: "12h",
        stillRunning: true,
      });
      assert.equal(result.runs, 0);
      assert.equal(result.skipped, 1);
      assert.equal(result.nextRunAt, TOMORROW);
    }),
  );

  // A weekly slot: missed on its day, the server back two days later.
  const weekday = DateTime.toParts(
    DateTime.makeZonedUnsafe(nineOn(-3), { timeZone: DateTime.zoneMakeLocal() }),
  ).weekDay;
  it.effect.each([
    ["inside catch-up: 3d runs once", "3d", 1],
    ["past catch-up: 12h skips", "12h", 0],
  ] as const)("a weekly slot two days late %s", ([, catchUp, runs]) =>
    Effect.gen(function* () {
      const result = yield* restartLate({
        dueAt: nineOn(-3),
        now: nineOn(-1) + 3 * HOUR,
        catchUp,
        weekdays: [weekday],
      });
      assert.equal(result.runs, runs);
      assert.equal(result.nextRunAt, iso(nineOn(4)));
    }),
  );

  it.effect("the hook falls back to upstream's rule when it can't read the file's meta", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* TestClock.setTime(SLOT + 3 * HOUR);
      const missed = yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(servicesLayer(launchThreads(yield* Ref.make(0))));
          const hooks = yield* ZmScheduledTaskHooks.ZmScheduledTaskHooks.pipe(
            Effect.provideContext(context),
          );
          yield* sql`DROP TABLE zm_automation_meta`;
          const task = {
            id: TASK,
            schedule: { type: "fixed_time", timeOfDay: "09:00" },
            nextRunAt: iso(SLOT),
          } as unknown as Parameters<typeof hooks.isMissedRun>[0];
          const at = (ms: number) =>
            DateTime.makeZonedUnsafe(ms, { timeZone: DateTime.zoneMakeLocal() });
          return yield* hooks.isMissedRun(task, at(SLOT), at(SLOT + 3 * HOUR));
        }),
      );
      // null, not false: false would run every late time-of-day task.
      assert.isNull(missed);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  // An offset change Z3 has not re-saved yet: catch-up steps aside until the re-save, which
  // places the run (zm-eakh.16.38). 05:00 New York is 10:00Z on 2026-11-05; the stored schedule
  // still says 09:00Z (EDT).
  const zonedAfterFallBack = (input: {
    readonly startAt: string;
    readonly first: "tick" | "scheduler";
    readonly catchUp: string | null;
    readonly lastRunAt?: string;
    readonly next?: string;
  }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const stale = { type: "fixed_time", timeOfDay: localTime("2026-11-05T09:00:00Z") } as const;
      yield* insertTask(sql, {
        next: input.next ?? "2026-11-05T09:00:00.000Z",
        schedule: JSON.stringify(stale),
      });
      yield* sql`UPDATE scheduled_tasks SET last_run_at = ${input.lastRunAt ?? "2026-11-04T09:00:00.000Z"} WHERE task_id = ${TASK}`;
      yield* AutomationStoreEnsure();
      yield* AutomationStore.writeMeta(TASK, {
        ...AutomationStore.DEFAULT_META,
        catchUp: input.catchUp,
        scheduleText: "daily at 05:00 America/New_York",
        scheduleSpec: "daily at 05:00 America/New_York",
        scheduleTimezone: "America/New_York",
        compiledSchedule: stale,
      });
      yield* TestClock.setTime(Date.parse(input.startAt));
      const launched = yield* Ref.make(0);
      const task = yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(servicesLayer(launchThreads(launched)));
          const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
            Effect.provideContext(context),
          );
          // The re-save interleaved with scheduler passes, well past the true slot.
          if (input.first === "scheduler") yield* TestClock.adjust("1 second");
          for (let pass = 0; pass < 24; pass += 1) {
            yield* automations.tick();
            yield* TestClock.adjust("3 minutes");
          }
          return (yield* scheduled.list()).tasks[0];
        }),
      );
      return { runs: yield* Ref.get(launched), task };
    }).pipe(Effect.provide(SqlitePersistence.layerMemory));

  it.effect.each([
    // The true slot passed during the outage: caught up inside the window, skipped without one.
    ["3h after the true slot", "2026-11-05T13:00:00.000Z", { "12h": 1, none: 0 }],
    ["between the stale slot and the true one", "2026-11-05T09:30:00.000Z", { "12h": 1, none: 1 }],
  ] as const)("a zoned job back after a fall-back, %s", ([, startAt, runs]) =>
    Effect.gen(function* () {
      for (const first of ["tick", "scheduler"] as const) {
        for (const catchUp of ["12h", null]) {
          const result = yield* zonedAfterFallBack({ startAt, first, catchUp });
          assert.equal(
            result.runs,
            catchUp === null ? runs.none : runs["12h"],
            `${first} first, catch-up ${catchUp}`,
          );
          assert.deepEqual(result.task?.schedule, {
            type: "fixed_time",
            timeOfDay: localTime("2026-11-05T10:00:00Z"),
          });
          assert.equal(result.task?.nextRunAt, "2026-11-06T10:00:00.000Z");
        }
      }
    }),
  );

  it.effect("a zoned job the old offset ran today is not run again by the re-save", () =>
    Effect.gen(function* () {
      // The stale 09:00Z already ran today's run, an hour early; the re-save comes before 10:00Z.
      const result = yield* zonedAfterFallBack({
        startAt: "2026-11-05T09:30:00.000Z",
        first: "tick",
        catchUp: null,
        lastRunAt: "2026-11-05T09:00:00.000Z",
        next: "2026-11-06T09:00:00.000Z",
      });
      assert.equal(result.runs, 0);
      assert.equal(result.task?.nextRunAt, "2026-11-06T10:00:00.000Z");
    }),
  );

  it.effect("the re-save keeps a save that landed after it read the task (zm-7amz.5.13)", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const stale = { type: "fixed_time", timeOfDay: localTime("2026-11-05T09:00:00Z") } as const;
      const moved = { type: "fixed_time", timeOfDay: localTime("2026-11-05T10:00:00Z") } as const;
      yield* insertTask(sql, { next: "2026-11-05T09:00:00.000Z", schedule: JSON.stringify(stale) });
      yield* AutomationStoreEnsure();
      const read = {
        ...AutomationStore.DEFAULT_META,
        share: "on",
        scheduleText: "daily at 05:00 America/New_York",
        scheduleSpec: "daily at 05:00 America/New_York",
        scheduleTimezone: "America/New_York",
        compiledSchedule: stale,
      } as const;
      yield* AutomationStore.writeMeta(TASK, read);
      yield* TestClock.setTime(Date.parse(NOW));
      const after = yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(servicesLayer(launchThreads(yield* Ref.make(0))));
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
            Effect.provideContext(context),
          );
          const local = yield* LocalTaskState.makeLocal.pipe(Effect.provideContext(context));
          const task = (yield* scheduled.list()).tasks[0]!;
          // A person's save between recompileZoned's read and its write.
          yield* scheduled.upsert({
            ...DefinitionWrites.upsertOf(task),
            prompt: "Triage, then report",
            id: task.id,
            requireExisting: true,
          });
          yield* AutomationStore.writeMeta(TASK, { ...read, share: "off" });
          yield* local.resaveSchedule(task, read, moved);
          return (yield* scheduled.list()).tasks[0];
        }),
      );
      const { meta } = yield* AutomationStore.readMeta(TASK);
      assert.equal(meta.share, "off");
      assert.deepEqual(meta.compiledSchedule, moved);
      assert.equal(after?.prompt, "Triage, then report");
      assert.deepEqual(after?.schedule, moved);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});

describe("run outcomes (zm-n7bt)", () => {
  const run = (
    over: Partial<AutomationStore.StoredRun> & Pick<AutomationStore.StoredRun, "status">,
  ): AutomationStore.StoredRun => ({
    id: "r",
    taskId: TASK,
    trigger: "scheduled",
    startedAt: NOW,
    endedAt: NOW,
    threadId: null,
    messageId: null,
    targetHandle: null,
    targetProject: null,
    targetRequestId: null,
    targetAcquire: null,
    targetAsk: null,
    result: null,
    error: null,
    url: null,
    createdBy: null,
    fellBackFrom: [],
    outcome: null,
    ...over,
  });
  const noop = run({ status: "succeeded", outcome: "noop" });
  const webhookNoop = run({ status: "succeeded", outcome: "noop", trigger: "webhook" });

  it.each([
    ["counts noops whatever fired them", [noop, webhookNoop, noop], 3],
    ["an acted run ends it", [noop, run({ status: "succeeded", outcome: "acted" }), noop], 1],
    ["a failed run ends it", [noop, run({ status: "failed" }), noop], 1],
    [
      "held, unjudged, skipped, running and manual runs are stepped over",
      [
        noop,
        run({ status: "succeeded", outcome: "held" }),
        run({ status: "succeeded" }),
        run({ status: "skipped" }),
        run({ status: "running" }),
        run({ status: "succeeded", outcome: "acted", trigger: "manual" }),
        noop,
      ],
      2,
    ],
  ] as const)("noopStreak: %s", (_name, runs, expected) => {
    assert.equal(AutomationStore.noopStreak(runs), expected);
  });

  /** A finished run with a reply to read, `minutesAgo` before NOW. */
  const finished = (
    minutesAgo: number,
    over: Partial<AutomationStore.NewRun> = {},
  ): AutomationStore.NewRun => {
    const at = DateTime.formatIso(
      DateTime.subtract(DateTime.makeUnsafe(NOW), { minutes: minutesAgo }),
    );
    return {
      taskId: TASK,
      createdBy: "user",
      trigger: "scheduled",
      status: "succeeded",
      startedAt: at,
      endedAt: at,
      threadId: "thread:1",
      messageId: `message:${minutesAgo}`,
      ...over,
    };
  };

  /** Inserts a finished run and, unless `reply` is null, the assistant reply its thread ended on. */
  const insertFinished = Effect.fn("insertFinished")(function* (
    minutesAgo: number,
    over: Partial<AutomationStore.NewRun> = {},
    reply: string | null = "Looked; nothing new.",
  ) {
    const row = finished(minutesAgo, over);
    yield* AutomationStore.insertRun(row);
    if (reply === null || row.messageId == null || row.threadId == null) return;
    const sql = yield* SqlClient.SqlClient;
    yield* projectTurn(sql, {
      threadId: row.threadId,
      messageId: row.messageId,
      status: "completed",
      ordinal: minutesAgo + 1,
    });
    yield* sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({
      message_id: `answer-of:${row.messageId}`,
      thread_id: row.threadId,
      run_id: `run-of:${row.messageId}`,
      node_id: null,
      role: "assistant",
      streaming: 0,
      created_at: row.endedAt ?? NOW,
      updated_at: row.endedAt ?? NOW,
      payload_json: JSON.stringify({ text: reply }),
    })}`;
  });

  const outcomes = (sql: SqlClient.SqlClient) =>
    sql<{ readonly message_id: string | null; readonly outcome: string | null }>`
      SELECT message_id, outcome FROM zm_automation_runs ORDER BY started_at
    `;

  const harness = Effect.fn("harness")(function* (
    meta: Partial<AutomationStore.AutomationMeta>,
    options: { readonly commentFails?: boolean } = {},
  ) {
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, { next: "2026-11-06T12:00:00.000Z" });
    yield* AutomationStoreEnsure();
    yield* AutomationStore.writeMeta(TASK, {
      ...AutomationStore.DEFAULT_META,
      owner: "zm-ab1.2",
      ...meta,
    });
    yield* TestClock.setTime(Date.parse(NOW));
    const comments: string[] = [];
    const asks: NoteAsk[] = [];
    const targets: ZmRunTargetsShape = {
      ...noTargets,
      askNote: (input) => {
        asks.push(input);
        return Effect.succeed({ id: `ask-${asks.length}` });
      },
      workComment: (input) => {
        if (options.commentFails === true)
          return Effect.fail(new ZmError({ reason: "command_failed", message: "refused" }));
        comments.push(input.body);
        return Effect.succeed({});
      },
    };
    const context = yield* Layer.build(
      servicesLayer(launchThreads(yield* Ref.make(0)), {}, targets),
    );
    const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
      Effect.provideContext(context),
    );
    const answers: Array<"acted" | "noop" | "held"> = [];
    const judged: string[] = [];
    const judge: OutcomeJudge.ZmOutcomeJudgeShape = {
      judge: (input) => {
        judged.push(input.title);
        return Effect.succeed({ outcome: answers.shift() ?? "noop", line: "Looked; nothing new." });
      },
    };
    const automations = yield* Automations.makeWith.pipe(
      Effect.provideContext(context),
      Effect.provideService(OutcomeJudge.ZmOutcomeJudge, judge),
    );
    const noneJudged = yield* Automations.makeWith.pipe(Effect.provideContext(context));
    return {
      sql,
      scheduled,
      automations,
      noneJudged,
      comments,
      asks,
      answers,
      judged,
      context,
      judge,
    };
  });

  it.effect(
    "judges at most five agent runs a pass, once each, and only recent scheduled or webhook ones",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness({});
          for (const minutes of [70, 60, 50, 40, 30, 20]) yield* insertFinished(minutes);
          yield* insertFinished(25, { trigger: "webhook" });
          yield* insertFinished(15, { trigger: "manual" });
          yield* insertFinished(14, { messageId: null });
          yield* insertFinished(75, { status: "failed" });
          yield* insertFinished(25 * 60);
          // A task whose runs start no agent: never judged, whatever its rows hold.
          yield* AutomationStore.writeMeta("task-run", {
            ...AutomationStore.DEFAULT_META,
            action: "run",
          });
          yield* insertFinished(12, { taskId: "task-run" });

          yield* h.noneJudged.judgeOutcomes();
          assert.isTrue((yield* outcomes(h.sql)).every((row) => row.outcome === null));

          h.answers.push("held", "acted");
          yield* h.automations.judgeOutcomes();
          assert.lengthOf(h.judged, 5);
          yield* h.automations.judgeOutcomes();
          assert.lengthOf(h.judged, 7);
          yield* h.automations.judgeOutcomes();
          assert.lengthOf(h.judged, 7);
          assert.deepEqual(
            (yield* outcomes(h.sql)).map((row) => [row.message_id, row.outcome]),
            [
              ["message:1500", null],
              ["message:75", null],
              ["message:70", "held"],
              ["message:60", "acted"],
              ["message:50", "noop"],
              ["message:40", "noop"],
              ["message:30", "noop"],
              ["message:25", "noop"],
              ["message:20", "noop"],
              ["message:15", null],
              [null, null],
              ["message:12", null],
            ],
          );
          const summary = (yield* h.automations.list()).automations[0];
          assert.equal(summary?.noopStreak, 5);
          assert.equal(summary?.runs[0]?.outcome, undefined);
          assert.equal(summary?.runs.find((one) => one.trigger === "webhook")?.outcome, "noop");
        }),
      ).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("the tenth noop in a row asks once; an acted run re-arms it; nothing pauses", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness({});
        const judgeRuns = Effect.fn("judgeRuns")(function* (from: number, count: number) {
          for (let index = 0; index < count; index++) {
            yield* insertFinished(from - index);
          }
          yield* h.automations.judgeOutcomes();
          yield* h.automations.judgeOutcomes();
        });
        yield* judgeRuns(300, 9);
        assert.deepEqual([h.comments.length, h.asks.length], [0, 0]);
        yield* judgeRuns(290, 1);
        assert.deepEqual([h.comments.length, h.asks.length], [1, 1]);
        assert.include(h.comments[0], "ran 10 times in a row and found nothing");
        assert.include(h.comments[0], "noop: expected");
        assert.deepInclude(h.asks[0], {
          work: "zm-ab1.2",
          topic: "automation-noop-20261105",
          recommend: "a",
        });
        yield* judgeRuns(280, 1);
        assert.deepEqual([h.comments.length, h.asks.length], [1, 1]);

        h.answers.push("acted");
        yield* judgeRuns(270, 1);
        assert.isNull((yield* AutomationStore.readMeta(TASK)).noopNotifiedAt);
        yield* judgeRuns(260, 10);
        assert.deepEqual([h.comments.length, h.asks.length], [2, 2]);
        assert.isTrue((yield* h.scheduled.list()).tasks[0]?.enabled);
        assert.deepInclude((yield* h.automations.list()).automations[0], {
          health: "healthy",
          noopStreak: 10,
          autoPausedAt: null,
        });
      }),
    ).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("a job marked noop: expected is judged but never asked about", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness({ extra: { noop: "expected" } });
        for (let index = 0; index < 12; index++) {
          yield* insertFinished(300 - index);
        }
        for (let pass = 0; pass < 3; pass++) yield* h.automations.judgeOutcomes();
        assert.lengthOf(h.judged, 12);
        assert.deepEqual([h.comments.length, h.asks.length], [0, 0]);
      }),
    ).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
  it.effect("a run with no reply, or of a deleted task, is held without a judge call", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness({});
        yield* insertFinished(30, {}, null);
        yield* insertFinished(20, { taskId: "task-gone" });
        yield* h.automations.judgeOutcomes();
        yield* h.automations.judgeOutcomes();
        assert.lengthOf(h.judged, 0);
        assert.deepEqual(
          (yield* outcomes(h.sql)).map((row) => row.outcome),
          ["held", "held"],
        );
      }),
    ).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("a refused owner-bead comment still files the ask", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness({}, { commentFails: true });
        for (let index = 0; index < 10; index++) yield* insertFinished(300 - index);
        for (let pass = 0; pass < 2; pass++) yield* h.automations.judgeOutcomes();
        assert.deepEqual([h.comments.length, h.asks.length], [0, 1]);
      }),
    ).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("skipped and manual runs do not crowd a streak out of its window", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness({});
        for (let index = 0; index < 10; index++) {
          yield* insertFinished(300 - index * 10);
          for (let skip = 1; skip <= 3; skip++)
            yield* AutomationStore.insertRun(
              finished(300 - index * 10 - skip, { status: "skipped", messageId: null }),
            );
        }
        for (let pass = 0; pass < 3; pass++) yield* h.automations.judgeOutcomes();
        assert.lengthOf(h.asks, 1);
      }),
    ).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
  it.effect(
    "shares settled runs once each: a judged reason on a shared failure, nothing for share: off",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness({});
          yield* AutomationStore.writeMeta("task-off", {
            ...AutomationStore.DEFAULT_META,
            share: "off",
          });
          const errors: string[] = [];
          const reasons: ReasonJudge.ZmReasonJudgeShape = {
            judge: (input) => {
              errors.push(input.error);
              return Effect.succeed("A script exited with an error.");
            },
            describe: () => Effect.die("no report runs here"),
          };
          const sharing = yield* Automations.makeWith.pipe(
            Effect.provideContext(h.context),
            Effect.provideService(OutcomeJudge.ZmOutcomeJudge, h.judge),
            Effect.provideService(ReasonJudge.ZmReasonJudge, reasons),
          );
          // Never judged (past the wait): an agent's own words never leave.
          yield* insertFinished(30, { result: "Opened PR #12 with /home/user/notes." });
          yield* insertFinished(25, { status: "failed", error: "exit 2 (log: /home/user/x.log)" });
          yield* insertFinished(20, { taskId: "task-off", status: "failed", error: "exit 1" });
          // Succeeded a moment ago and not judged yet: waits for its outcome.
          yield* insertFinished(5, {}, "Rotated sk-live-1 in /home/user/.env");
          yield* AutomationStore.insertRun(finished(1, { status: "running", endedAt: null }));

          yield* sharing.shareRuns();
          yield* sharing.shareRuns();
          assert.deepEqual(errors, ["exit 2 (log: /home/user/x.log)"]);
          const rows = (yield* AutomationStore.pendingRuns()).map((row) => JSON.parse(row.rowJson));
          assert.deepEqual(rows, [
            {
              id: "run:task-a:2026-11-05T11:30:00.000Z",
              trigger: "scheduled",
              status: "succeeded",
              started_at: "2026-11-05T11:30:00.000Z",
              ended_at: "2026-11-05T11:30:00.000Z",
            },
            {
              id: "run:task-a:2026-11-05T11:35:00.000Z",
              trigger: "scheduled",
              status: "failed",
              started_at: "2026-11-05T11:35:00.000Z",
              ended_at: "2026-11-05T11:35:00.000Z",
              reason: "A script exited with an error.",
            },
          ]);
          const marks = yield* h.sql<{ readonly task_id: string; readonly shared: string | null }>`
            SELECT task_id, shared FROM zm_automation_runs ORDER BY started_at
          `;
          assert.deepEqual(
            marks.map((row) => row.shared),
            ["queued", "queued", "off", null, null],
          );

          // Once judged it goes; with judging off it would not have waited.
          yield* h.automations.judgeOutcomes();
          yield* sharing.shareRuns();
          assert.lengthOf(yield* AutomationStore.pendingRuns(), 3);
          // The judge's sentence, never the agent's own last words.
          assert.deepInclude(
            JSON.parse((yield* AutomationStore.pendingRuns())[2]?.rowJson ?? "{}"),
            {
              outcome: "noop",
              result: "Looked; nothing new.",
            },
          );
        }),
      ).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
  it.effect(
    "a report's raw journal line never reaches a shared row: a judged sentence or nothing",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness({});
          const journal =
            "dev-05: failed (exited 1): TypeError at /home/user/acme/sync.js:4:9 token=ghp_9f8e7d6c";
          const seen: string[] = [];
          const sentence = (answer: string | null) => (text: string) => {
            seen.push(text);
            return Effect.succeed(answer);
          };
          const share = (judge: ReasonJudge.ZmReasonJudgeShape) =>
            Automations.makeWith.pipe(
              Effect.provideContext(h.context),
              Effect.provideService(OutcomeJudge.ZmOutcomeJudge, h.judge),
              Effect.provideService(ReasonJudge.ZmReasonJudge, judge),
              Effect.flatMap((sharing) => sharing.shareRuns()),
            );
          const report = { trigger: "report", threadId: null, messageId: null } as const;
          yield* AutomationStore.insertRun(
            finished(30, { ...report, status: "failed", result: journal, error: journal }),
          );
          yield* AutomationStore.insertRun(finished(25, { ...report, result: journal }));
          yield* share({
            judge: (input) => sentence("A script exited with an error.")(input.error),
            describe: (input) => sentence("Synced the receipts.")(input.summary),
          });
          // The judge is down: the next report goes with no result.
          yield* AutomationStore.insertRun(
            finished(20, { ...report, status: "skipped", result: journal }),
          );
          yield* share({
            judge: (input) => sentence(null)(input.error),
            describe: (input) => sentence(null)(input.summary),
          });
          assert.deepEqual(seen, [journal, journal, journal]);
          const rows = (yield* AutomationStore.pendingRuns()).map((row) => row.rowJson);
          assert.lengthOf(rows, 3);
          for (const row of rows) {
            assert.notInclude(row, "/home/user");
            assert.notInclude(row, "ghp_");
            assert.notInclude(row, "dev-05");
          }
          assert.deepEqual(
            rows.map((row) => {
              const parsed = JSON.parse(row);
              return [parsed.status, parsed.reason ?? parsed.result ?? null];
            }),
            [
              ["failed", "A script exited with an error."],
              ["succeeded", "Synced the receipts."],
              ["skipped", null],
            ],
          );
        }),
      ).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});

describe("publish plan and team choice (zm-eakh.12.47.8.34.6)", () => {
  const FILE = (name: string, extra = "") =>
    `---\nname: ${name}\non: every 2h\naction: report\nproject: project:test\nruntime-mode: full-access\n${extra}---\n`;
  const insertProject = (sql: SqlClient.SqlClient) =>
    sql`INSERT INTO projection_projects ${sql.insert({
      project_id: "project:test",
      title: "Test",
      workspace_root: "/repo/test",
      scripts_json: "[]",
      created_at: NOW,
      updated_at: NOW,
      deleted_at: null,
    })}`;
  const asAgent = (visibility?: "this_machine") => ({
    origin: { createdBy: "agent", creationSource: "mcp" } as const,
    visibility,
    check: <A>(fields: A) => Effect.succeed(fields),
  });

  /** A zm that names project `zm` for /repo/test, lists two readers, and keeps a projects file in a Ref. */
  const fixture = (listed: ReadonlyArray<string>, envProjects?: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const file = yield* Ref.make<ReadonlyArray<string> | "unreadable" | undefined>(undefined);
      const writes = yield* Ref.make(0);
      const running = yield* Ref.make(listed);
      const context = yield* Layer.build(
        Layer.mergeAll(
          servicesLayer(launchThreads(yield* Ref.make(0))),
          Layer.succeed(ZmAutomationRecordStore, {
            active: null,
            claim: {
              projects: Ref.get(running),
              setProjects: (projects: ReadonlyArray<string>) =>
                Ref.set(running, projects).pipe(Effect.as(true)),
            } as never,
          }),
          Layer.succeed(ZmPublishLookups, {
            zmProjectOf: (root) => Effect.succeed(root === "/repo/test" ? "zm" : undefined),
            readers: (project) => Effect.succeed(project === "zm" ? ["Ada", "Grace"] : null),
            projectsFile: {
              read: Ref.get(file),
              update: (next, then) =>
                Ref.get(file).pipe(
                  Effect.flatMap(next),
                  Effect.tap((projects) =>
                    Ref.set(file, projects).pipe(Effect.andThen(Ref.update(writes, (n) => n + 1))),
                  ),
                  Effect.flatMap(then),
                ),
            },
            envProjects,
            storeFile: Effect.succeed("zm" as const),
            envStore: false,
          }),
        ),
      );
      const automations = yield* Automations.makeWith.pipe(Effect.provideContext(context));
      const scheduled = yield* ScheduledTaskService.ScheduledTaskService.pipe(
        Effect.provideContext(context),
      );
      return { automations, scheduled, file, writes };
    });

  it.effect("names readers per project and writes nothing", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* TestClock.setTime(Date.parse(NOW));
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { automations, scheduled, writes } = yield* fixture(["zm"]);
          yield* insertProject(sql);
          const plain = yield* automations.putFile({ text: FILE("plain") });
          const shared = yield* automations.putFile({ text: FILE("shared", "team: zm\n") });
          const quiet = yield* automations.putFile({
            text: FILE("quiet", "team: zm\nshare: off\n"),
          });
          const away = yield* automations.putFile({ text: FILE("away", "team: ghost\n") });
          const off = yield* automations.putFile({ text: FILE("off") });
          yield* sql`UPDATE scheduled_tasks SET enabled = 0 WHERE task_id = ${off.taskId}`;
          yield* RecordLinks.writeLink(RecordLinks.newLink(quiet.taskId, "rec-1", "zm"));
          const snapshot = Effect.gen(function* () {
            return [
              JSON.stringify((yield* scheduled.list()).tasks),
              JSON.stringify([...(yield* AutomationStore.readAllMeta())]),
              JSON.stringify(yield* RecordLinks.readLinks()),
            ];
          });
          const before = yield* snapshot;

          const plan = yield* automations.plan(undefined);
          const byId = (id: string) => plan.items.find((item) => item.taskId === id);
          assert.deepInclude(byId(plain.taskId), { state: { kind: "local" }, suggested: "zm" });
          assert.deepEqual(byId(shared.taskId)?.state, { kind: "publishing", project: "zm" });
          assert.deepEqual(byId(quiet.taskId)?.state, { kind: "published", project: "zm" });
          assert.equal(byId(quiet.taskId)?.share, "off");
          assert.equal(plan.storeFile, "zm");
          assert.equal(byId(shared.taskId)?.share, "on");
          assert.include(byId(shared.taskId)?.exposed.join(" "), "full prompt");
          assert.equal(byId(away.taskId)?.state.kind, "kept");
          assert.include(byId(away.taskId)?.why, "ghost");
          assert.deepInclude(byId(off.taskId), { status: "disabled", suggested: null });
          assert.sameDeepMembers(plan.readers, [
            { project: "zm", names: ["Ada", "Grace"] },
            { project: "ghost", names: null },
          ]);
          assert.deepEqual(plan.runningProjects, ["zm"]);

          assert.deepEqual(yield* snapshot, before);
          assert.equal(yield* Ref.get(writes), 0);
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "a team set shows in the plan, and null takes the job back; a non-slug is refused",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* TestClock.setTime(Date.parse(NOW));
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { automations } = yield* fixture(["zm", "sengi"]);
            yield* insertProject(sql);
            const { taskId } = yield* automations.putFile({ text: FILE("plain") });
            const stateOf = () =>
              automations.plan([taskId]).pipe(Effect.map((plan) => plan.items[0]?.state));

            assert.deepEqual(yield* stateOf(), { kind: "local" });
            const set = yield* automations.setTeam([taskId, "missing"], "zm");
            assert.deepEqual(
              set.results.map((result) => [result.taskId, result.ok]),
              [
                [taskId, true],
                ["missing", false],
              ],
            );
            assert.deepEqual(yield* stateOf(), { kind: "publishing", project: "zm" });
            assert.include((yield* automations.getFile(taskId)).text, "team: zm");

            yield* automations.setTeam([taskId], null);
            assert.deepEqual(yield* stateOf(), { kind: "local" });
            yield* automations.setTeam([taskId], "zm");
            yield* RecordLinks.writeLink(RecordLinks.newLink(taskId, "rec-1", "zm"));
            assert.deepEqual(yield* stateOf(), { kind: "published", project: "zm" });
            yield* automations.setTeam([taskId], null);
            assert.deepEqual(yield* stateOf(), { kind: "unpublishing", project: "zm" });
            yield* automations.setTeam([taskId], "sengi");
            assert.deepEqual(yield* stateOf(), { kind: "moving", from: "zm", to: "sengi" });
            yield* automations.setTeam([taskId], "ghost");
            assert.deepEqual(yield* stateOf(), { kind: "unpublishing", project: "zm" });
            const refused = yield* Effect.flip(automations.setTeam([taskId], "Not A Slug"));
            assert.include(refused.message, "slug");

            // Visible to is one call: the team and, when given, `share`; a call without it keeps it.
            const visible = () =>
              automations
                .list()
                .pipe(
                  Effect.map(({ automations: list }) => list.find((job) => job.taskId === taskId)),
                );
            yield* automations.setTeam([taskId], "zm", "off");
            assert.deepInclude(yield* visible(), { team: "zm", share: "off" });
            yield* automations.setTeam([taskId], null);
            assert.deepInclude(yield* visible(), { team: null, share: "off" });
            yield* automations.setTeam([taskId], "zm", "on");
            assert.deepInclude(yield* visible(), { team: "zm", share: "on" });
          }),
        );
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "a new job saved by an agent needs a team or this machine once projects are listed",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* TestClock.setTime(Date.parse(NOW));
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { automations } = yield* fixture(["zm"]);
            yield* insertProject(sql);
            const refused = yield* Effect.flip(automations.putFile({ text: FILE("a") }, asAgent()));
            assert.include(refused.message, "team: <zm project>");
            assert.include(refused.message, "this_machine");
            yield* automations.putFile({ text: FILE("b", "team: zm\n") }, asAgent());
            yield* automations.putFile({ text: FILE("c") }, asAgent("this_machine"));
            const both = yield* Effect.flip(
              automations.putFile({ text: FILE("d", "team: zm\n") }, asAgent("this_machine")),
            );
            assert.include(both.message, "choose one");
            assert.lengthOf((yield* automations.plan(undefined)).items, 2);
          }),
        );
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { automations } = yield* fixture([]);
            yield* automations.putFile({ text: FILE("e") }, asAgent());
          }),
        );
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "the projects file round-trips adds and removes, applies live, and the env list wins",
    () =>
      Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { automations, file } = yield* fixture(["zm"]);
            const first = yield* automations.setProjects({ add: ["sengi"] });
            assert.deepEqual(first, {
              projects: ["zm", "sengi"],
              runningProjects: ["zm", "sengi"],
              restartNeeded: false,
            });
            assert.deepEqual((yield* automations.plan(undefined)).runningProjects, ["zm", "sengi"]);
            const second = yield* automations.setProjects({ add: ["harbor"], remove: ["zm"] });
            assert.deepEqual(second.projects, ["sengi", "harbor"]);
            assert.deepEqual(yield* Ref.get(file), ["sengi", "harbor"]);
            assert.deepEqual((yield* automations.plan(undefined)).fileProjects, [
              "sengi",
              "harbor",
            ]);
            const emptied = yield* automations.setProjects({ remove: ["sengi", "harbor"] });
            assert.deepEqual(emptied.projects, []);
            assert.include(emptied.warning, "every published job comes off zm");
            assert.isUndefined(first.warning);
            const bad = yield* Effect.flip(automations.setProjects({ add: ["Not Slug"] }));
            assert.include(bad.message, "slug");
          }),
        );
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { automations, writes } = yield* fixture(["zm"], ["zm"]);
            const refused = yield* Effect.flip(automations.setProjects({ add: ["sengi"] }));
            assert.include(refused.message, "Z3_AUTOMATION_PROJECTS");
            assert.equal(yield* Ref.get(writes), 0);
            assert.isTrue((yield* automations.plan(undefined)).envWins);
          }),
        );
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});
