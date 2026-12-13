import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { threadForNativeId } from "./ZmAskThreads.ts";

it.effect("finds the live thread whose provider thread has the native session id", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = "2026-11-05T00:00:00.000Z";
    const threads = [
      { id: "asker", deletedAt: null },
      { id: "other", deletedAt: null },
      { id: "deleted", deletedAt: at },
      { id: "made-in-dev", deletedAt: null, createdAt: "2026-11-08T00:00:00.000Z" },
    ];
    for (const thread of threads) {
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, deleted_at, payload_json
        ) VALUES (
          ${thread.id}, 'project-1', ${thread.id}, 'claudeAgent', 'full-access', 'default',
          ${thread.createdAt ?? at}, ${at}, ${thread.deletedAt}, '{}'
        )
      `;
    }
    const providerThreads = [
      { id: "pt-asker", threadId: "asker", nativeId: "sess-1", updatedAt: at },
      { id: "pt-other", threadId: "other", nativeId: "sess-2", updatedAt: at },
      // A deleted thread once held the same session; it must not win.
      { id: "pt-deleted", threadId: "deleted", nativeId: "sess-1", updatedAt: "2026-11-06" },
      { id: "pt-made-in-dev", threadId: "made-in-dev", nativeId: "sess-4", updatedAt: at },
    ];
    for (const row of providerThreads) {
      const payload = JSON.stringify({
        nativeThreadRef: { driver: "claudeAgent", nativeId: row.nativeId, strength: "strong" },
      });
      yield* sql`
        INSERT INTO orchestration_v2_projection_provider_threads (
          provider_thread_id, thread_id, provider, status, updated_at, payload_json
        ) VALUES (${row.id}, ${row.threadId}, 'claudeAgent', 'idle', ${row.updatedAt}, ${payload})
      `;
    }

    assert.deepStrictEqual(yield* threadForNativeId("sess-1"), {
      threadId: "asker",
      projectId: "project-1",
    });
    yield* sql`UPDATE orchestration_v2_projection_provider_threads SET payload_json = (SELECT payload_json FROM orchestration_v2_projection_provider_threads WHERE provider_thread_id = 'pt-asker') WHERE provider_thread_id = 'pt-other'`;
    assert.strictEqual(yield* threadForNativeId("sess-1"), undefined);
    assert.strictEqual(yield* threadForNativeId("sess-3"), undefined);
    // After a dev seed, a copied thread (created before it) takes no answers; a new one does.
    const seededAt = "2026-11-07T00:00:00.000Z";
    assert.strictEqual(yield* threadForNativeId("sess-1", seededAt), undefined);
    assert.deepStrictEqual(yield* threadForNativeId("sess-4", seededAt), {
      threadId: "made-in-dev",
      projectId: "project-1",
    });
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
