import { CommandId, RunId, ThreadId } from "@t3tools/contracts";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import { isAutoSettlementCandidate } from "../../orchestration-v2/ThreadSettlementService.ts";
import { whenClosingChecked } from "../settlementHold.ts";
import type * as AutomationStore from "./AutomationStore.ts";

/** A pull request that is open, or whose state is not known yet, still needs the user. */
const hasUnfinishedPullRequest = (thread: ProjectionStore.ProjectionSettlementCandidate) => {
  const links = visibleThreadPullRequests(thread.pullRequests ?? []);
  if (links.length > 0) {
    return links.some((link) => link.snapshot === null || link.snapshot.state === "open");
  }
  return thread.linkedPullRequest != null || thread.branchPullRequest != null;
};

/**
 * Whether a thread a scheduled run started may leave the sidebar's active list once the run
 * succeeded. `ownedByTask`: the thread's first message is the task's and no person wrote in it
 * after this run's message.
 */
const runThreadSettles = (input: {
  readonly thread: ProjectionStore.ProjectionSettlementCandidate;
  readonly ownedByTask: boolean;
  readonly nowMs: number;
}): boolean =>
  input.ownedByTask &&
  input.thread.status === "completed" &&
  isAutoSettlementCandidate(input.thread, input.nowMs) &&
  !hasUnfinishedPullRequest(input.thread);

/**
 * Settles the thread of a run that just succeeded through upstream's `thread.auto-settle`, which
 * yields to a person's settle, pin or opt-out. A later message into the thread unsettles it.
 */
export const settleRunThread = Effect.fn("zm.automations.settleRunThread")(
  function* (run: AutomationStore.StoredRun) {
    if (run.threadId === null) return;
    const threadId = ThreadId.make(run.threadId);
    const sql = yield* SqlClient.SqlClient;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const [finished] = yield* projections.getSettlementCandidates(threadId);
    if (finished === undefined) return;
    // A run that ended by asking its owner something holds; wait for that check to say.
    if (finished.latestRunId !== null)
      yield* whenClosingChecked(run.threadId, finished.latestRunId);
    const [thread] = yield* projections.getSettlementCandidates(threadId);
    if (thread === undefined) return;
    const [owner] = yield* sql<{
      readonly firstTaskId: string | null;
      readonly personWrote: number;
    }>`
      WITH queued AS (
        SELECT COALESCE((SELECT created_at FROM orchestration_v2_projection_messages
          WHERE message_id = ${run.messageId}), '') AS at
      )
      SELECT
        (SELECT json_extract(payload_json, '$.scheduledTaskId')
          FROM orchestration_v2_projection_messages
          WHERE thread_id = ${run.threadId} AND role = 'user'
          ORDER BY created_at ASC, message_id ASC LIMIT 1) AS "firstTaskId",
        EXISTS (SELECT 1 FROM orchestration_v2_projection_messages person, queued
          WHERE person.thread_id = ${run.threadId} AND person.role = 'user'
            AND json_extract(person.payload_json, '$.scheduledTaskId') IS NULL
            AND json_extract(person.payload_json, '$.createdBy') = 'user'
            -- A reply to an earlier run holds this one only if its turn outlasted this run's queueing.
            AND (person.created_at > queued.at OR EXISTS (
              SELECT 1 FROM orchestration_v2_projection_runs turn
              WHERE turn.thread_id = ${run.threadId}
                AND json_extract(turn.payload_json, '$.userMessageId') = person.message_id
                AND COALESCE(turn.completed_at, '~') > queued.at
            ))) AS "personWrote"
    `;
    const ownedByTask = owner?.firstTaskId === run.taskId && owner.personWrote === 0;
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    if (!runThreadSettles({ thread, ownedByTask, nowMs })) return;
    yield* orchestrator.dispatch({
      type: "thread.auto-settle",
      commandId: CommandId.make(`server:zm-automation-settle:${run.id}`),
      threadId,
      snapshotAt: thread.updatedAt,
    });
  },
  (effect, run) =>
    effect.pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("zm automations: left a finished run's thread in the list", {
            runId: run.id,
            cause: Cause.pretty(cause),
          }),
      ),
    ),
);

const RETRY_STOP_EVERY_MS = 5 * 60_000;
const STOP_EXPIRED_FOR_MS = 24 * 60 * 60_000;

/**
 * Interrupts the turn of an agent run that expired while still working, so it stops writing and
 * `concurrency: skip` never overlaps it. The command id is per run and per five minutes: a
 * replay is a no-op, and a turn the first interrupt missed is tried again.
 */
export const stopExpiredRunTurns = Effect.fn("zm.automations.stopExpiredRunTurns")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const now = yield* DateTime.now;
  const nowMs = DateTime.toEpochMillis(now);
  const since = DateTime.formatIso(DateTime.subtract(now, { milliseconds: STOP_EXPIRED_FOR_MS }));
  const attempt = Math.floor(nowMs / RETRY_STOP_EVERY_MS);
  const working = yield* sql<{
    readonly rowId: string;
    readonly threadId: string;
    readonly turnId: string;
  }>`
    SELECT a.run_id AS "rowId", a.thread_id AS "threadId", r.run_id AS "turnId"
    FROM zm_automation_runs a
    JOIN orchestration_v2_projection_runs r
      ON r.thread_id = a.thread_id
      AND json_extract(r.payload_json, '$.userMessageId') = a.message_id
    WHERE a.status = 'expired' AND a.ended_at > ${since}
      AND r.status IN ('starting', 'running', 'waiting')
  `;
  yield* Effect.forEach(
    working,
    (row) =>
      orchestrator
        .dispatch({
          type: "run.interrupt",
          commandId: CommandId.make(`server:zm-automation-timeout:${row.rowId}:${attempt}`),
          threadId: ThreadId.make(row.threadId),
          runId: RunId.make(row.turnId),
          reason: "The automation's timeout-minutes passed.",
        })
        .pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logWarning("zm automations: could not stop an expired run's turn", {
                runId: row.rowId,
                cause: Cause.pretty(cause),
              }),
          ),
        ),
    { discard: true },
  );
});
