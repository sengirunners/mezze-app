import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { defaultInstanceIdForDriver, ProviderDriverKind } from "@t3tools/contracts";
import type { ZmUsageSession } from "@t3tools/zm-client/usage";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { ensureTables } from "../automations/AutomationStore.ts";
import { makeSessionTranscripts } from "./sessionTranscripts.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { CLAUDE_DRIVER, CODEX_DRIVER, usageAllowedFor } from "./usageAccess.ts";
import { standingRuns } from "./ZmUsage.ts";

const OPENCODE_DRIVER = ProviderDriverKind.make("opencode");
const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const lines = (records: readonly unknown[]) =>
  records.map((record) => json(record)).join("\n") + "\n";

const claudeMessage = (id: number, outputTokens: number, timestamp = "2026-11-04T10:00:00Z") => ({
  type: "assistant",
  timestamp,
  requestId: `req_${id}`,
  sessionId: "ignored-by-lookup",
  message: {
    id: `msg_${id}`,
    model: "claude-opus-5-5",
    usage: { input_tokens: 10, output_tokens: outputTokens },
  },
});

const CLAUDE_ID = "11111111-1111-4111-8111-111111111111";
const CODEX_ID = "22222222-2222-4222-8222-222222222222";

const session = (overrides: Partial<ZmUsageSession>): ZmUsageSession => ({
  id: "s",
  machine: "mac",
  agent: "claude",
  state: "ended",
  started: "2026-11-04T09:00:00Z",
  ...overrides,
});

it.live("reads a session's own transcripts by runtime id: resumed copies once, subagents too", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "zm-usage-test-" });
    const claude = path.join(home, "claude");
    const codex = path.join(home, "codex");
    const first = path.join(claude, "projects", "-repo-a");
    const resumed = path.join(claude, "projects", "-repo-b");
    yield* fs.makeDirectory(path.join(first, CLAUDE_ID, "subagents"), { recursive: true });
    yield* fs.makeDirectory(resumed, { recursive: true });
    yield* fs.writeFileString(
      path.join(first, `${CLAUDE_ID}.jsonl`),
      lines([claudeMessage(1, 5), claudeMessage(2, 7)]),
    );
    // A resumed session copies message 2 into its new file.
    yield* fs.writeFileString(
      path.join(resumed, `${CLAUDE_ID}.jsonl`),
      lines([claudeMessage(2, 7), claudeMessage(3, 11)]),
    );
    yield* fs.writeFileString(
      path.join(first, CLAUDE_ID, "subagents", "agent-x.jsonl"),
      lines([claudeMessage(4, 13)]),
    );
    // Another session's transcript is never read.
    yield* fs.writeFileString(path.join(first, "other.jsonl"), lines([claudeMessage(9, 1000)]));
    const day = path.join(codex, "sessions", "2026", "11", "04");
    yield* fs.makeDirectory(day, { recursive: true });
    yield* fs.writeFileString(
      path.join(day, `rollout-2026-11-04T09-00-00-${CODEX_ID}.jsonl`),
      lines([
        { type: "session_meta", payload: { id: CODEX_ID } },
        { type: "turn_context", payload: { model: "gpt-6-astra" } },
        {
          type: "event_msg",
          timestamp: "2026-11-04T09:30:00Z",
          payload: {
            type: "token_count",
            info: { last_token_usage: { input_tokens: 20, output_tokens: 3 } },
          },
        },
      ]),
    );

    const sessions = [
      session({ id: "c1", runtime_id: CLAUDE_ID }),
      session({ id: "x1", agent: "codex", runtime_id: CODEX_ID }),
      session({ id: "elsewhere", runtime_id: "33333333-3333-4333-8333-333333333333" }),
    ];
    const since = Date.parse("2026-11-01T00:00:00Z");
    const transcripts = yield* makeSessionTranscripts({ claude, codex }, () =>
      Effect.succeed(true),
    );
    const result = yield* transcripts.read(sessions, since);

    const outputs = (id: string) => result.get(`mac/${id}`)?.map((record) => record.totals.output);
    assert.deepStrictEqual(
      outputs("c1")?.toSorted((a, b) => a - b),
      [5, 7, 11, 13],
    );
    assert.deepStrictEqual(outputs("x1"), [3]);
    assert.isFalse(result.has("mac/elsewhere"));

    // Without Codex's Usage access its transcript stays closed; Claude's still reads.
    const claudeOnly = yield* makeSessionTranscripts({ claude, codex }, (driver) =>
      Effect.succeed(driver === CLAUDE_DRIVER),
    );
    const gated = yield* claudeOnly.read(sessions, since);
    assert.deepStrictEqual([...gated.keys()], ["mac/c1"]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("joins standing-task runs on the automation run rows, owner from the task's file", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* ensureTables();
    const at = "2026-11-05T00:00:00.000Z";
    yield* sql`
      INSERT INTO scheduled_tasks (
        task_id, title, prompt, enabled, schedule_json, project_id, thread_id,
        workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
        created_by, creation_source, created_at, updated_at, last_run_status, run_count
      ) VALUES (
        'task-1', 'Lane supervisor', 'check the lanes', 1, '{}', 'project-1', NULL,
        '{}', '{}', 'full-access', 'default', 'agent', 'mcp', ${at}, ${at}, 'idle', 1
      )
    `;
    yield* sql`
      INSERT INTO zm_automation_meta (task_id, meta_json) VALUES ('task-1', ${json({ owner: "bea" })})
    `;
    const runs = [
      {
        run: "run:task-1:a",
        thread: "scheduled",
        providerThread: "pt-1",
        nativeId: "sess-standing",
      },
      // A report row has no thread; it never matches a session.
      { run: "run:task-1:b", thread: null, providerThread: "pt-2", nativeId: "sess-chat" },
    ];
    for (const row of runs) {
      yield* sql`
        INSERT INTO zm_automation_runs (run_id, task_id, trigger, status, started_at, thread_id, created_by)
        VALUES (${row.run}, 'task-1', 'schedule', 'succeeded', ${at}, ${row.thread}, 'agent')
      `;
      const payload = json({ nativeThreadRef: { driver: "claudeAgent", nativeId: row.nativeId } });
      yield* sql`
        INSERT INTO orchestration_v2_projection_provider_threads (
          provider_thread_id, thread_id, provider, status, updated_at, payload_json
        ) VALUES (${row.providerThread}, ${row.thread ?? "chat"}, 'claudeAgent', 'idle', ${at}, ${payload})
      `;
    }

    const found = yield* standingRuns(["sess-standing", "sess-chat", "sess-unknown"]);
    assert.deepStrictEqual(
      [...found],
      [["sess-standing", { taskTitle: "Lane supervisor", owner: "bea" }]],
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("Usage access is open only for an agent that is allowed and turned on", () =>
  Effect.gen(function* () {
    const allowed = usageAllowedFor(yield* ServerSettings.ServerSettingsService);
    assert.deepStrictEqual(
      [
        yield* allowed(CLAUDE_DRIVER),
        yield* allowed(CODEX_DRIVER),
        yield* allowed(OPENCODE_DRIVER),
      ],
      [true, false, false],
    );
  }).pipe(
    Effect.provide(
      ServerSettings.layerTest({
        providerInstances: {
          [defaultInstanceIdForDriver(CLAUDE_DRIVER)]: {
            driver: CLAUDE_DRIVER,
            usageAccess: "allowed",
          },
          // Unasked is no; so is an allowed agent that is turned off.
          [defaultInstanceIdForDriver(CODEX_DRIVER)]: { driver: CODEX_DRIVER },
          [defaultInstanceIdForDriver(OPENCODE_DRIVER)]: {
            driver: OPENCODE_DRIVER,
            usageAccess: "allowed",
            enabled: false,
          },
        },
      }),
    ),
  ),
);
