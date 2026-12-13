import type { ModelSelection } from "@t3tools/contracts";
import { NEEDS_CONTEXT } from "@t3tools/zm-client/decisions";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ZmCloudRuns } from "../cloudRuns/CloudRuns.ts";
import * as AutomationStore from "./AutomationStore.ts";
import { ACCOUNT_SWITCH_WINDOW_MS } from "../limits/accountSwitch.ts";
import { publishBlocks } from "./publish.ts";
import { asksForDone, readDone } from "./runPrompt.ts";
import {
  APPROVE_KEY,
  isAskGone,
  isNotFound,
  isUnclear,
  storedAcquire,
  type RunTargetHandle,
  ZmRunTargets,
  zmErrorOf,
} from "./runTargets.ts";

const ENDED_FAILED: Readonly<Record<string, string>> = {
  failed: "The agent's run failed.",
  interrupted: "The agent's run was interrupted.",
  cancelled: "The agent's run was cancelled.",
  rolled_back: "The agent's run was rolled back.",
};

/** A run row's handle when an agent task ran as a cloud run (`target: cloud:<target>`). */
export const CLOUD_HANDLE = "cloud:";
/** A cloud run with no timeout of its own ends after this long without a result. */
const CLOUD_CAP_MINUTES = 24 * 60;

const SETTLE_ACQUIRE_SECONDS = 30;
const PENDING_CAP_MINUTES = 60;
/** An unanswered approval ask ends after this long, or the task's timeout when that is shorter. */
const APPROVAL_WAIT_MINUTES = 24 * 60;
const ASK_GRACE_MINUTES = 60;
const ASK_OPENING_MINUTES = 10;

const withLog = (text: string, target: RunTargetHandle) =>
  target.log ? `${text} (log: ${target.log})` : text;

/** Provider failures, as each adapter classifies them, that another engine may not share. */
const HAND_ON: Readonly<Record<string, string>> = {
  usage_limit: "Out of usage",
  permission_error: "Signed out",
};

export class RelaunchError extends Schema.TaggedError<RelaunchError>()("RelaunchError", {
  message: Schema.String,
  /** A refusal a later pass would only repeat. */
  final: Schema.Boolean,
}) {}

const isRelaunchError = Schema.is(RelaunchError);

/** Starts the run's prompt afresh on another engine: a new thread, the task's own settings. */
export type Relaunch = (input: {
  readonly taskId: string;
  readonly runId: string;
  /** 1 for the first fallback engine: with the run id, one launch per hand-on. */
  readonly attempt: number;
  readonly engine: ModelSelection;
  readonly text: string;
  /** The run's thread and failed turn: settled first (unless archived), so it never resumes. */
  readonly from: { readonly threadId: string; readonly runId: string; readonly archived: boolean };
}) => Effect.Effect<{ readonly threadId: string; readonly messageId: string }, RelaunchError>;

/**
 * Ends a running row once its thread's turn has ended: succeeded with the agent's last words,
 * failed, lost when the thread is gone, expired past the task's timeout. A row that holds a zm
 * run target handle (`action: run`) settles by `zm target status` instead.
 */
export const settleRun = Effect.fn("zm.automations.settleRun")(function* (
  run: AutomationStore.StoredRun,
  meta: AutomationStore.AutomationMeta,
  /** How a run whose engine ran out moves on; "later" leaves that to the settle loop. */
  relaunch: Relaunch | "later" | null = null,
  /** Z3 moves a limited thread to another account (`fallbackToAvailableAccounts`). */
  accountSwitching = false,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  const finish = (
    status: AutomationStore.StoredRun["status"],
    result: string | null,
    error: string | null,
  ) =>
    AutomationStore.finishRun({ runId: run.id, status, endedAt: now, result, error }).pipe(
      Effect.as(status),
    );
  const timeoutMinutes = meta.timeoutMinutes;
  const pastTimeout =
    timeoutMinutes !== null &&
    Date.parse(now) - Date.parse(run.startedAt) > timeoutMinutes * 60_000;
  if (run.targetAsk !== null && run.targetHandle === null) {
    const targets = yield* ZmRunTargets;
    const input = storedAcquire(run.targetAcquire);
    const age = Date.parse(now) - Date.parse(run.startedAt);
    if (run.targetAsk === AutomationStore.ASK_OPENING) {
      // The firing is still opening its ask; one that never finished (a crash) ends.
      if (age <= ASK_OPENING_MINUTES * 60_000) return "running" as const;
      return yield* finish("failed", null, "The approval ask was never opened.");
    }
    const ask = { id: run.targetAsk, project: run.targetProject };
    if (input === null) {
      yield* Effect.ignore(targets.askWithdraw(ask));
      return yield* finish("lost", null, "The run's request was not recorded.");
    }
    const waitMinutes = Math.min(APPROVAL_WAIT_MINUTES, timeoutMinutes ?? APPROVAL_WAIT_MINUTES);
    const pastDeadline = age > waitMinutes * 60_000;
    const noDecision = finish("skipped", "No decision in time.", null);
    // Past the deadline: take the ask back. A zm that keeps failing for a further hour ends the row anyway.
    const expire = Effect.gen(function* () {
      const withdrawn = yield* Effect.exit(targets.askWithdraw(ask));
      if (withdrawn._tag === "Success" || age > waitMinutes * 60_000 + ASK_GRACE_MINUTES * 60_000) {
        return yield* noDecision;
      }
      return "running" as const;
    });
    const shown = yield* Effect.exit(targets.askShow(ask));
    if (shown._tag === "Failure") {
      const error = zmErrorOf(shown.cause);
      if (pastDeadline && isAskGone(error)) return yield* noDecision;
      yield* Effect.logWarning("zm automations: could not read an approval ask", {
        ask: run.targetAsk,
        cause: shown.cause,
      });
      // Transient before the deadline: the ask still stands, so keep waiting.
      return pastDeadline ? yield* expire : ("running" as const);
    }
    const decided = shown.value.decision?.decision;
    if (decided === undefined) {
      if (shown.value.status === "withdrawn") {
        return yield* finish("skipped", "The approval ask was withdrawn.", null);
      }
      // An answer that lands meanwhile makes withdraw fail, and the next settle reads it.
      return pastDeadline ? yield* expire : ("running" as const);
    }
    if (decided === NEEDS_CONTEXT) {
      return yield* finish("skipped", "Sent back for more context; nothing was approved.", null);
    }
    if (decided !== APPROVE_KEY) return yield* finish("skipped", "Declined by the owner.", null);
    // Approved: acquire with the payload (and request id) the firing stored.
    const acquired = yield* Effect.exit(
      targets.acquire({ ...input, waitSeconds: SETTLE_ACQUIRE_SECONDS }),
    );
    if (acquired._tag === "Success") {
      const handle = acquired.value.handle;
      const recorded = yield* AutomationStore.startApprovedRun(run.id, handle, now);
      if (!recorded) {
        // Another settle pass won, and acquire answers the same handle for the same request id:
        // release only when the row ended or holds some other handle.
        const current = yield* AutomationStore.getRun(run.id);
        if (current === null || current.status !== "running" || current.targetHandle !== handle) {
          yield* Effect.ignore(targets.release({ handle, project: input.project }));
        }
      }
      return "running" as const;
    }
    const error = zmErrorOf(acquired.cause);
    if (!isUnclear(error)) return yield* finish("failed", null, error.message);
    // May have started: settle asks again by request id, on the run clock from now.
    yield* AutomationStore.pendApprovedRun(run.id, input.requestId, now, error.message);
    return "running" as const;
  }
  if (run.targetHandle === null && run.targetRequestId !== null) {
    // acquire's answer was lost: ask again, with the payload and request id of the first call;
    // zm answers the same handle if it started the run, so this never starts a second one.
    const targets = yield* ZmRunTargets;
    const input = storedAcquire(run.targetAcquire);
    if (input === null) return yield* finish("lost", null, "The run's request was not recorded.");
    const asked = yield* Effect.exit(
      targets.acquire({ ...input, waitSeconds: SETTLE_ACQUIRE_SECONDS }),
    );
    if (asked._tag === "Success") {
      const handle = asked.value.handle;
      const recorded = yield* AutomationStore.setRunHandle(run.id, handle);
      // The row ended meanwhile (lost, say): nothing will settle this run, so give it back.
      if (!recorded) {
        yield* Effect.ignore(targets.release({ handle, project: input.project }));
      }
      return "running" as const;
    }
    const error = zmErrorOf(asked.cause);
    if (!isUnclear(error)) return yield* finish("failed", null, error.message);
    // Without timeout-minutes a pending row still ends: zm has had its chance.
    const pendingCap = meta.timeoutMinutes ?? PENDING_CAP_MINUTES;
    if (Date.parse(now) - Date.parse(run.startedAt) > pendingCap * 60_000) {
      return yield* finish(
        "lost",
        null,
        `zm never confirmed whether the run started. Its last answer: ${error.message}`,
      );
    }
    return "running" as const;
  }
  if (run.targetHandle?.startsWith(CLOUD_HANDLE)) {
    const runId = run.targetHandle.slice(CLOUD_HANDLE.length);
    const capMinutes = timeoutMinutes ?? CLOUD_CAP_MINUTES;
    const pastCap = Date.parse(now) - Date.parse(run.startedAt) > capMinutes * 60_000;
    const stillOpen = pastCap
      ? finish("expired", null, `No result after ${capMinutes} minutes; look at the session.`)
      : Effect.succeed("running" as const);
    const cloud = yield* Effect.serviceOption(ZmCloudRuns);
    if (Option.isNone(cloud)) return yield* stillOpen;
    const read = yield* Effect.result(cloud.value.status(runId));
    // GitHub or the ledger unreadable for now: the next pass asks again.
    if (read._tag === "Failure") return yield* stillOpen;
    const status = read.success;
    if (status.pullRequest?.state === "CLOSED") {
      return yield* finish(
        "failed",
        status.pullRequest.url,
        "The run's pull request was closed without merging.",
      );
    }
    if (status.pullRequest !== null) {
      const summary = status.pullRequest.summary.trim();
      return yield* finish(
        "succeeded",
        `${status.pullRequest.url}${summary ? ` ${summary}` : ""}`,
        null,
      );
    }
    // A target whose result is its diff (Codex cloud) says by itself that it finished.
    if (status.state === "ready") {
      const diff = status.diff;
      const words =
        diff === null
          ? "Finished."
          : diff.files === 0 && diff.added === 0 && diff.removed === 0
            ? "Finished with no changes."
            : `Finished with a diff: +${diff.added} -${diff.removed} in ${diff.files} ${diff.files === 1 ? "file" : "files"}.`;
      return yield* finish("succeeded", `${status.sessionUrl} ${words}`, null);
    }
    if (status.state === "failed") return yield* finish("failed", null, "The cloud run failed.");
    if (status.state === "cancelled") {
      return yield* finish("failed", null, "The cloud run was cancelled.");
    }
    return yield* stillOpen;
  }
  if (run.targetHandle !== null) {
    const targets = yield* ZmRunTargets;
    const where = { handle: run.targetHandle, project: run.targetProject };
    // Past its timeout: give the compute back and end the row.
    const releaseExpired = Effect.gen(function* () {
      const released = yield* Effect.exit(targets.release(where));
      if (released._tag === "Success" && released.value.released) {
        return yield* finish(
          "expired",
          null,
          `Still running after ${timeoutMinutes} minutes; released.`,
        );
      }
      yield* Effect.logWarning("zm automations: could not release a timed-out run", {
        handle: run.targetHandle,
      });
      return "running" as const;
    });
    const asked = yield* Effect.exit(targets.status(where));
    if (asked._tag === "Failure") {
      const error = zmErrorOf(asked.cause);
      if (isNotFound(error)) {
        return yield* finish("lost", null, "zm no longer knows this run.");
      }
      yield* Effect.logWarning("zm automations: could not read a run target", {
        handle: run.targetHandle,
        cause: asked.cause,
      });
      if (!pastTimeout) return "running" as const;
      // zm is silent and the time is up: try to release, and give up if that fails too.
      const released = yield* Effect.exit(targets.release(where));
      if (released._tag === "Success" && released.value.released) {
        return yield* finish(
          "expired",
          null,
          `Still running after ${timeoutMinutes} minutes; released.`,
        );
      }
      return yield* finish("lost", null, "zm could not be reached to end the run.");
    }
    const target = asked.value;
    switch (target.state) {
      case "ended": {
        const settled =
          target.exit === 0
            ? finish("succeeded", withLog("exit 0", target), null)
            : finish(
                "failed",
                null,
                withLog(
                  target.exit == null ? "ended without an exit code" : `exit ${target.exit}`,
                  target,
                ),
              );
        if (target.publish == null) return yield* settled;
        // The script's publish file, whatever its exit: checked against the desk's schema and
        // queued only while the job is shared. One transaction with the run's ending, taken only
        // while the row still runs, so a second settle of the same run queues nothing. A refusal
        // never changes how the run ends.
        const blocks = target.publish;
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const [open] = yield* sql<{ readonly status: string }>`
              SELECT status FROM zm_automation_runs WHERE run_id = ${run.id}
            `;
            if (open?.status === "running") {
              const posted = yield* Effect.exit(
                publishBlocks({ taskId: run.taskId, runId: run.id, blocks }),
              );
              if (posted._tag === "Failure") {
                yield* Effect.logWarning("zm automations: could not publish a run's file", {
                  runId: run.id,
                  cause: posted.cause,
                });
              } else if (!posted.value.published && posted.value.reason === "invalid") {
                yield* Effect.logWarning("zm automations: a run's publish file was refused", {
                  runId: run.id,
                  detail: posted.value.detail,
                });
              }
            }
            return yield* settled;
          }),
        );
      }
      case "expired":
        return yield* finish("expired", null, withLog("The run's time limit passed.", target));
      case "reclaimed":
        return yield* finish(
          "failed",
          null,
          withLog("The machine's owner took the compute back.", target),
        );
      case "released":
        return yield* finish(
          "failed",
          null,
          withLog("The run was released before it ended.", target),
        );
      case "lost":
        return yield* finish("lost", null, withLog("zm lost track of the run.", target));
      default:
        break;
    }
    return pastTimeout ? yield* releaseExpired : ("running" as const);
  }
  if (run.threadId === null || run.messageId === null) {
    return yield* finish("lost", null, "The run's thread was not recorded.");
  }
  const thread = yield* sql<{
    readonly deleted_at: string | null;
    readonly archived_at: string | null;
  }>`
    SELECT deleted_at, archived_at FROM orchestration_v2_projection_threads
    WHERE thread_id = ${run.threadId}
  `;
  if (thread.length === 0 || thread[0]?.deleted_at != null) {
    return yield* finish("lost", null, "The run's thread was deleted.");
  }
  const [projected] = yield* sql<{
    readonly run_id: string;
    readonly status: string;
    readonly completed_at: string | null;
    readonly model: string | null;
    readonly root_node_id: string | null;
  }>`
    SELECT run_id, status, completed_at,
      json_extract(payload_json, '$.modelSelection.model') AS model,
      json_extract(payload_json, '$.rootNodeId') AS root_node_id
    FROM orchestration_v2_projection_runs
    WHERE thread_id = ${run.threadId}
      AND json_extract(payload_json, '$.userMessageId') = ${run.messageId}
    ORDER BY ordinal DESC LIMIT 1
  `;
  const engine = projected?.model ?? null;
  const sentText = Effect.map(
    sql<{ readonly text: string | null }>`
      SELECT json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages
      WHERE message_id = ${run.messageId}
    `,
    (rows) => rows[0]?.text ?? null,
  );
  if (projected?.status === "completed") {
    const [last] = yield* sql<{ readonly text: string | null }>`
      SELECT json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages
      WHERE run_id = ${projected.run_id} AND role = 'assistant'
      ORDER BY created_at DESC, message_id DESC LIMIT 1
    `;
    const text = last?.text ?? null;
    // Judge only a run whose own message asked: `done` may have been added after it fired.
    if (asksForDone(yield* sentText)) {
      const verdict = readDone(text);
      if (!verdict.done) {
        return yield* AutomationStore.finishRun({
          runId: run.id,
          status: "failed",
          endedAt: now,
          result: text,
          error: verdict.reason,
          engine,
        }).pipe(Effect.as("failed" as const));
      }
    }
    return yield* AutomationStore.finishRun({
      runId: run.id,
      status: "succeeded",
      endedAt: now,
      result: text,
      error: null,
      engine,
    }).pipe(Effect.as("succeeded" as const));
  }
  const ended = projected === undefined ? undefined : ENDED_FAILED[projected.status];
  if (projected !== undefined && ended !== undefined) {
    // A restart cut the turn short and Z3 carries it on in the same thread: follow that turn.
    // The outbox is read first: an effect that settles has already committed its run.
    const pendingContinuation = yield* sql<{ readonly status: string }>`
      SELECT status FROM orchestration_v2_effect_outbox
      WHERE effect_id = ${`effect:restart-continuation:${projected.run_id}`}
        AND status IN ('pending', 'running')
    `;
    const [continued] = yield* sql<{ readonly message_id: string | null }>`
      SELECT json_extract(payload_json, '$.userMessageId') AS message_id
      FROM orchestration_v2_projection_runs
      WHERE thread_id = ${run.threadId}
        AND json_extract(payload_json, '$.restartContinuationOfRunId') = ${projected.run_id}
      ORDER BY ordinal DESC LIMIT 1
    `;
    if (continued?.message_id != null) {
      yield* AutomationStore.followRun(run.id, run.messageId, continued.message_id);
      return "running" as const;
    }
    if (pendingContinuation.length > 0) {
      return pastTimeout
        ? yield* finish("expired", null, `Still running after ${timeoutMinutes} minutes.`)
        : ("running" as const);
    }
    // The root's own failure: a subagent's limit is not the run's.
    const [failure] =
      projected.status === "failed"
        ? yield* sql<{ readonly class: string | null; readonly message: string | null }>`
            SELECT json_extract(payload_json, '$.failure.class') AS class,
              json_extract(payload_json, '$.failure.message') AS message
            FROM orchestration_v2_projection_turn_items
            WHERE run_id = ${projected.run_id} AND type = 'error' AND status = 'failed'
              AND node_id IS ${projected.root_node_id}
            ORDER BY updated_at DESC, ordinal DESC LIMIT 1
          `
        : [];
    const label = failure?.class == null ? undefined : HAND_ON[failure.class];
    const left = engine ?? run.engine ?? "its engine";
    const why = label === undefined ? null : `${label}: ${(failure?.message ?? "").slice(0, 200)}`;
    const attempts =
      why === null ? run.fellBackFrom : [...run.fellBackFrom, { engine: left, reason: why }];
    const next = meta.engineFallback[run.fellBackFrom.length];
    const failureMessage = failure?.message ?? ended;
    let error =
      run.fellBackFrom.length === 0
        ? failureMessage
        : `Every engine failed: ${[
            ...attempts,
            ...(why === null ? [{ engine: left, reason: failure?.message ?? ended }] : []),
          ]
            .map((attempt) => `${attempt.engine} (${attempt.reason})`)
            .join("; ")}`;
    if (why !== null) {
      const [latest] = yield* sql<{
        readonly run_id: string;
        readonly message_id: string | null;
        readonly continues: string | null;
      }>`
        SELECT run_id, json_extract(payload_json, '$.userMessageId') AS message_id,
          json_extract(payload_json, '$.usageLimitContinuationOfRunId') AS continues
        FROM orchestration_v2_projection_runs WHERE thread_id = ${run.threadId}
        ORDER BY ordinal DESC LIMIT 1
      `;
      const movedOn = latest !== undefined && latest.run_id !== projected.run_id;
      // A limit continuation (an account switch, a resume) carries the run on in its thread.
      if (
        movedOn &&
        latest.message_id !== null &&
        (latest.continues === projected.run_id || latest.message_id.startsWith("limit-switch:"))
      ) {
        yield* AutomationStore.followRun(run.id, run.messageId, latest.message_id);
        return "running" as const;
      }
      const failedFor = Date.parse(now) - Date.parse(projected.completed_at ?? now);
      if (next === undefined || relaunch === null) {
        // Z3 may still switch accounts in this thread; it only does so within this window.
        if (
          accountSwitching &&
          failure?.class === "usage_limit" &&
          !pastTimeout &&
          failedFor < ACCOUNT_SWITCH_WINDOW_MS
        )
          return "running" as const;
      } else if (relaunch === "later") return "running" as const;
      // The task's own prompt, which a followed continuation's message is not.
      const [prompt] = yield* sql<{ readonly text: string | null }>`
        SELECT json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages
        WHERE thread_id = ${run.threadId} AND role = 'user'
          AND json_extract(payload_json, '$.scheduledTaskId') = ${run.taskId}
        ORDER BY created_at ASC, message_id ASC LIMIT 1
      `;
      const text = prompt?.text ?? null;
      // Someone else's turn in the thread took it over: nothing to hand on.
      if (
        next !== undefined &&
        relaunch !== null &&
        relaunch !== "later" &&
        text !== null &&
        !movedOn
      ) {
        const launched = yield* Effect.exit(
          relaunch({
            taskId: run.taskId,
            runId: run.id,
            attempt: attempts.length,
            engine: next,
            text,
            from: {
              threadId: run.threadId,
              runId: projected.run_id,
              archived: thread[0]?.archived_at != null,
            },
          }),
        );
        if (launched._tag === "Success") {
          const moved = yield* AutomationStore.fallBack({
            runId: run.id,
            fromMessageId: run.messageId,
            threadId: launched.value.threadId,
            messageId: launched.value.messageId,
            engine: next.model,
            attempts,
          });
          if (!moved) {
            yield* Effect.logWarning("zm automations: a run ended while it moved to a new engine", {
              runId: run.id,
              threadId: launched.value.threadId,
            });
          }
          return "running" as const;
        }
        yield* Effect.logWarning("zm automations: could not hand a run to its next engine", {
          runId: run.id,
          cause: launched.cause,
        });
        // A launch that fails now (a clone still running) may work on a later pass.
        const cause = Cause.squash(launched.cause);
        const refused = isRelaunchError(cause) && cause.final;
        if (!refused && !pastTimeout && failedFor <= PENDING_CAP_MINUTES * 60_000) {
          return "running" as const;
        }
        error = `${ended} Could not start ${next.model}: ${
          cause instanceof Error ? cause.message : String(cause)
        }`;
      }
    }
    return yield* AutomationStore.finishRun({
      runId: run.id,
      status: "failed",
      endedAt: now,
      result: null,
      error,
      engine,
    }).pipe(Effect.as("failed" as const));
  }
  if (
    timeoutMinutes !== null &&
    Date.parse(now) - Date.parse(run.startedAt) > timeoutMinutes * 60_000
  ) {
    return yield* finish("expired", null, `Still running after ${timeoutMinutes} minutes.`);
  }
  return "running" as const;
});
