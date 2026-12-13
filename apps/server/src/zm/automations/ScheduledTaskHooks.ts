/**
 * Hooks into upstream's ScheduledTaskService.runTask (ZM-SEAMS.md): skip while the last run goes,
 * record a report instead of a launch, continue a session key's thread, and keep a run row per
 * firing. Every hook swallows its own errors so upstream's bookkeeping never fails on ours.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Session keys need a deterministic digest, as dedupe keys do.
import * as NodeCrypto from "node:crypto";
import type {
  ModelSelection,
  ScheduledTask,
  ScheduledTaskSchedule,
  ScheduledTaskWebhookFilter,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { renderWebhookPrompt, type WebhookRequest } from "../../scheduledTasks/webhookTemplate.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { isSameSchedule } from "../../scheduledTasks/Schedule.ts";
import {
  catchUpMs,
  isMissedUnderCatchUp,
  placeRecompiledRun,
  recompiledSchedule,
  UPSTREAM_GRACE_MS,
} from "./catchUp.ts";
import { runPrompt } from "./runPrompt.ts";
import * as AutomationStore from "./AutomationStore.ts";
import { publishBlocks } from "./publish.ts";
import { parseReport } from "./report.ts";
import * as RunTargets from "./runTargets.ts";
import {
  acquireInputOf,
  approvalCards,
  isUnclear,
  requestIdFor,
  storeAcquire,
  ZmRunTargets,
  zmErrorOf,
} from "./runTargets.ts";
import * as ScopeRepos from "./scope.ts";
import {
  expandScopeRepos,
  mentionsScope,
  mentionsScopeRepos,
  NO_SCOPE,
  resolveScopeFilters,
  SCOPE_UNAVAILABLE,
  type ScopeRepos as ScopeList,
  ZmScopeRepos,
} from "./scope.ts";
import { CLOUD_HANDLE, settleRun } from "./settleRun.ts";
import { zmCloudTarget, zmSelectionFor, zmTargetMachine } from "./zmTarget.ts";
import * as CloudRuns from "../cloudRuns/CloudRuns.ts";
import { beadId, settingsJsonOf } from "./automationFile.ts";
import * as HomeClaim from "./HomeClaim.ts";
import * as RecordLinks from "./RecordLinks.ts";
import { taskProject } from "./StoreMode.ts";

/** Upstream records its message as the run's error. */
class ReportedFailure extends Schema.TaggedError<ReportedFailure>()("ReportedFailure", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export type Trigger = "scheduled" | "manual" | "webhook";

export interface ZmScheduledTaskHooksShape {
  /**
   * For a due time-of-day firing: whether it is too late to run under the file's `catch-up`
   * window (true: skip to the next slot), or null when the file sets none (upstream's 10 minutes).
   */
  readonly isMissedRun: (
    task: ScheduledTask,
    dueAt: DateTime.DateTime,
    now: DateTime.DateTime,
  ) => Effect.Effect<boolean | null>;
  /**
   * For a save that changes a time-of-day schedule: the next run to store (an ISO time), or null
   * for upstream's next slot after now. Set when the save is the automations loop re-saving a
   * zoned schedule for an offset change (DST), so it keeps the true slot.
   */
  readonly nextRunAt: (
    task: ScheduledTask,
    schedule: ScheduledTaskSchedule,
    now: DateTime.DateTime,
  ) => Effect.Effect<string | null>;
  /** A reason to skip this firing, or null to run it. */
  readonly beforeRun: (task: ScheduledTask, trigger: Trigger) => Effect.Effect<string | null>;
  /**
   * The recorded outcome, used in place of a launch: a reporting task's webhook, or an
   * `action: run` task's started (or refused) run.
   */
  readonly report: (input: {
    readonly task: ScheduledTask;
    readonly trigger: Trigger;
    readonly startedAtIso: string;
    readonly webhookDeliveryId: string | undefined;
  }) => Effect.Effect<Exit.Exit<null, ReportedFailure> | null>;
  /**
   * For a webhook task with `session-key`: the key this delivery renders, and the live thread an
   * earlier delivery with that key started (null: launch one). Null when the key does not apply.
   */
  readonly session: (input: {
    readonly task: ScheduledTask;
    readonly trigger: Trigger;
    readonly webhookDeliveryId: string | undefined;
  }) => Effect.Effect<Session | null>;
  /**
   * The selection a fresh thread launches with: an agent task's `target: zm:<machine>` runs it
   * through the zm instance on that machine (fails the run when there is none).
   */
  readonly modelSelection: (task: ScheduledTask) => Effect.Effect<ModelSelection, ReportedFailure>;
  /**
   * The text an agent run is sent: the prompt with `{{scope.repos}}` filled in, and its file's
   * `skills` and `done` conditions.
   */
  readonly prompt: (task: ScheduledTask, prompt: string) => Effect.Effect<string>;
  /** The filters upstream checks a delivery against, with each scope filter decided here. */
  readonly webhookFilters: (
    task: ScheduledTask,
    filters: ReadonlyArray<ScheduledTaskWebhookFilter>,
    request: WebhookRequest,
  ) => Effect.Effect<ReadonlyArray<ScheduledTaskWebhookFilter>>;
  readonly afterRun: (input: {
    readonly task: ScheduledTask;
    readonly trigger: Trigger;
    readonly startedAtIso: string;
    readonly messageId: string;
    readonly threadId: string | null;
    readonly error: string | null;
    /** The session the run belongs to, from `session`. */
    readonly sessionKey?: string | null | undefined;
  }) => Effect.Effect<void>;
}

export interface Session {
  /** The rendered key, hashed. */
  readonly key: string;
  readonly threadId: string | null;
}

export class ZmScheduledTaskHooks extends Context.Service<
  ZmScheduledTaskHooks,
  ZmScheduledTaskHooksShape
>()("t3/zm/automations/ScheduledTaskHooks/ZmScheduledTaskHooks") {}

const noop: ZmScheduledTaskHooksShape = {
  isMissedRun: () => Effect.succeed(null),
  nextRunAt: () => Effect.succeed(null),
  beforeRun: () => Effect.succeed(null),
  report: () => Effect.succeed(null),
  session: () => Effect.succeed(null),
  modelSelection: (task) => Effect.succeed(task.modelSelection),
  prompt: (_task, prompt) => Effect.succeed(prompt),
  webhookFilters: (_task, filters, request) =>
    Effect.succeed(resolveScopeFilters(filters, request, { ok: false, reason: SCOPE_UNAVAILABLE })),
  afterRun: () => Effect.void,
};

/** Upstream's service reads this; without the brick's layer every hook does nothing. */
export const current = Effect.serviceOption(ZmScheduledTaskHooks).pipe(
  Effect.map(Option.getOrElse(() => noop)),
);

export const STILL_RUNNING = "Skipped: the last run is still going.";
const NOTHING_TO_RUN =
  "This task records what its job reports to the webhook URL; there is nothing to run here.";
const RUN_NOT_READABLE =
  "This `action: run` task's `run` or `target` can't be read; fix the file (`action: run` needs `run: { script }` and `target: run:<binding>`).";

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* AutomationStore.ensureTables();
  const targets = yield* ZmRunTargets;
  const scopes = yield* ZmScopeRepos;
  const serverSettings = yield* ServerSettingsService;
  const accountSwitching = serverSettings.getSettings.pipe(
    Effect.map((settings) => settings.fallbackToAvailableAccounts),
    Effect.orElseSucceed(() => false),
  );
  const cloudRuns = Option.getOrUndefined(yield* Effect.serviceOption(CloudRuns.ZmCloudRuns));
  const withSql = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient | ZmRunTargets>) =>
    effect.pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.provideService(ZmRunTargets, targets),
      // Tests may leave cloud runs out; settleRun then leaves cloud rows to their timeout.
      cloudRuns === undefined
        ? (same) => same
        : Effect.provideService(CloudRuns.ZmCloudRuns, cloudRuns),
    );
  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  // `zm` mode fires a published job only on the install holding its project's home; tests
  // without the brick's layer fire.
  const homeClaim = Option.getOrUndefined(yield* Effect.serviceOption(HomeClaim.ZmHomeClaim));
  const firingGate = (task: ScheduledTask): Effect.Effect<string | null> => {
    if (homeClaim === undefined || homeClaim.settings.mode !== "zm") return Effect.succeed(null);
    return Effect.gen(function* () {
      const link = yield* RecordLinks.readLink(task.id);
      const { meta } = yield* AutomationStore.readMeta(task.id);
      const listed = { projects: yield* homeClaim.projects };
      return yield* homeClaim.firingGate(taskProject(listed, task, meta, link));
    }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.catchCause(() => Effect.succeed(HomeClaim.CANNOT_TELL)),
    );
  };

  const isMissedRun: ZmScheduledTaskHooksShape["isMissedRun"] = Effect.fn(
    "zm.automations.isMissedRun",
  )(
    function* (task, dueAt, now) {
      if (task.schedule.type !== "fixed_time") return null;
      const { meta } = yield* AutomationStore.readMeta(task.id);
      const windowMs = catchUpMs(meta);
      if (windowMs === null) return null;
      const stale = recompiledSchedule(
        task,
        meta,
        Intl.DateTimeFormat().resolvedOptions().timeZone,
        DateTime.toEpochMillis(now),
      );
      // A zoned schedule an offset off (DST, not re-saved yet): upstream's rule, as with no key.
      if (stale !== null) return null;
      const missed = isMissedUnderCatchUp({ schedule: task.schedule, dueAt, now, windowMs });
      if (!missed && DateTime.toEpochMillis(now) - DateTime.toEpochMillis(dueAt) > 10 * 60_000) {
        yield* Effect.logInfo("zm automations: late firing inside its catch-up window", {
          taskId: task.id,
          missedRunAt: task.nextRunAt,
        });
      }
      return missed;
    },
    // Unreadable meta keeps upstream's rule.
    (effect) => withSql(effect).pipe(Effect.catchCause(logged("isMissedRun", null))),
  );

  const nextRunAt: ZmScheduledTaskHooksShape["nextRunAt"] = Effect.fn("zm.automations.nextRunAt")(
    function* (task, schedule, now) {
      if (schedule.type !== "fixed_time") return null;
      const { meta } = yield* AutomationStore.readMeta(task.id);
      const nowMs = DateTime.toEpochMillis(now);
      const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const recompiled = recompiledSchedule(task, meta, localZone, nowMs);
      // Only the re-save of the file's own text: any other edit starts from now, as upstream's.
      if (recompiled === null || meta.scheduleText === null) return null;
      if (!isSameSchedule(recompiled, schedule)) return null;
      const placed = placeRecompiledRun({
        text: meta.scheduleText,
        name: task.title,
        localZone,
        nowMs,
        lastRunAtMs: task.lastRunAt === null ? null : Date.parse(task.lastRunAt),
        createdAtMs: Date.parse(task.createdAt),
        windowMs: catchUpMs(meta) ?? UPSTREAM_GRACE_MS,
      });
      return placed === null ? null : DateTime.formatIso(DateTime.makeUnsafe(placed));
    },
    // Unreadable meta keeps upstream's next slot.
    (effect) => withSql(effect).pipe(Effect.catchCause(logged("nextRunAt", null))),
  );

  const runChecks = Effect.fn("zm.automations.beforeRun")(
    function* (task: ScheduledTask, trigger: Trigger) {
      const { meta } = yield* AutomationStore.readMeta(task.id);
      const skip = Effect.fn("zm.automations.skip")(function* (reason: string) {
        // A person pressing Run now sees the reason; only fired runs leave a row.
        if (trigger !== "manual") {
          const at = yield* nowIso;
          yield* AutomationStore.insertRun({
            taskId: task.id,
            createdBy: task.createdBy,
            trigger,
            status: "skipped",
            startedAt: at,
            endedAt: at,
            result: reason,
          });
        }
        return reason;
      });
      if (meta.action === "report") return trigger === "webhook" ? null : NOTHING_TO_RUN;
      if (task.enabled) yield* AutomationStore.resetHealth(task.id);
      if (meta.concurrency === "allow") return null;
      // Each session key is its own thread, and a later event for a running one queues there.
      if (
        meta.action === "agent" &&
        meta.sessionKey !== null &&
        trigger === "webhook" &&
        task.threadId === null
      ) {
        return null;
      }
      for (const run of yield* AutomationStore.runningRuns(task.id)) {
        // A defect while settling a run target must not let this firing start a second run.
        // A run moving to its next engine is still going; the settle loop moves it.
        const settled = yield* settleRun(run, meta, "later", yield* accountSwitching).pipe(
          meta.action === "run" || zmCloudTarget(meta.target) !== null
            ? Effect.catchCause((cause) =>
                Effect.logWarning("zm automations: could not settle a run", { cause }).pipe(
                  Effect.as("running" as const),
                ),
              )
            : (effect) => effect,
        );
        if (settled === "running") {
          return yield* skip(STILL_RUNNING);
        }
      }
      return null;
    },
    (effect) => withSql(effect).pipe(Effect.catchCause(logged("beforeRun", null))),
  );

  /**
   * The home claim first, before a report webhook's early return and outside the catch that
   * runs on any error: a claim that can't be read skips (firingGate never fails open).
   */
  const beforeRun = Effect.fn("zm.automations.beforeRun.claim")(function* (
    task: ScheduledTask,
    trigger: Trigger,
  ) {
    const blocked = yield* firingGate(task);
    if (blocked === null) return yield* runChecks(task, trigger);
    if (trigger !== "manual") {
      const at = yield* nowIso;
      yield* withSql(
        AutomationStore.insertRun({
          taskId: task.id,
          createdBy: task.createdBy,
          trigger,
          status: "skipped",
          startedAt: at,
          endedAt: at,
          result: blocked,
        }),
      ).pipe(Effect.ignoreCause({ log: true }));
    }
    return blocked;
  });

  /**
   * `approve: owner`: opens the ask in place of acquire and records a running row that holds it
   * and the payload; settle acquires once the owner approves.
   */
  const openApproval = Effect.fn("zm.automations.openApproval")(function* (
    task: ScheduledTask,
    trigger: Trigger,
    startedAtIso: string,
    input: RunTargets.AcquireInput,
    row: {
      readonly taskId: string;
      readonly createdBy: string;
      readonly trigger: Trigger;
      readonly startedAt: string;
      readonly settings: string | null;
    },
  ) {
    // The row comes first, so an overlapping firing sees it and a lost ask has a row to find.
    yield* AutomationStore.insertRun({
      ...row,
      startedAt: startedAtIso,
      status: "running",
      result: "Opening the approval ask.",
      targetProject: input.project,
      targetAcquire: storeAcquire(input),
      targetAsk: AutomationStore.ASK_OPENING,
    });
    const runId = AutomationStore.runIdOf(task.id, startedAtIso);
    const [detailed, plain] = approvalCards(task.title, trigger, input);
    let opened = yield* Effect.exit(targets.askNew(detailed));
    // zm keeps ids, paths and file names off a card a person reads: say it in plain words then.
    if (opened._tag === "Failure" && zmErrorOf(opened.cause).message.includes("a person reads")) {
      opened = yield* Effect.exit(targets.askNew(plain));
    }
    if (opened._tag === "Failure") {
      // Unclear or not, never open a second ask for one firing: the next firing asks again.
      const message = `Could not ask the owner to approve this run: ${zmErrorOf(opened.cause).message}`;
      yield* AutomationStore.finishRun({
        runId,
        status: "failed",
        endedAt: yield* nowIso,
        result: null,
        error: message,
      });
      return Exit.fail(new ReportedFailure({ message }));
    }
    const askId = opened.value.id;
    const stored = yield* Effect.exit(AutomationStore.setRunAsk(runId, askId));
    if (stored._tag === "Failure" || !stored.value) {
      yield* Effect.ignore(targets.askWithdraw({ id: askId, project: input.project }));
      if (stored._tag === "Failure") {
        const message = "Opened the approval ask but could not record it.";
        yield* Effect.ignore(
          AutomationStore.finishRun({
            runId,
            status: "failed",
            endedAt: yield* nowIso,
            result: null,
            error: message,
          }),
        );
        return Exit.fail(new ReportedFailure({ message }));
      }
    }
    return Exit.succeed(null);
  });

  /** `action: run`: starts the script on its run target in place of a launch. */
  const startRun = Effect.fn("zm.automations.startRun")(function* (
    task: ScheduledTask,
    trigger: Trigger,
    startedAtIso: string,
    meta: AutomationStore.AutomationMeta,
  ) {
    // The row keeps the settings this firing hands its script; a later edit leaves it as it ran.
    const row = {
      taskId: task.id,
      createdBy: task.createdBy,
      trigger,
      startedAt: startedAtIso,
      settings: settingsJsonOf(meta.settings),
    };
    const requestId = requestIdFor(task.id, startedAtIso);
    const input = acquireInputOf(meta, requestId);
    if (input === null) {
      yield* AutomationStore.insertRun({
        ...row,
        status: "failed",
        endedAt: yield* nowIso,
        error: RUN_NOT_READABLE,
      });
      return Exit.fail(new ReportedFailure({ message: RUN_NOT_READABLE }));
    }
    if (meta.approve === "owner") {
      return yield* openApproval(task, trigger, startedAtIso, input, row);
    }
    let acquired = yield* Effect.exit(targets.acquire(input));
    // A timeout or unreadable answer may hide a started run; zm answers the same handle for the
    // same request id, so asking again is safe.
    if (acquired._tag === "Failure" && isUnclear(zmErrorOf(acquired.cause))) {
      acquired = yield* Effect.exit(targets.acquire(input));
    }
    if (acquired._tag === "Failure") {
      const error = zmErrorOf(acquired.cause);
      if (isUnclear(error)) {
        // Unknown whether it started: keep the row running and let settle ask again, never
        // start a second run under a new request id.
        yield* Effect.logWarning("zm automations: acquire gave no clear answer", {
          task: task.id,
          error: error.message,
        });
        yield* AutomationStore.insertRun({
          ...row,
          status: "running",
          result: `Waiting for zm to confirm the run started. zm said: ${error.message}`,
          targetProject: input.project,
          targetRequestId: requestId,
          targetAcquire: storeAcquire(input),
        });
        return Exit.succeed(null);
      }
      yield* AutomationStore.insertRun({
        ...row,
        status: "failed",
        endedAt: yield* nowIso,
        error: error.message,
      });
      return Exit.fail(new ReportedFailure({ message: error.message }));
    }
    const handle = acquired.value.handle;
    const recorded = yield* Effect.exit(
      AutomationStore.insertRun({
        ...row,
        status: "running",
        result: `Started ${handle}`,
        targetHandle: handle,
        targetProject: input.project,
      }),
    );
    if (recorded._tag === "Failure") {
      yield* Effect.logWarning("zm automations: started a run but could not record it", {
        handle,
        cause: recorded.cause,
      });
      // Nothing will settle it: give the compute back.
      yield* Effect.ignore(targets.release({ handle, project: input.project }));
      return Exit.fail(
        new ReportedFailure({ message: `Started ${handle} but could not record the run.` }),
      );
    }
    return Exit.succeed(null);
  });

  /**
   * `target: cloud:<name>` on an agent task: its prompt goes to a cloud run in place of a launch,
   * seeded from the task's project checkout as GitHub has it; settleRun reads it back.
   */
  const startCloudRun = Effect.fn("zm.automations.startCloudRun")(function* (
    task: ScheduledTask,
    trigger: Trigger,
    startedAtIso: string,
    meta: AutomationStore.AutomationMeta,
    cloud: string,
  ) {
    const row = { taskId: task.id, createdBy: task.createdBy, trigger, startedAt: startedAtIso };
    const refuse = Effect.fn("zm.automations.startCloudRun.refuse")(function* (message: string) {
      yield* AutomationStore.insertRun({
        ...row,
        status: "failed",
        endedAt: yield* nowIso,
        error: message,
      });
      return Exit.fail(new ReportedFailure({ message }));
    });
    if (cloudRuns === undefined) {
      return yield* refuse("This server can't start cloud runs.");
    }
    const [project] = yield* sql<{ readonly root: string | null }>`
      SELECT workspace_root AS root FROM projection_projects WHERE project_id = ${task.projectId}
    `;
    if (!project?.root) {
      return yield* refuse(
        "A cloud run starts from the task's project folder; this task has none.",
      );
    }
    const text = yield* prompt(task, task.prompt);
    const launched = yield* Effect.result(
      cloudRuns.launch({
        cloud,
        cwd: project.root,
        prompt: text,
        threadId: null,
        bead: beadId(meta.owner),
      }),
    );
    if (launched._tag === "Failure") return yield* refuse(launched.failure.message);
    const run = launched.success;
    const recorded = yield* Effect.exit(
      AutomationStore.insertRun({
        ...row,
        status: "running",
        result: `Started a ${cloud} run.${run.notice ? ` ${run.notice}` : ""}`,
        url: run.sessionUrl,
        targetHandle: `${CLOUD_HANDLE}${run.runId}`,
      }),
    );
    // A cloud session cannot be taken back, so the failure at least names where it runs.
    if (recorded._tag === "Failure") {
      return Exit.fail(
        new ReportedFailure({
          message: `Started a cloud run (${run.sessionUrl}) but could not record it.`,
        }),
      );
    }
    return Exit.succeed(null);
  });

  const report: ZmScheduledTaskHooksShape["report"] = Effect.fn("zm.automations.report")(
    function* ({ task, trigger, startedAtIso, webhookDeliveryId }) {
      const { meta } = yield* AutomationStore.readMeta(task.id);
      if (meta.action === "run") return yield* startRun(task, trigger, startedAtIso, meta);
      const cloud = meta.action === "agent" ? zmCloudTarget(meta.target) : null;
      if (cloud !== null) return yield* startCloudRun(task, trigger, startedAtIso, meta, cloud);
      if (trigger !== "webhook" || webhookDeliveryId === undefined) return null;
      if (meta.action !== "report") return null;
      // The delivery log keeps the raw body (cut at 64 KiB); the prompt has it framed as untrusted.
      const [delivery] = yield* sql<{ readonly body: string }>`
        SELECT body FROM scheduled_task_webhook_deliveries WHERE delivery_id = ${webhookDeliveryId}
      `;
      const reported = parseReport(delivery?.body ?? "");
      yield* AutomationStore.insertRun({
        taskId: task.id,
        createdBy: task.createdBy,
        trigger: "report",
        status: reported.status,
        startedAt: startedAtIso,
        endedAt: yield* nowIso,
        result: reported.summary,
        error: reported.error,
        url: reported.url,
      });
      if (reported.blocks !== undefined) {
        // The report itself stands whatever becomes of its blocks.
        const published = yield* publishBlocks({
          taskId: task.id,
          runId: AutomationStore.runIdOf(task.id, startedAtIso),
          blocks: reported.blocks,
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("zm automations: could not queue a report's blocks", {
              taskId: task.id,
              cause,
            }).pipe(Effect.as(null)),
          ),
        );
        if (published !== null && !published.published && published.reason === "invalid") {
          yield* Effect.logWarning("zm automations: a report's blocks were refused", {
            taskId: task.id,
            detail: published.detail,
          });
        }
      }
      return reported.status === "failed"
        ? Exit.fail(
            new ReportedFailure({ message: reported.error ?? "The job reported a failure." }),
          )
        : Exit.succeed(null);
    },
    // Not recorded: count a failed dispatch rather than start an agent for a reporting task.
    (effect) =>
      withSql(effect).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("zm automations: could not record a report", { cause }).pipe(
            Effect.as(Exit.fail(new ReportedFailure({ message: "Could not record the report." }))),
          ),
        ),
      ),
  );

  const session: ZmScheduledTaskHooksShape["session"] = Effect.fn("zm.automations.session")(
    function* ({ task, trigger, webhookDeliveryId }) {
      if (trigger !== "webhook" || webhookDeliveryId === undefined || task.threadId !== null) {
        return null;
      }
      const { meta } = yield* AutomationStore.readMeta(task.id);
      if (meta.action !== "agent" || meta.sessionKey === null) return null;
      // The delivery log holds the request (body cut at 64 KiB, credential headers redacted);
      // a key it cannot render starts a thread of its own, as a missing dedupe key runs.
      const [delivery] = yield* sql<{
        readonly method: string;
        readonly query: string;
        readonly headers_json: string;
        readonly body: string;
      }>`
        SELECT method, query, headers_json, body FROM scheduled_task_webhook_deliveries
        WHERE delivery_id = ${webhookDeliveryId}
      `;
      if (delivery === undefined) return null;
      const rendered = renderWebhookPrompt(
        meta.sessionKey,
        {
          method: delivery.method,
          path: "",
          query: delivery.query,
          headers: parseHeaders(delivery.headers_json),
          bodyText: delivery.body,
        },
        "",
        true,
      );
      if (rendered.missing.length > 0 || rendered.prompt.trim() === "") return null;
      const key = NodeCrypto.createHash("sha256").update(rendered.prompt).digest("hex");
      return { key, threadId: yield* AutomationStore.sessionThread(task.id, key) };
    },
    (effect) => withSql(effect).pipe(Effect.catchCause(logged("session", null))),
  );

  const afterRun: ZmScheduledTaskHooksShape["afterRun"] = Effect.fn("zm.automations.afterRun")(
    function* ({ task, trigger, startedAtIso, messageId, threadId, error, sessionKey }) {
      yield* AutomationStore.insertRun({
        taskId: task.id,
        createdBy: task.createdBy,
        trigger,
        status: error !== null ? "failed" : threadId !== null ? "running" : "succeeded",
        startedAt: startedAtIso,
        endedAt: error !== null || threadId === null ? yield* nowIso : null,
        threadId,
        messageId,
        error,
        sessionKey: sessionKey ?? null,
        engine: task.modelSelection.model,
      });
    },
    (effect) => withSql(effect).pipe(Effect.catchCause(logged("afterRun", undefined))),
  );

  const modelSelection: ZmScheduledTaskHooksShape["modelSelection"] = Effect.fn(
    "zm.automations.modelSelection",
  )(function* (task) {
    // Unreadable meta keeps upstream's launch: only a readable `zm:` target changes it.
    const read = yield* Effect.result(withSql(AutomationStore.readMeta(task.id)));
    if (read._tag === "Failure") {
      yield* Effect.logWarning("zm automations: modelSelection hook could not read the task", {
        taskId: task.id,
        error: read.failure,
      });
      return task.modelSelection;
    }
    const { meta } = read.success;
    const machine = meta.action === "agent" ? zmTargetMachine(meta.target) : null;
    if (machine === null) return task.modelSelection;
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(
        (cause) => new ReportedFailure({ message: "Could not read the providers.", cause }),
      ),
    );
    const picked = zmSelectionFor({
      selection: task.modelSelection,
      machine,
      projectId: task.projectId,
      settings,
    });
    if (!picked.ok) return yield* new ReportedFailure({ message: picked.error });
    return picked.selection;
  });

  const scopeList = (task: ScheduledTask, scope: string | null): Effect.Effect<ScopeList> =>
    scope === null
      ? Effect.logWarning("zm automations: the task reads its scope but names none", {
          taskId: task.id,
        }).pipe(Effect.as({ ok: false, reason: NO_SCOPE } as const))
      : scopes.repos(scope).pipe(
          Effect.map((repos) => ({ ok: true, repos }) as const),
          Effect.catch((error) =>
            Effect.logWarning("zm automations: the scope's repo list is unavailable", {
              taskId: task.id,
              scope,
              error: error.message,
            }).pipe(Effect.as({ ok: false, reason: SCOPE_UNAVAILABLE } as const)),
          ),
        );

  const prompt: ZmScheduledTaskHooksShape["prompt"] = Effect.fn("zm.automations.prompt")(
    function* (task, text) {
      const { meta } = yield* AutomationStore.readMeta(task.id);
      if (meta.action !== "agent") return text;
      const expanded = mentionsScopeRepos(text)
        ? expandScopeRepos(text, yield* scopeList(task, meta.scope))
        : text;
      return runPrompt(expanded, meta);
    },
    (effect, _task, text) => withSql(effect).pipe(Effect.catchCause(logged("prompt", text))),
  );

  const webhookFilters: ZmScheduledTaskHooksShape["webhookFilters"] = Effect.fn(
    "zm.automations.webhookFilters",
  )(
    function* (task, filters, request) {
      if (!filters.some(mentionsScope)) return filters;
      const { meta } = yield* AutomationStore.readMeta(task.id);
      return resolveScopeFilters(filters, request, yield* scopeList(task, meta.scope));
    },
    // Unreadable meta fails a scope filter closed.
    (effect, _task, filters, request) =>
      withSql(effect).pipe(
        Effect.catchCause(
          logged(
            "webhookFilters",
            resolveScopeFilters(filters, request, { ok: false, reason: SCOPE_UNAVAILABLE }),
          ),
        ),
      ),
  );

  return ZmScheduledTaskHooks.of({
    isMissedRun,
    nextRunAt,
    beforeRun,
    report,
    session,
    modelSelection,
    prompt,
    webhookFilters,
    afterRun,
  });
});

const parseHeaders = (json: string): Record<string, string> => {
  try {
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
};

const logged =
  <A>(hook: string, fallback: A) =>
  (cause: unknown) =>
    Effect.logWarning(`zm automations: ${hook} hook failed`, { cause }).pipe(Effect.as(fallback));

/** The hooks over any run target and scope services; tests pass fakes. */
export const layerWith = Layer.effect(ZmScheduledTaskHooks, make);

export const layer = layerWith.pipe(
  Layer.provide(CloudRuns.layer),
  Layer.provide(Layer.merge(RunTargets.layer, ScopeRepos.layer)),
  Layer.provide(HomeClaim.layer),
);
