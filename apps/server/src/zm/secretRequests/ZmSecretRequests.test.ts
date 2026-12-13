import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { listPendingSecretRequests } from "./ZmSecretRequests.ts";

const at = "2026-11-16T09:00:00.000Z";

const insertThread = (threadId: string, deletedAt: string | null = null) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, deleted_at, payload_json
      ) VALUES (
        ${threadId}, ${`project-${threadId}`}, ${`Chat ${threadId}`}, 'claudeAgent', 'full-access',
        'default', ${at}, ${at}, ${deletedAt}, '{}'
      )
    `;
  });

const insertRun = (threadId: string, runId: string, ordinal: number, status: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO orchestration_v2_projection_runs (
        run_id, thread_id, ordinal, provider, status, requested_at, payload_json
      ) VALUES (${runId}, ${threadId}, ${ordinal}, 'claudeAgent', ${status}, ${at}, '{}')
    `;
  });

const insertItem = (input: {
  readonly id: string;
  readonly threadId: string;
  readonly runId: string;
  readonly type: "secret_request" | "link_request";
  readonly status: "waiting" | "completed";
  readonly startedAt: string;
  readonly extra?: Record<string, unknown>;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const payload = JSON.stringify({
      id: input.id,
      threadId: input.threadId,
      runId: input.runId,
      nodeId: `node:${input.runId}:root`,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: input.status,
      title: null,
      startedAt: input.startedAt,
      completedAt: null,
      updatedAt: input.startedAt,
      type: input.type,
      ...(input.type === "secret_request"
        ? {
            label: "Stripe live key",
            reason: "To charge the test order",
            secretStatus: input.status === "waiting" ? "pending" : "saved",
          }
        : { label: "Link the build Mac", reason: "To run iOS builds", linkStatus: "pending" }),
      ...input.extra,
    });
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items (
        turn_item_id, thread_id, run_id, node_id, ordinal, type, status, updated_at, payload_json
      ) VALUES (
        ${input.id}, ${input.threadId}, ${input.runId}, ${`node:${input.runId}:root`}, 1,
        ${input.type}, ${input.status}, ${input.startedAt}, ${payload}
      )
    `;
  });

it.effect("lists every waiting secret request across threads, and only while its run is live", () =>
  Effect.gen(function* () {
    // Two threads each wait on a secret in a live run.
    yield* insertThread("a");
    yield* insertRun("a", "run-a", 1, "running");
    yield* insertItem({
      id: "secret-a",
      threadId: "a",
      runId: "run-a",
      type: "secret_request",
      status: "waiting",
      startedAt: "2026-11-16T08:00:00.000Z",
    });
    yield* insertThread("b");
    yield* insertRun("b", "run-b", 1, "waiting");
    yield* insertItem({
      id: "secret-b",
      threadId: "b",
      runId: "run-b",
      type: "secret_request",
      status: "waiting",
      startedAt: "2026-11-16T08:30:00.000Z",
      extra: { url: "https://dashboard.stripe.com/apikeys", delivery: "file" },
    });
    // A waiting link card is not a secret.
    yield* insertItem({
      id: "link-b",
      threadId: "b",
      runId: "run-b",
      type: "link_request",
      status: "waiting",
      startedAt: "2026-11-16T08:40:00.000Z",
    });
    // Its run ended without settling the card: no agent waits on it any more.
    yield* insertThread("c");
    yield* insertRun("c", "run-c", 1, "completed");
    yield* insertItem({
      id: "secret-c",
      threadId: "c",
      runId: "run-c",
      type: "secret_request",
      status: "waiting",
      startedAt: "2026-11-16T08:50:00.000Z",
    });
    // Already answered.
    yield* insertRun("a", "run-a2", 2, "running");
    yield* insertItem({
      id: "secret-a2",
      threadId: "a",
      runId: "run-a2",
      type: "secret_request",
      status: "completed",
      startedAt: "2026-11-16T08:55:00.000Z",
    });
    // The thread was deleted.
    yield* insertThread("d", at);
    yield* insertRun("d", "run-d", 1, "running");
    yield* insertItem({
      id: "secret-d",
      threadId: "d",
      runId: "run-d",
      type: "secret_request",
      status: "waiting",
      startedAt: "2026-11-16T08:58:00.000Z",
    });

    // A queued run has not started, so nothing in it waits yet.
    yield* insertThread("e");
    yield* insertRun("e", "run-e", 1, "queued");
    yield* insertItem({
      id: "secret-e",
      threadId: "e",
      runId: "run-e",
      type: "secret_request",
      status: "waiting",
      startedAt: "2026-11-16T08:59:00.000Z",
    });
    // An unreadable row is skipped; the others still show.
    yield* insertRun("c", "run-c2", 2, "running");
    yield* insertItem({
      id: "secret-c2",
      threadId: "c",
      runId: "run-c2",
      type: "secret_request",
      status: "waiting",
      startedAt: "2026-11-16T08:59:30.000Z",
      extra: { label: "" },
    });

    const { requests } = yield* listPendingSecretRequests();
    assert.deepStrictEqual(requests, [
      {
        threadId: "b",
        turnItemId: "secret-b",
        projectId: "project-b",
        threadTitle: "Chat b",
        label: "Stripe live key",
        reason: "To charge the test order",
        url: "https://dashboard.stripe.com/apikeys",
        delivery: "file",
        askedAt: "2026-11-16T08:30:00.000Z",
      },
      {
        threadId: "a",
        turnItemId: "secret-a",
        projectId: "project-a",
        threadTitle: "Chat a",
        label: "Stripe live key",
        reason: "To charge the test order",
        askedAt: "2026-11-16T08:00:00.000Z",
      },
    ]);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
