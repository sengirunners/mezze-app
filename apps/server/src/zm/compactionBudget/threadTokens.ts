import {
  ZM_THREAD_TOKENS_WINDOW_DAYS,
  type ZmThreadTokens,
  type ZmThreadTokensList,
} from "@t3tools/zm-client/threadTokens";
import { ZmError } from "@t3tools/zm-client/schema";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const ContextReport = Schema.fromJsonString(
  Schema.Struct({
    usedTokens: Schema.Number,
    autoCompactThreshold: Schema.optional(Schema.Number),
  }),
);
const decodeContextReport = Schema.decodeUnknownOption(ContextReport);

/**
 * Each thread's context and its last seven days of turn spend (`zm.threadTokens`). Thread
 * `updated_at` moves with every run event, so it bounds the threads to read; each thread's turns
 * come through the provider turns' thread index, never a scan of the message tables.
 */
export const readThreadTokens = Effect.fn("zm.threadTokens.read")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const now = yield* DateTime.now;
  const since = DateTime.formatIso(
    DateTime.subtractDuration(now, Duration.days(ZM_THREAD_TOKENS_WINDOW_DAYS)),
  );
  const rows = yield* sql<{
    readonly thread_id: string;
    readonly week_tokens: number;
    readonly context_json: string | null;
  }>`
    SELECT thread.thread_id AS thread_id,
      (
        SELECT COALESCE(SUM(
          COALESCE(json_extract(turn.payload_json, '$.turnTokenUsage.inputTokens'), 0)
          + COALESCE(json_extract(turn.payload_json, '$.turnTokenUsage.outputTokens'), 0)
          + COALESCE(json_extract(turn.payload_json, '$.turnTokenUsage.otherUsage.inputTokens'), 0)
          + COALESCE(json_extract(turn.payload_json, '$.turnTokenUsage.otherUsage.outputTokens'), 0)
        ), 0)
        FROM orchestration_v2_projection_provider_turns AS turn
        WHERE turn.thread_id = thread.thread_id
          AND COALESCE(turn.completed_at, turn.started_at) >= ${since}
      ) AS week_tokens,
      (
        SELECT json_extract(turn.payload_json, '$.tokenUsage')
        FROM orchestration_v2_projection_provider_turns AS turn
        WHERE turn.thread_id = thread.thread_id
          AND json_extract(turn.payload_json, '$.tokenUsage') IS NOT NULL
          AND (
            thread.active_provider_thread_id IS NULL
            OR turn.provider_thread_id = thread.active_provider_thread_id
          )
        ORDER BY json_extract(turn.payload_json, '$.tokenUsage.updatedAt') DESC, turn.ordinal DESC
        LIMIT 1
      ) AS context_json
    FROM orchestration_v2_projection_threads AS thread
    WHERE thread.deleted_at IS NULL
      AND thread.archived_at IS NULL
      AND thread.updated_at >= ${since}
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.mapError(
      (cause) =>
        new ZmError({
          reason: "command_failed",
          message: `Cannot read this server's thread token counts: ${cause.message}`,
        }),
    ),
  );
  const threads: ZmThreadTokens[] = [];
  for (const row of rows) {
    const context = Option.getOrUndefined(decodeContextReport(row.context_json));
    if (context === undefined && row.week_tokens === 0) continue;
    threads.push({
      threadId: row.thread_id,
      weekTokens: row.week_tokens,
      ...(context === undefined ? {} : { contextTokens: context.usedTokens }),
      ...(context?.autoCompactThreshold === undefined
        ? {}
        : { compactsAtTokens: context.autoCompactThreshold }),
    });
  }
  return { threads } satisfies ZmThreadTokensList;
});
