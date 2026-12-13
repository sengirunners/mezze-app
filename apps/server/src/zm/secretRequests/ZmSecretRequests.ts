import { OrchestrationV2TurnItemJson } from "@t3tools/contracts";
import type { ZmSecretRequest, ZmSecretRequestList } from "@t3tools/zm-client/secretRequests";
import { ZmError } from "@t3tools/zm-client/schema";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const decodeItem = Schema.decodeUnknownEffect(Schema.fromJsonString(OrchestrationV2TurnItemJson));

/**
 * Every secret card an agent still waits on, across this machine's threads. Mirrors the thread
 * shell's rule (ProjectionStore's pending secret query): a waiting card counts only while its run
 * is live. The run status list repeats the live-run partial index's own list word for word (a
 * shorter list scans every run), and CROSS JOIN keeps live runs outermost, never item history.
 */
export const listPendingSecretRequests = Effect.fn("zm.secretRequests.listPending")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly projectId: string;
    readonly threadTitle: string;
    readonly turnItemId: string;
    readonly payload: string;
  }>`
    SELECT secret.turn_item_id AS "turnItemId", t.project_id AS "projectId",
      t.title AS "threadTitle", secret.payload_json AS "payload"
    FROM orchestration_v2_projection_runs r
    CROSS JOIN orchestration_v2_projection_turn_items secret
      ON secret.thread_id = r.thread_id AND secret.run_id = r.run_id
    JOIN orchestration_v2_projection_threads t ON t.thread_id = r.thread_id
    WHERE r.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
      AND r.status != 'queued'
      AND secret.status = 'waiting' AND secret.type = 'secret_request'
      AND t.deleted_at IS NULL
    ORDER BY secret.updated_at DESC, secret.turn_item_id DESC
  `.pipe(
    Effect.mapError(
      (cause) =>
        new ZmError({
          reason: "command_failed",
          message: `Could not read secret requests: ${cause.message}`,
        }),
    ),
  );
  const requests: Array<ZmSecretRequest> = [];
  for (const row of rows) {
    // One unreadable row must not hide the others; it shows again once the projection is fixed.
    const item = yield* decodeItem(row.payload).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("zm.secretRequests: unreadable secret request", {
          turnItemId: row.turnItemId,
          cause: cause.message,
        }),
      ),
      Effect.option,
    );
    if (item._tag === "None" || item.value.type !== "secret_request") continue;
    const secret = item.value;
    requests.push({
      threadId: secret.threadId,
      turnItemId: secret.id,
      projectId: row.projectId,
      threadTitle: row.threadTitle,
      label: secret.label,
      reason: secret.reason,
      ...(secret.url === undefined ? {} : { url: secret.url }),
      ...(secret.placeholder === undefined ? {} : { placeholder: secret.placeholder }),
      ...(secret.delivery === undefined ? {} : { delivery: secret.delivery }),
      askedAt: DateTime.formatIso(secret.startedAt ?? secret.updatedAt),
    });
  }
  return { requests } satisfies ZmSecretRequestList;
});
