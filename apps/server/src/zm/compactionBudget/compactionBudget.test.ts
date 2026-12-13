import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ClaudeSettings, ProviderInstanceConfig } from "@t3tools/contracts";
import {
  ZM_COMPACTION_SUPPORT,
  type ZmCompactionStatus,
} from "@t3tools/zm-client/compactionBudget";
import { zmThreadOverBudget } from "@t3tools/zm-client/threadTokens";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as Sqlite from "../../persistence/Sqlite.ts";
import { BUILT_IN_DRIVERS } from "../../provider/builtInDrivers.ts";
import { claudeOwnCompactionWindow } from "./status.ts";
import { readThreadTokens } from "./threadTokens.ts";

const decodeInstance = Schema.decodeUnknownSync(ProviderInstanceConfig);
const acceptsWindow = Schema.is(ClaudeSettings);
const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);

interface OwnWindowCase {
  readonly case: string;
  readonly host?: NodeJS.ProcessEnv;
  readonly instanceEnvironment?: ReadonlyArray<{ readonly name: string; readonly value: string }>;
  readonly userSettings?: string;
  readonly launchArgs?: string;
  readonly expected: ZmCompactionStatus;
}

const NOW = DateTime.makeUnsafe("2026-11-19T12:00:00.000Z");
const daysAgo = (days: number) =>
  DateTime.formatIso(DateTime.subtractDuration(NOW, Duration.days(days)));

const seedThreadTokens = Effect.fn("test.seedThreadTokens")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const thread = (id: string, updatedDaysAgo: number, extra: Record<string, string> = {}) =>
    sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
      thread_id: id,
      project_id: "project-1",
      title: id,
      default_provider: "claudeAgent",
      runtime_mode: "full-access",
      interaction_mode: "default",
      created_at: daysAgo(30),
      updated_at: daysAgo(updatedDaysAgo),
      payload_json: "{}",
      ...extra,
    })}`;
  const turn = (
    threadId: string,
    providerThreadId: string,
    ordinal: number,
    times: { readonly started: string; readonly completed: string | null },
    payload: Record<string, unknown>,
  ) =>
    sql`INSERT INTO orchestration_v2_projection_provider_turns ${sql.insert({
      provider_turn_id: `${providerThreadId}:${ordinal}`,
      thread_id: threadId,
      provider_thread_id: providerThreadId,
      node_id: `node:${threadId}`,
      ordinal,
      status: times.completed === null ? "running" : "completed",
      started_at: times.started,
      completed_at: times.completed,
      payload_json: JSON.stringify(payload),
    })}`;
  const spend = (input: number, output: number, other?: { input: number; output: number }) => ({
    usageScope: "main_agent",
    usageStatus: "complete",
    hasSubagents: false,
    inputTokens: input,
    outputTokens: output,
    ...(other ? { otherUsage: { inputTokens: other.input, outputTokens: other.output } } : {}),
  });
  yield* thread("live", 0, { active_provider_thread_id: "live-now" });
  // The provider it switched from reported later, so only the active-thread filter keeps it out.
  yield* turn(
    "live",
    "live-before",
    1,
    { started: daysAgo(3), completed: daysAgo(3) },
    {
      tokenUsage: { usedTokens: 900_000, updatedAt: daysAgo(0) },
      turnTokenUsage: spend(1_000, 100, { input: 10, output: 1 }),
    },
  );
  yield* turn(
    "live",
    "live-before",
    2,
    { started: daysAgo(10), completed: daysAgo(10) },
    { turnTokenUsage: spend(5_000_000, 0) },
  );
  yield* turn(
    "live",
    "live-now",
    1,
    { started: daysAgo(1), completed: daysAgo(1) },
    {
      tokenUsage: { usedTokens: 320_000, autoCompactThreshold: 267_000, updatedAt: daysAgo(1) },
      turnTokenUsage: spend(2_000, 200),
    },
  );
  yield* turn(
    "live",
    "live-now",
    2,
    { started: daysAgo(0), completed: null },
    { turnTokenUsage: { ...spend(50, 0), usageStatus: "partial" } },
  );
  yield* thread("archived", 0, { archived_at: daysAgo(0) });
  yield* turn(
    "archived",
    "archived-1",
    1,
    { started: daysAgo(1), completed: daysAgo(1) },
    { turnTokenUsage: spend(7, 7) },
  );
  yield* thread("idle", 10);
  yield* turn(
    "idle",
    "idle-1",
    1,
    { started: daysAgo(10), completed: daysAgo(10) },
    { tokenUsage: { usedTokens: 400_000, updatedAt: daysAgo(10) }, turnTokenUsage: spend(9, 9) },
  );
  yield* thread("renamed", 0);
});

describe("Mezze compaction budget", () => {
  it.effect("counts each recent thread's week of turns and its active context", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
      yield* seedThreadTokens();
      const { threads } = yield* readThreadTokens();
      assert.deepStrictEqual(threads, [
        {
          threadId: "live",
          weekTokens: 1_000 + 100 + 10 + 1 + 2_000 + 200 + 50,
          contextTokens: 320_000,
          compactsAtTokens: 267_000,
        },
      ]);
      assert.isTrue(zmThreadOverBudget(threads[0]!));
      assert.isFalse(zmThreadOverBudget({ contextTokens: 290_000 }));
      assert.isTrue(zmThreadOverBudget({ contextTokens: 310_000 }));
    }).pipe(Effect.provide(Sqlite.layerMemory)),
  );

  it("records a decision for every built-in provider, and only Claude takes the budget", () => {
    for (const driver of BUILT_IN_DRIVERS) {
      const support = ZM_COMPACTION_SUPPORT[driver.driverKind];
      assert.isDefined(support, `${driver.driverKind} has no compaction decision`);
      assert.equal(support?.supported, driver.driverKind === "claudeAgent", driver.driverKind);
    }
  });

  it("stores a window, off, or empty for the budget", () => {
    const settings = decodeClaudeSettings({});
    for (const [value, valid] of [
      ["", true],
      ["off", true],
      ["300000", true],
      ["1000000", true],
      ["on", false],
      ["50000", false],
      ["300k", false],
    ] as const) {
      assert.equal(acceptsWindow({ ...settings, autoCompactWindow: value }), valid, value);
    }
  });

  it.effect.each<OwnWindowCase>([
    { case: "nothing of the person's", expected: null },
    {
      case: "the server's variable",
      host: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "200000" },
      expected: {
        source: "serverEnvironment",
        where: "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
        tokens: 200_000,
      },
    },
    {
      case: "the instance's variable",
      instanceEnvironment: [{ name: "CLAUDE_CODE_AUTO_COMPACT_WINDOW", value: "250k" }],
      expected: { source: "instanceEnvironment", where: "CLAUDE_CODE_AUTO_COMPACT_WINDOW" },
    },
    {
      case: "the settings file's variable over the server's",
      host: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "200000" },
      userSettings: '{"env":{"CLAUDE_CODE_AUTO_COMPACT_WINDOW":"400000"}}',
      expected: { source: "claudeSettings", tokens: 400_000 },
    },
    {
      case: "the settings file's window",
      userSettings: '{"autoCompactWindow":500000}',
      expected: { source: "claudeSettings", tokens: 500_000 },
    },
    {
      case: "a window for one model",
      userSettings: '{"modelSettings":{"claude-opus-5-5":{"autoCompactWindow":"auto"}}}',
      expected: { source: "claudeSettings", models: ["claude-opus-5-5"] },
    },
    {
      case: "the instance's variable when the server has the same",
      host: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "200000" },
      instanceEnvironment: [{ name: "CLAUDE_CODE_AUTO_COMPACT_WINDOW", value: "200000" }],
      expected: {
        source: "instanceEnvironment",
        where: "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
        tokens: 200_000,
      },
    },
    {
      case: "a window in the launch arguments' --settings",
      launchArgs: `--settings '{"env":{"CLAUDE_CODE_AUTO_COMPACT_WINDOW":"350000"}}'`,
      expected: { source: "launchArgs", where: "--settings", tokens: 350_000 },
    },
    {
      case: "compaction turned off beside a window",
      host: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "200000" },
      userSettings: '{"autoCompactEnabled":false}',
      expected: { source: "disabled" },
    },
    {
      case: "--autocompact",
      launchArgs: "--chrome --autocompact 500k",
      expected: { source: "launchArgs", where: "--autocompact" },
    },
    {
      case: "compaction turned off",
      host: { DISABLE_AUTO_COMPACT: "1" },
      expected: { source: "disabled" },
    },
  ])("finds $case", ({ host, instanceEnvironment, userSettings, launchArgs, expected }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "z3-compaction-" });
      const settingsPath = path.join(home, "settings.json");
      if (userSettings !== undefined) yield* fileSystem.writeFileString(settingsPath, userSettings);
      const own = yield* claudeOwnCompactionWindow(
        decodeInstance({
          driver: "claudeAgent",
          ...(instanceEnvironment === undefined ? {} : { environment: instanceEnvironment }),
          config: { homePath: home, launchArgs: launchArgs ?? "" },
        }),
        host ?? {},
      );
      assert.deepEqual(
        own,
        expected?.source === "claudeSettings" || (expected?.source === "disabled" && userSettings)
          ? { ...expected, where: settingsPath }
          : expected,
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
