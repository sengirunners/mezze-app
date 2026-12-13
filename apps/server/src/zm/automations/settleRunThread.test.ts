import { assert, it } from "@effect/vitest";
import type { ThreadPullRequestLink } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as AutomationStore from "./AutomationStore.ts";
import { settleRunThread, stopExpiredRunTurns } from "./settleRunThread.ts";

const NOW = "2026-11-06T09:00:00.000Z";
const EARLIER = DateTime.makeUnsafe("2026-11-06T08:00:00.000Z");
const TASK = "task-fleet";

const candidate = (
  threadId: string,
  overrides: Partial<ProjectionStore.ProjectionSettlementCandidate>,
) =>
  ({
    id: threadId,
    projectId: "project:test",
    branch: null,
    worktreePath: null,
    pullRequests: [],
    linkedPullRequest: null,
    branchPullRequest: null,
    createdAt: EARLIER,
    updatedAt: EARLIER,
    archivedAt: null,
    settledOverride: null,
    pinnedAt: null,
    autoSettleDisabledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    latestRunId: "run:1",
    latestRunRequestedAt: EARLIER,
    latestRunStartedAt: EARLIER,
    latestRunCompletedAt: EARLIER,
    latestUserMessageAt: EARLIER,
    status: "completed",
    activityRunStartedAt: null,
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    pendingGuestMessageCount: 0,
    lastSnoozeWakeAt: null,
    latestUserAuthoredMessageAt: null,
    ...overrides,
  }) as unknown as ProjectionStore.ProjectionSettlementCandidate;

const prLink = (state: "open" | "merged") =>
  ({
    source: "agent",
    linkedAt: "2026-11-06T08:30:00.000Z",
    snapshot: { state, mergedAt: state === "merged" ? "2026-11-06T08:40:00.000Z" : null },
  }) as unknown as ThreadPullRequestLink;

type Case = {
  readonly name: string;
  /** User messages in the thread, oldest first: the task's id, or null for a person's. The run's is the task's last. */
  readonly messages: ReadonlyArray<string | null>;
  readonly thread?: Partial<ProjectionStore.ProjectionSettlementCandidate>;
  /** When the turn a person's message started completed, if it ran. */
  readonly personTurnCompletedAt?: string;
  readonly settles: boolean;
};

const CASES: ReadonlyArray<Case> = [
  { name: "a run's own finished thread", messages: [TASK, TASK], settles: true },
  {
    name: "a thread whose pull request merged",
    messages: [TASK],
    thread: { pullRequests: [prLink("merged")] },
    settles: true,
  },
  { name: "a thread a person wrote in", messages: [TASK, null], settles: false },
  {
    name: "a recurring thread the task ran again after a person replied",
    messages: [TASK, null, TASK],
    personTurnCompletedAt: "2026-11-06T07:01:30.000Z",
    settles: true,
  },
  {
    name: "a recurring thread whose person's turn outlasted the next run's queueing",
    messages: [TASK, null, TASK],
    personTurnCompletedAt: "2026-11-06T07:05:00.000Z",
    settles: false,
  },
  { name: "a person's thread the task posts into", messages: [null, TASK], settles: false },
  { name: "another task's thread", messages: ["task-other", TASK], settles: false },
  { name: "a failed turn", messages: [TASK], thread: { status: "failed" }, settles: false },
  {
    name: "a pending question",
    messages: [TASK],
    thread: { pendingRuntimeRequest: { kind: "user_input" } as never },
    settles: false,
  },
  {
    name: "an open pull request",
    messages: [TASK],
    thread: { pullRequests: [prLink("open")] },
    settles: false,
  },
  {
    name: "a branch pull request of unknown state",
    messages: [TASK],
    thread: { branchPullRequest: { number: 7 } as never },
    settles: false,
  },
];

it.effect("settles only a succeeded run's own thread that needs nothing from the user", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* TestClock.setTime(Date.parse(NOW));
    /** `<type> <thread id> <command id>` per dispatch. */
    const dispatched = yield* Ref.make<ReadonlyArray<string>>([]);
    const threads = new Map<string, ProjectionStore.ProjectionSettlementCandidate>();
    const services = Layer.mergeAll(
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        getSettlementCandidates: (threadId) => {
          const thread = threadId === undefined ? undefined : threads.get(threadId);
          return Effect.succeed(thread === undefined ? [] : [thread]);
        },
      }),
      Layer.mock(Orchestrator.OrchestratorV2)({
        dispatch: (command) =>
          Ref.update(dispatched, (all) => [
            ...all,
            `${command.type} ${"threadId" in command ? command.threadId : "-"} ${command.commandId}`,
          ]).pipe(Effect.as({} as never)),
      }),
    );

    for (const [index, testCase] of CASES.entries()) {
      const threadId = `thread:${index}`;
      threads.set(threadId, candidate(threadId, testCase.thread ?? {}));
      for (const [ordinal, taskId] of testCase.messages.entries()) {
        yield* sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({
          message_id: `${threadId}:message:${ordinal}`,
          thread_id: threadId,
          run_id: null,
          node_id: null,
          role: "user",
          streaming: 0,
          created_at: `2026-11-06T07:0${ordinal}:00.000Z`,
          updated_at: `2026-11-06T07:0${ordinal}:00.000Z`,
          payload_json: JSON.stringify({
            createdBy: "user",
            ...(taskId === null ? {} : { scheduledTaskId: taskId }),
          }),
        })}`;
        if (taskId === null && testCase.personTurnCompletedAt !== undefined) {
          yield* sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
            run_id: `${threadId}:turn:${ordinal}`,
            thread_id: threadId,
            ordinal,
            provider: "codex",
            provider_thread_id: null,
            status: "completed",
            requested_at: `2026-11-06T07:0${ordinal}:00.000Z`,
            completed_at: testCase.personTurnCompletedAt,
            payload_json: JSON.stringify({ userMessageId: `${threadId}:message:${ordinal}` }),
          })}`;
        }
      }
      yield* settleRunThread({
        id: `run:${TASK}:${index}`,
        taskId: TASK,
        threadId,
        messageId: `${threadId}:message:${testCase.messages.lastIndexOf(TASK)}`,
        status: "succeeded",
      } as AutomationStore.StoredRun).pipe(Effect.provide(services));
    }

    assert.deepEqual(
      yield* Ref.get(dispatched),
      CASES.flatMap((testCase, index) =>
        testCase.settles
          ? [`thread.auto-settle thread:${index} server:zm-automation-settle:run:${TASK}:${index}`]
          : [],
      ),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("interrupts the turn of a recently expired run that still works, and nothing else", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* AutomationStore.ensureTables();
    yield* TestClock.setTime(Date.parse(NOW));
    const dispatched = yield* Ref.make<ReadonlyArray<string>>([]);
    const orchestrator = Layer.mock(Orchestrator.OrchestratorV2)({
      dispatch: (command) =>
        Ref.update(dispatched, (all) => [
          ...all,
          `${command.type} ${"runId" in command ? command.runId : "-"} ${command.commandId}`,
        ]).pipe(Effect.as({} as never)),
    });
    const HOUR_AGO = "2026-11-06T08:00:00.000Z";
    const rows: ReadonlyArray<readonly [run: string, endedAt: string | null, turn: string]> = [
      ["expired", HOUR_AGO, "running"],
      ["expired", HOUR_AGO, "waiting"],
      ["expired", HOUR_AGO, "completed"],
      ["expired", HOUR_AGO, "interrupted"],
      ["expired", HOUR_AGO, "queued"],
      ["expired", HOUR_AGO, "preparing"],
      ["expired", "2026-11-04T08:00:00.000Z", "running"],
      ["running", null, "running"],
      ["failed", HOUR_AGO, "running"],
    ];
    for (const [index, [run, endedAt, turn]] of rows.entries()) {
      yield* sql`INSERT INTO zm_automation_runs ${sql.insert({
        run_id: `run:${index}`,
        task_id: TASK,
        trigger: "scheduled",
        status: run,
        started_at: "2026-11-04T07:00:00.000Z",
        ended_at: endedAt,
        thread_id: "thread:shared",
        message_id: `message:${index}`,
      })}`;
      yield* sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
        run_id: `turn:${index}`,
        thread_id: "thread:shared",
        ordinal: index + 1,
        provider: "codex",
        provider_thread_id: null,
        status: turn,
        requested_at: NOW,
        completed_at: null,
        payload_json: JSON.stringify({ userMessageId: `message:${index}` }),
      })}`;
    }
    yield* stopExpiredRunTurns().pipe(Effect.provide(orchestrator));
    const attempt = Math.floor(Date.parse(NOW) / (5 * 60_000));
    assert.deepEqual(yield* Ref.get(dispatched), [
      `run.interrupt turn:0 server:zm-automation-timeout:run:0:${attempt}`,
      `run.interrupt turn:1 server:zm-automation-timeout:run:1:${attempt}`,
    ]);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
