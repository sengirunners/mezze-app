/**
 * A window of the person's own on a Claude instance, for its settings card. It checks the sources
 * the adapter's window resolver checks, in its order, minus a project's `.claude` files (the card
 * names no project). The adapter still decides per session; this only reports.
 */
import { ClaudeSettings, type ProviderInstanceConfig } from "@t3tools/contracts";
import type { ZmCompactionStatus } from "@t3tools/zm-client/compactionBudget";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { readClaudeLaunchArgSettings } from "../../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import {
  mergeClaudeProcessEnvironment,
  resolveClaudeHomePath,
} from "../../provider/Drivers/ClaudeHome.ts";
import { CLAUDE_AUTO_COMPACT_WINDOW_ENV, hasAutocompactLaunchArg } from "./claudeCompaction.ts";

const decodeClaudeSettings = Schema.decodeUnknownEffect(ClaudeSettings);

const CompactSettings = Schema.Struct({
  env: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  autoCompactWindow: Schema.optionalKey(Schema.Unknown),
  autoCompactEnabled: Schema.optionalKey(Schema.Unknown),
  modelSettings: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});
type CompactSettings = typeof CompactSettings.Type;
const decodeCompactSettingsFile = Schema.decodeUnknownOption(
  Schema.fromJsonString(CompactSettings),
);
const decodeCompactSettings = Schema.decodeUnknownOption(CompactSettings);

const DISABLE_NAMES = ["DISABLE_AUTO_COMPACT", "DISABLE_COMPACT"];
// Claude Code's isEnvTruthy.
const truthy = (value: unknown) =>
  typeof value === "string" && ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
const tokensOf = (value: unknown): { readonly tokens?: number } => {
  const tokens = typeof value === "number" ? value : Number(value);
  return Number.isSafeInteger(tokens) && tokens > 0 ? { tokens } : {};
};
const modelsWithWindow = (settings: CompactSettings | undefined) =>
  Object.entries(settings?.modelSettings ?? {})
    .filter(
      ([, entry]) => typeof entry === "object" && entry !== null && "autoCompactWindow" in entry,
    )
    .map(([model]) => model);

export const claudeOwnCompactionWindow = Effect.fn("zm.compaction.claudeOwnWindow")(function* (
  instance: ProviderInstanceConfig,
  hostEnvironment: NodeJS.ProcessEnv,
): Effect.fn.Return<ZmCompactionStatus, Schema.SchemaError, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* decodeClaudeSettings(instance.config ?? {});
  const environment = yield* mergeClaudeProcessEnvironment(
    config,
    instance.environment,
    hostEnvironment,
  );
  const settingsPath = path.join(
    yield* resolveClaudeHomePath(config, environment),
    "settings.json",
  );
  const file = Option.getOrUndefined(
    decodeCompactSettingsFile(
      yield* fileSystem.readFileString(settingsPath).pipe(Effect.orElseSucceed(() => "")),
    ),
  );
  // A launch argument's --settings is read like the adapter reads it; a bad one fails the session.
  const launch = Option.getOrUndefined(
    decodeCompactSettings(
      yield* readClaudeLaunchArgSettings({ settings: config, cwd: null, fileSystem, path }).pipe(
        Effect.orElseSucceed(() => undefined),
      ),
    ),
  );
  // Settings `env` beats the process's, --settings beats the file, and variables beat keys.
  const variable = (name: string) => launch?.env?.[name] ?? file?.env?.[name] ?? environment[name];

  if (DISABLE_NAMES.some((name) => truthy(variable(name)))) {
    return { source: "disabled" } satisfies ZmCompactionStatus;
  }
  const enabled = launch?.autoCompactEnabled ?? file?.autoCompactEnabled;
  if (enabled === false) {
    return {
      source: "disabled",
      where: launch?.autoCompactEnabled === false ? "--settings" : settingsPath,
    } satisfies ZmCompactionStatus;
  }
  const window = variable(CLAUDE_AUTO_COMPACT_WINDOW_ENV);
  if (window !== undefined) {
    const inSettings = launch?.env?.[CLAUDE_AUTO_COMPACT_WINDOW_ENV] !== undefined;
    const inFile = !inSettings && file?.env?.[CLAUDE_AUTO_COMPACT_WINDOW_ENV] !== undefined;
    const fromInstance = instance.environment?.some(
      (entry) => entry.name === CLAUDE_AUTO_COMPACT_WINDOW_ENV,
    );
    return {
      source: inSettings
        ? "launchArgs"
        : inFile
          ? "claudeSettings"
          : fromInstance
            ? "instanceEnvironment"
            : "serverEnvironment",
      where: inSettings ? "--settings" : inFile ? settingsPath : CLAUDE_AUTO_COMPACT_WINDOW_ENV,
      ...tokensOf(window),
    } satisfies ZmCompactionStatus;
  }
  if (hasAutocompactLaunchArg(config.launchArgs)) {
    return { source: "launchArgs", where: "--autocompact" } satisfies ZmCompactionStatus;
  }
  for (const [settings, source, where] of [
    [launch, "launchArgs", "--settings"],
    [file, "claudeSettings", settingsPath],
  ] as const) {
    if (settings?.autoCompactWindow !== undefined) {
      return {
        source,
        where,
        ...tokensOf(settings.autoCompactWindow),
      } satisfies ZmCompactionStatus;
    }
    const models = modelsWithWindow(settings);
    if (models.length > 0) return { source, where, models } satisfies ZmCompactionStatus;
  }
  return null satisfies ZmCompactionStatus;
});
