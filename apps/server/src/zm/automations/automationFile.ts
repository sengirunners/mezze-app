/**
 * A Z3 automation as one Markdown file: YAML frontmatter on GitHub Agentic Workflows' field
 * names, the prompt as the body. The database stays the store; this is how people and agents
 * edit a task. Reading maps the file onto an upstream task plus the brick's meta; writing does
 * the reverse, so a file written here reads back to the same task.
 */
import {
  isWebhookDedupeTemplate,
  type ModelSelection,
  ModelSelection as ModelSelectionSchema,
  type ScheduledTask,
  scheduledTaskThreadMode,
  ScheduledTaskThreadMode,
  type ScheduledTaskUpsertInput,
  ScheduledTaskUpsertInput as ScheduledTaskUpsertInputSchema,
} from "@t3tools/contracts";
import {
  AUTOMATION_PRESETS,
  type AutomationPreset,
  findAutomationPreset,
} from "@t3tools/zm-client/automationPresets";
import type { AutomationSetting } from "@t3tools/zm-client/automationRecords";
import { DESK_SLUG, ZM_PROJECT_SLUG } from "@t3tools/zm-client/automations";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Yaml from "yaml";

import type { AutomationMeta } from "./AutomationStore.ts";
import { readSafeOutputs } from "./safeOutputs.ts";
import { misplacesScope } from "./scope.ts";
import { compileSchedule, describeSchedule, parseDuration, parseOnce } from "./schedule.ts";
import { zmCloudTarget } from "./zmTarget.ts";

/** `on: { manual: true }` alone: a one-time run no calendar reaches, so only Run now fires it. */
const MANUAL_RUN_AT = "9999-12-31T23:59:00Z";

/** Upstream needs a model on every task; one that starts no agent gets this. */
const NO_ENGINE = { instanceId: "none", model: "none" };

/** Codex credits are scarce: an agent file that names no engine runs Claude Sonnet, never Codex. */
const DEFAULT_ENGINE = { instanceId: "claudeAgent", model: "claude-sonnet-5-5" };

export type AutomationFields = Omit<
  ScheduledTaskUpsertInput,
  "id" | "requireExisting" | "commandId" | "createdBy" | "creationSource"
>;

export type ReadResult =
  | { readonly ok: true; readonly input: AutomationFields; readonly meta: AutomationMeta }
  | { readonly ok: false; readonly error: string };

export interface ReadContext {
  readonly existing: ScheduledTask | null;
  /** For a new task whose file names none, such as the calling agent's own. */
  readonly defaults?: Pick<ScheduledTask, "projectId"> | undefined;
  readonly localZone: string;
  readonly nowMs: number;
  /** The names `target: cloud:<name>` may use (CloudRuns `cloudNames`). */
  readonly cloudNames: ReadonlyArray<string>;
}

const KNOWN_KEYS = new Set([
  "name",
  "description",
  "labels",
  "family",
  "desk",
  "share",
  "team",
  "on",
  "action",
  "run",
  "settings",
  "engine",
  "engine-fallback",
  "skills",
  "done",
  "target",
  "timeout-minutes",
  "concurrency",
  "catch-up",
  "safe-outputs",
  "owner",
  "signal",
  "digest",
  "approve",
  "scope",
  "enabled",
  "project",
  "thread",
  "thread-mode",
  "workspace",
  "runtime-mode",
  "interaction-mode",
]);
const ON_KEYS = new Set(["schedule", "webhook", "manual"]);
const WEBHOOK_KEYS = new Set([
  "preset",
  "session-key",
  "signature",
  "filters",
  "dedupe",
  "max-delivery-age-minutes",
]);

/** Dedupe keys as the file spells them, against the task's. */
const DEDUPE_KEYS = [
  ["replay-key", "replayKey"],
  ["coalesce-key", "coalesceKey"],
  ["coalesce-window-seconds", "coalesceWindowSeconds"],
] as const;

/** Compares plain data whatever its key order. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    isRecord(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );
const same = (left: unknown, right: unknown) => canonical(left) === canonical(right);

const FRONTMATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

class FileError extends Schema.TaggedError<FileError>()("FileError", { message: Schema.String }) {}
const isFileError = Schema.is(FileError);
const bad = (message: string): never => {
  throw new FileError({ message });
};

const optionalString = (value: unknown, key: string): string | null => {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" && typeof value !== "number")
    return bad(`\`${key}\` must be text.`);
  const text = String(value).trim();
  return text.length === 0 ? null : text;
};

/** A bead id (`harbor-921e5.4`, `bd:zm-yrms`) without its `bd:`, or null for anything else. */
export const beadId = (text: string | null): string | null => {
  const id = text?.trim().replace(/^bd:/, "") ?? "";
  return /^[a-z][a-z0-9]*-[a-z0-9]+(\.[a-z0-9]+)*$/.test(id) ? id : null;
};

const stringList = (value: unknown, key: string): string[] => {
  if (value === undefined || value === null) return [];
  const list = typeof value === "string" ? [value] : value;
  if (!Array.isArray(list) || list.some((item) => typeof item !== "string")) {
    return bad(`\`${key}\` must be a list of text.`);
  }
  return list.map((item: string) => item.trim()).filter((item) => item.length > 0);
};

const pick = (record: Record<string, unknown>, keys: ReadonlySet<string>) => {
  const known: Record<string, unknown> = {};
  const other: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) (keys.has(key) ? known : other)[key] = value;
  return { known, other };
};

/** Runs one digest reads at most, so `<N> runs` stops there. */
export const DIGEST_RUNS_MAX = 50;

/** `digest.every`: `<N> runs` or `<N>d`. */
export const parseDigestEvery = (
  text: string,
): { readonly runs: number } | { readonly days: number } | null => {
  const runs = /^(\d+) runs?$/.exec(text.trim());
  const count = Number(runs?.[1]);
  if (runs !== null && count >= 1 && count <= DIGEST_RUNS_MAX) return { runs: count };
  const days = /^(\d+)d$/.exec(text.trim());
  if (days !== null && Number(days[1]) >= 1) return { days: Number(days[1]) };
  return null;
};

const readDigest = (value: unknown): string | null => {
  if (value === undefined || value === null) return null;
  const every = isRecord(value) ? value.every : undefined;
  if (typeof every !== "string" || parseDigestEvery(every) === null) {
    return bad(
      `\`digest\` must be \`{every: <N> runs}\` (up to ${DIGEST_RUNS_MAX}) or \`{every: <N>d}\`.`,
    );
  }
  return every.trim();
};

/** The longest `catch-up`: a week, past which every slot of a weekly job has come round again. */
const CATCH_UP_MAX_MS = 7 * 86_400_000;

/** `catch-up`: how late a missed time-of-day firing may still run once, as written. */
const readCatchUp = (value: unknown): string | null => {
  if (value === undefined || value === null) return null;
  const text = typeof value === "string" ? value.trim() : "";
  const ms = parseDuration(text);
  if (ms === undefined || ms < 60_000 || ms > CATCH_UP_MAX_MS) {
    return bad("`catch-up` must be a duration from 1m to 7d, such as `12h`.");
  }
  return text;
};

const scheduleText = (spec: unknown): string => {
  if (typeof spec === "string") return spec.trim();
  const entry = Array.isArray(spec) && spec.length === 1 ? spec[0] : spec;
  if (isRecord(entry) && typeof entry.cron === "string") {
    const zone = entry.timezone ?? entry.timeZone;
    return typeof zone === "string" ? `${entry.cron.trim()} ${zone.trim()}` : entry.cron.trim();
  }
  return bad(
    "`on.schedule` must be text such as `daily around 05:00 UTC`, or `{ cron, timezone }`.",
  );
};

/**
 * `on.webhook`. A `preset` fills the fields the file leaves out; the file's `signature` and
 * `dedupe` keys replace the preset's one by one, its `filters` add to the preset's, and
 * `signature: null` or `session-key: null` drop the preset's.
 */
const readWebhook = (value: unknown) => {
  const block = value === true || value === null ? {} : value;
  if (!isRecord(block)) return bad("`on.webhook` must be a map or `true`.");
  const { known, other } = pick(block, WEBHOOK_KEYS);
  const presetId = optionalString(known.preset, "on.webhook.preset");
  const preset: AutomationPreset | null =
    presetId === null
      ? null
      : (findAutomationPreset(presetId) ??
        bad(
          `Unknown preset \`${presetId}\`; use ${AUTOMATION_PRESETS.map((item) => item.id).join(", ")}.`,
        ));
  const signature = known.signature;
  let upsertSignature: unknown;
  if (signature === null || (signature === undefined && (preset?.signature ?? null) === null)) {
    upsertSignature = null;
  } else if (signature !== undefined && !isRecord(signature)) {
    return bad("`on.webhook.signature` must be a map.");
  } else {
    const given = signature ?? {};
    if ("secret" in given) {
      return bad("Never put a webhook secret in the file; use `secret-ref` from request_secret.");
    }
    const base = preset?.signature ?? null;
    upsertSignature = {
      header: given.header ?? base?.header,
      encoding: given.encoding ?? base?.encoding,
      prefix: given.prefix ?? base?.prefix ?? "",
      ...(given["secret-ref"] === undefined ? {} : { secretRef: given["secret-ref"] }),
    };
  }
  const dedupe = known.dedupe;
  if (dedupe !== undefined && !isRecord(dedupe)) return bad("`on.webhook.dedupe` must be a map.");
  const mergedDedupe: Record<string, unknown> = { ...preset?.dedupe };
  for (const [fileKey, taskKey] of DEDUPE_KEYS) {
    if (dedupe?.[fileKey] !== undefined) mergedDedupe[taskKey] = dedupe[fileKey];
  }
  const filters = known.filters;
  if (filters !== undefined && filters !== null && !Array.isArray(filters)) {
    return bad("`on.webhook.filters` must be a list.");
  }
  if (
    Array.isArray(filters) &&
    filters.some((filter) => isRecord(filter) && misplacesScope(filter))
  ) {
    return bad(
      '`{{scope.repos}}` works only as an item of an `in` list: `value: ["{{scope.repos}}"]`.',
    );
  }
  const sessionKey =
    "session-key" in known
      ? optionalString(known["session-key"], "on.webhook.session-key")
      : (preset?.sessionKey ?? null);
  if (sessionKey !== null && !isWebhookDedupeTemplate(sessionKey)) {
    return bad(
      "`on.webhook.session-key` must be placeholders such as `{{body.issue.id}}`, with plain text between them.",
    );
  }
  return {
    schedule: {
      type: "webhook" as const,
      signature: upsertSignature,
      ...(known["max-delivery-age-minutes"] === undefined
        ? {}
        : { maxDeliveryAgeMinutes: known["max-delivery-age-minutes"] }),
      ...(dedupe === undefined && preset?.dedupe == null ? {} : { dedupe: mergedDedupe }),
      filters: [...(preset?.filters ?? []), ...(filters ?? [])],
    },
    preset: presetId,
    sessionKey,
    explicitSessionKey: "session-key" in known && sessionKey !== null,
    extra: other,
  };
};

const readEngine = (
  value: unknown,
  existing: Pick<ScheduledTask, "modelSelection"> | null | undefined,
  key = "engine",
) => {
  if (value === undefined || value === null) return existing?.modelSelection ?? DEFAULT_ENGINE;
  const engine = typeof value === "string" ? { id: value } : value;
  if (!isRecord(engine) || typeof engine.id !== "string") {
    return bad(`\`${key}\` must be a provider id or \`{ id, model, ...options }\`.`);
  }
  const { id, model, ...options } = engine;
  const resolvedModel =
    model ??
    (existing?.modelSelection.instanceId === id
      ? existing.modelSelection.model
      : id === DEFAULT_ENGINE.instanceId
        ? DEFAULT_ENGINE.model
        : undefined);
  if (typeof resolvedModel !== "string") return bad(`\`${key}.model\` is required.`);
  const selections = Object.entries(options).map(([option, value]) =>
    typeof value === "string" || typeof value === "boolean"
      ? { id: option, value }
      : bad(`\`${key}.${option}\` must be text or true/false.`),
  );
  return {
    instanceId: id,
    model: resolvedModel,
    ...(selections.length === 0 ? {} : { options: selections }),
  };
};

const decodeSelection = Schema.decodeUnknownResult(ModelSelectionSchema);

/** `engine-fallback`: engines an agent run moves to, in order, when its engine runs out. */
const readEngineFallback = (value: unknown): ModelSelection[] => {
  if (value === undefined || value === null) return [];
  const list = Array.isArray(value) ? value : [value];
  return list.map((item, index) => {
    const decoded = decodeSelection(readEngine(item, null, `engine-fallback[${index}]`));
    return Result.isFailure(decoded)
      ? bad(`\`engine-fallback[${index}]\` is not an engine: ${decoded.failure.message}`)
      : decoded.success;
  });
};

const RUN_NAME = /^[a-z0-9][a-z0-9._-]*$/;
/** A script name (`test:e2e`) or git ref: letters, digits and `. _ / @ + -`; no spaces or shell characters. */
const RUN_SCRIPT = /^[A-Za-z0-9][A-Za-z0-9._/@+:-]*$/;
const RUN_REF = /^[A-Za-z0-9][A-Za-z0-9._/@+-]*$/;
const RUN_KEYS = new Set(["script", "ref", "args"]);

/** `run:<binding>` or `run:<project>/<binding>`; null for any other target. */
export const parseRunTarget = (
  target: string | null | undefined,
): { readonly project: string | null; readonly binding: string } | null => {
  const match = /^run:(?:([^/\s]+)\/)?([^/\s]+)$/.exec(target ?? "");
  if (match === null) return null;
  const [, project, binding] = match;
  if (binding === undefined || !RUN_NAME.test(binding)) return null;
  if (project !== undefined && !RUN_NAME.test(project)) return null;
  return { project: project ?? null, binding };
};

export interface RunSpec {
  readonly script: string;
  readonly ref?: string;
  readonly args?: ReadonlyArray<string>;
}

const DEFAULT_RUN_REF = "main";
export const runRef = (spec: RunSpec) => spec.ref ?? DEFAULT_RUN_REF;

/** `run: { script, ref?, args? }` of an `action: run` file, as written. */
const readRunSpec = (value: unknown): RunSpec => {
  if (!isRecord(value)) return bad("`run` must be a map: `{ script, ref?, args? }`.");
  const unknownKey = Object.keys(value).find((key) => !RUN_KEYS.has(key));
  if (unknownKey !== undefined) {
    return bad(`\`run.${unknownKey}\` is not supported; use script, ref or args.`);
  }
  const script = value.script;
  if (typeof script !== "string" || !RUN_SCRIPT.test(script)) {
    return bad(
      "`run.script` is required: the pushed script's name, with no spaces or shell characters.",
    );
  }
  const ref = value.ref;
  if (ref !== undefined && (typeof ref !== "string" || !RUN_REF.test(ref))) {
    return bad("`run.ref` must be a branch, tag or commit with no spaces or shell characters.");
  }
  const args = value.args;
  if (
    args !== undefined &&
    (!Array.isArray(args) || args.some((item) => typeof item !== "string"))
  ) {
    return bad("`run.args` must be a list of text.");
  }
  return {
    script,
    ...(ref === undefined ? {} : { ref }),
    ...(args === undefined ? {} : { args: args as string[] }),
  };
};

/** The run spec of stored meta, or null when hand edits left it unreadable. */
export const runSpecOf = (value: unknown): RunSpec | null => {
  try {
    return readRunSpec(value);
  } catch (error) {
    if (isFileError(error)) return null;
    throw error;
  }
};

type AutomationSettings = Readonly<Record<string, AutomationSetting>>;

/** zm's bounds on typed settings (internal/automations/validate.go). */
const SETTINGS_MAX = 50;
const SETTINGS_MAP_MAX = 3500;
const SETTING_KEY = /^[A-Za-z0-9_.-]{1,64}$/;
const SETTING_TYPES: ReadonlySet<string> = new Set(["string", "number", "boolean", "enum"]);
const SETTING_KEYS: ReadonlySet<string> = new Set(["type", "value", "options", "help"]);

/**
 * Bytes as Go's json.Marshal writes it, which zm's cap counts: it escapes `<`, `>` and `&` (one
 * byte each) and U+2028, U+2029 (three bytes) as six-byte `\uXXXX` escapes.
 */
const goJsonBytes = (text: string) =>
  Buffer.byteLength(text) +
  5 * (text.match(/[<>&]/g)?.length ?? 0) +
  3 * (text.match(/[\u2028\u2029]/g)?.length ?? 0);

const settingLine = (what: string, text: unknown, max: number, required: boolean): string => {
  if (typeof text !== "string") return bad(`\`${what}\` must be text.`);
  if (required && text.trim() === "") return bad(`\`${what}\` is required.`);
  if (Buffer.byteLength(text) > max) return bad(`\`${what}\` is over ${max} bytes.`);
  if ([...text].some((char) => char < " " || char === "\x7f")) {
    return bad(`\`${what}\` must be one line of text.`);
  }
  return text;
};

/** The `{key: value}` map an `action: run` script is handed, keys sorted as zm sorts them. */
const settingValues = (settings: AutomationSettings) =>
  Object.fromEntries(
    Object.keys(settings)
      .toSorted()
      .map((key) => [key, settings[key]?.value]),
  );

/** That map as one JSON text, or null when the job has no settings (its script gets no flag). */
export const settingsJsonOf = (settings: AutomationSettings): string | null =>
  Object.keys(settings).length === 0 ? null : JSON.stringify(settingValues(settings));

/**
 * `settings: {<key>: {type, value, options?, help?}}`, checked as zm checks it so a save never
 * reaches zm to be refused there. A type Z3 does not know is kept whole, unchecked.
 */
const readSettings = (value: unknown): AutomationSettings => {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) return bad("`settings` must be a map of `<key>: {type, value}`.");
  const keys = Object.keys(value);
  if (keys.length > SETTINGS_MAX) return bad(`\`settings\` holds at most ${SETTINGS_MAX} keys.`);
  const out: Record<string, AutomationSetting> = {};
  for (const key of keys) {
    const where = `settings.${key}`;
    if (!SETTING_KEY.test(key)) {
      return bad(`\`${where}\`: a key is letters, digits, \`_\`, \`.\` or \`-\` (at most 64).`);
    }
    const entry = value[key];
    if (!isRecord(entry) || typeof entry.type !== "string") {
      return bad(`\`${where}\` must be a map with \`type\` and \`value\`.`);
    }
    const setting = entry as AutomationSetting;
    const given = setting.value;
    if (given === undefined || given === null) return bad(`\`${where}.value\` is required.`);
    if (!SETTING_TYPES.has(setting.type)) {
      out[key] = setting;
      continue;
    }
    const other = Object.keys(entry).find((name) => !SETTING_KEYS.has(name));
    if (other !== undefined) {
      return bad(`\`${where}.${other}\` is not supported; use type, value, options or help.`);
    }
    if (setting.help !== undefined) settingLine(`${where}.help`, setting.help, 500, false);
    if (setting.type !== "enum" && setting.options !== undefined) {
      return bad(`\`${where}.options\`: only an enum has options.`);
    }
    const options = setting.type === "enum" ? stringOptions(setting.options, where) : [];
    const ok =
      setting.type === "string"
        ? typeof given === "string"
        : setting.type === "number"
          ? typeof given === "number" && Number.isFinite(given)
          : setting.type === "boolean"
            ? typeof given === "boolean"
            : typeof given === "string" && options.includes(given);
    if (!ok) {
      return bad(
        setting.type === "enum"
          ? `\`${where}.value\` must be one of its options: ${options.join(", ")}.`
          : `\`${where}.value\` is not a ${setting.type}${setting.type === "string" ? " (quote it)" : ""}.`,
      );
    }
    out[key] = setting;
  }
  const size = goJsonBytes(JSON.stringify(settingValues(out)));
  if (size > SETTINGS_MAP_MAX) {
    return bad(
      `\`settings\` values come to ${size} bytes as JSON; at most ${SETTINGS_MAP_MAX} (they reach a script as one argument).`,
    );
  }
  return out;
};

const stringOptions = (value: unknown, where: string): string[] => {
  if (!Array.isArray(value) || value.length === 0 || value.length > 50) {
    return bad(`\`${where}.options\`: an enum lists 1 to 50 options.`);
  }
  const options = value.map((option) => settingLine(`${where} option`, option, 200, true));
  if (new Set(options).size !== options.length) {
    return bad(`\`${where}.options\` lists an option twice.`);
  }
  return options;
};

const decodeUpsert = Schema.decodeUnknownResult(ScheduledTaskUpsertInputSchema);

export const readAutomationFile = (text: string, context: ReadContext): ReadResult => {
  try {
    return readOrThrow(text, context);
  } catch (error) {
    if (isFileError(error)) return { ok: false, error: error.message };
    if (error instanceof Yaml.YAMLError) return { ok: false, error: `Bad YAML: ${error.message}` };
    throw error;
  }
};

const readOrThrow = (text: string, context: ReadContext): ReadResult => {
  const { existing } = context;
  const match = FRONTMATTER.exec(text.replace(/^﻿/, ""));
  if (match === null) return bad("The file must start with `---`, YAML frontmatter, then `---`.");
  const parsed: unknown = Yaml.parse(match[1] ?? "");
  if (!isRecord(parsed)) return bad("The frontmatter must be a YAML map.");
  const { known: fields, other: extra } = pick(parsed, KNOWN_KEYS);
  const body = (match[2] ?? "").trim();

  const name = optionalString(fields.name, "name") ?? bad("`name` is required.");
  const description = optionalString(fields.description, "description");
  const action = fields.action ?? "agent";
  if (action !== "agent" && action !== "run" && action !== "report") {
    return bad("`action` must be agent, run or report.");
  }
  const concurrency = fields.concurrency ?? "skip";
  if (concurrency !== "skip" && concurrency !== "allow") {
    return bad("`concurrency` must be skip or allow.");
  }
  const timeout = fields["timeout-minutes"];
  if (
    timeout !== undefined &&
    (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1)
  ) {
    return bad("`timeout-minutes` must be a whole number of minutes.");
  }
  const target = optionalString(fields.target, "target");
  if (target !== null && !/^(this|zm:\S+|run:\S+|cloud:\S+)$/.test(target)) {
    return bad("`target` must be `this`, `zm:<machine>`, `run:<binding>` or `cloud:<name>`.");
  }
  const cloud = zmCloudTarget(target);
  if (cloud !== null) {
    if (!context.cloudNames.includes(cloud)) {
      return bad(
        `\`target: cloud:${cloud}\` names no cloud target or environment; known: ${context.cloudNames.join(", ")}.`,
      );
    }
    if (action !== "agent") return bad("`target: cloud:<name>` applies to an agent task.");
  }
  if (action === "run") {
    if (target === null || parseRunTarget(target) === null) {
      return bad(
        "`action: run` needs `target: run:<binding>` (or `run:<project>/<binding>`); " +
          "binding and project use lowercase letters, digits, `.`, `_` and `-`.",
      );
    }
    if (fields.run === undefined || fields.run === null) {
      return bad("`action: run` needs `run: { script, ref?, args? }`.");
    }
  }

  const signalText = optionalString(fields.signal, "signal");
  const signal = signalText === null ? null : beadId(signalText);
  if (signalText !== null && signal === null) {
    return bad("`signal` names the bead this job's red reports to, such as `harbor-ab12.3`.");
  }

  const approve = fields.approve;
  if (approve !== undefined && approve !== null) {
    if (approve !== "owner") return bad("`approve` must be `owner`.");
    if (action !== "run") {
      return bad(
        "`approve: owner` gates a run task's acquire; it only applies with `action: run`.",
      );
    }
  }

  const scope = optionalString(fields.scope, "scope");
  if (scope !== null && !ZM_PROJECT_SLUG.test(scope)) {
    return bad("`scope` names a zm project by its slug, such as `harbor`.");
  }
  const desk = optionalString(fields.desk, "desk");
  if (desk !== null && !DESK_SLUG.test(desk)) {
    return bad(
      "`desk` is one slug of lowercase letters, digits and dashes, such as `sengi-marketing`.",
    );
  }
  // YAML 1.2 reads on and off as text; true and false are taken too.
  const shareOff = fields.share === "off" || fields.share === false;
  if (fields.share != null && !shareOff && fields.share !== "on" && fields.share !== true) {
    return bad("`share` is `on` (the default) or `off`.");
  }
  const team = optionalString(fields.team, "team");
  if (team !== null && !ZM_PROJECT_SLUG.test(team)) {
    return bad(
      "`team` names the zm project this job is published into, by its slug, such as `harbor`.",
    );
  }

  const on = typeof fields.on === "string" ? { schedule: fields.on } : (fields.on ?? {});
  if (!isRecord(on)) return bad("`on` must be a schedule or a map of schedule, webhook, manual.");
  const { known: triggers, other: onExtra } = pick(on, ON_KEYS);
  if (Object.keys(onExtra).length > 0) {
    return bad(
      `\`on.${Object.keys(onExtra)[0]}\` is not supported yet; use schedule, webhook or manual.`,
    );
  }
  const manual = triggers.manual === true;
  const spec = triggers.schedule;
  const text_ = spec === undefined ? null : scheduleText(spec);
  const webhook =
    triggers.webhook !== undefined || action === "report"
      ? readWebhook(triggers.webhook ?? {})
      : null;

  let schedule: unknown;
  let scheduleTimezone: string | null = null;
  if (action === "report") {
    // The job runs elsewhere and posts its result; `on.schedule` only says when to expect it.
    schedule = webhook?.schedule;
  } else if (webhook !== null) {
    if (text_ !== null) return bad("A task fires on a schedule or a webhook, not both.");
    schedule = webhook.schedule;
  } else if (text_ !== null) {
    const once = parseOnce(text_);
    if (once !== undefined) schedule = { type: "once", runAt: once };
    else {
      const compiled = compileSchedule(text_, {
        name,
        localZone: context.localZone,
        nowMs: context.nowMs,
      });
      if (!compiled.ok) return bad(compiled.error);
      schedule = compiled.schedule;
      scheduleTimezone = compiled.timezone;
    }
  } else if (manual) {
    schedule = { type: "once", runAt: MANUAL_RUN_AT };
  } else {
    return bad("`on` needs a schedule, a webhook or `manual: true`.");
  }

  const catchUp = readCatchUp(fields["catch-up"]);
  if (catchUp !== null && (!isRecord(schedule) || schedule.type !== "fixed_time")) {
    return bad("`catch-up` applies to a schedule at a time of day, such as `daily at 05:00`.");
  }

  const sessionKey = action === "agent" ? (webhook?.sessionKey ?? null) : null;
  if (webhook?.explicitSessionKey === true && action !== "agent") {
    return bad("`on.webhook.session-key` picks an agent's thread; this task starts no agent.");
  }
  if (action === "agent" && body.length === 0) {
    return bad("The body is the agent's prompt; it can't be empty.");
  }
  const noEngine = action !== "agent" && fields.engine == null;
  const projectId = fields.project ?? existing?.projectId ?? context.defaults?.projectId;
  if (projectId === undefined) return bad("`project` is required (a project id).");

  const threadMode = readThreadMode(fields["thread-mode"]);
  if (threadMode === "new_thread" && fields.thread != null) {
    return bad(
      "`thread-mode: new_thread` starts a thread per run, so the task can't name `thread`.",
    );
  }
  // The thread and mode the scheduler will keep (ScheduledTaskService upsert): a missing or null
  // `thread` keeps the bound one, a project move or `new_thread` drops it, and a stored mode the
  // file leaves out stays (a new-thread task given a thread continues it).
  const kept = fields.thread ?? existing?.threadId ?? null;
  const savedThread =
    threadMode === "new_thread" ||
    (existing !== null && existing.projectId !== projectId && kept === existing.threadId)
      ? null
      : kept;
  const storedMode = existing === null ? "new_thread" : scheduledTaskThreadMode(existing);
  const oneThread =
    (threadMode ?? (storedMode === "new_thread" && kept !== null ? "continue" : storedMode)) !==
    "new_thread";
  if (sessionKey !== null && savedThread !== null) {
    return bad(
      "`on.webhook.session-key` starts a thread per key, so the task keeps no thread: remove `thread` and write `thread-mode: new_thread`.",
    );
  }
  if (sessionKey !== null && oneThread) {
    return bad(
      "`on.webhook.session-key` starts a thread per key, so `thread-mode` is `new_thread`.",
    );
  }

  const raw = {
    title: name,
    prompt: body.length > 0 ? body : (description ?? name),
    enabled: fields.enabled ?? existing?.enabled ?? true,
    schedule,
    projectId,
    threadId:
      threadMode === "new_thread"
        ? null
        : fields.thread === undefined
          ? (existing?.threadId ?? null)
          : fields.thread,
    ...(threadMode === null ? {} : { threadMode }),
    workspaceStrategy: fields.workspace ?? { type: "root" },
    modelSelection: noEngine
      ? (existing?.modelSelection ?? NO_ENGINE)
      : readEngine(fields.engine, existing),
    runtimeMode: fields["runtime-mode"] ?? existing?.runtimeMode ?? "full-access",
    interactionMode: fields["interaction-mode"] ?? existing?.interactionMode ?? "default",
  };
  if (target?.startsWith("cloud:") && webhook !== null) {
    return bad(
      "A cloud run starts from the task's own prompt; it can't be fired by a webhook yet.",
    );
  }
  // A cloud run never binds a thread, so a stored one-thread mode does it no harm.
  if (target?.startsWith("cloud:") && sessionKey !== null) {
    return bad("A cloud run has no thread here, so the task can't name `session-key`.");
  }
  if (target?.startsWith("cloud:") && savedThread !== null) {
    return bad(
      "A cloud run has no thread here, so the task keeps none: remove `thread` and write `thread-mode: new_thread`.",
    );
  }
  const engineFallback = readEngineFallback(fields["engine-fallback"]);
  if (engineFallback.length > 0) {
    // A retry starts a fresh thread on the next engine, which these runs must not.
    if (action !== "agent") return bad("`engine-fallback` applies to an agent task.");
    if (target?.startsWith("zm:")) {
      return bad("`engine-fallback` can't follow `target: zm:<machine>`; name one engine there.");
    }
    if (target?.startsWith("cloud:")) {
      return bad(
        "`engine-fallback` can't follow `target: cloud:<name>`; the cloud picks the engine.",
      );
    }
    if (sessionKey !== null) {
      return bad(
        "`engine-fallback` retries in a fresh thread, so the task can't name `session-key`.",
      );
    }
    if (savedThread !== null) {
      return bad(
        "`engine-fallback` retries in a fresh thread, so the task keeps none: remove `thread` and write `thread-mode: new_thread`.",
      );
    }
    if (oneThread) {
      return bad("`engine-fallback` retries in a fresh thread, so `thread-mode` is `new_thread`.");
    }
  }
  const decoded = decodeUpsert(raw);
  if (Result.isFailure(decoded)) return bad(`Invalid automation: ${decoded.failure.message}`);
  const safeOutputs = readSafeOutputs(fields["safe-outputs"]);
  if (!safeOutputs.ok) return bad(safeOutputs.error);
  const meta: AutomationMeta = {
    description,
    labels: stringList(fields.labels, "labels"),
    family: optionalString(fields.family, "family"),
    desk,
    share: shareOff ? "off" : "on",
    team,
    action,
    run: action === "run" ? readRunSpec(fields.run) : fields.run,
    skills: stringList(fields.skills, "skills"),
    done: stringList(fields.done, "done"),
    target,
    timeoutMinutes: timeout ?? null,
    concurrency,
    catchUp,
    safeOutputs: safeOutputs.caps,
    owner: optionalString(fields.owner, "owner"),
    signal,
    digest: readDigest(fields.digest),
    approve: approve === "owner" ? "owner" : null,
    scope,
    scheduleText: text_,
    scheduleSpec: spec,
    scheduleTimezone,
    compiledSchedule: action === "report" ? undefined : schedule,
    manual,
    preset: webhook?.preset ?? null,
    sessionKey,
    webhookExtra: webhook?.extra ?? {},
    emptyBody: body.length === 0,
    noEngine,
    engineFallback,
    settings: readSettings(fields.settings),
    extra,
  };
  const {
    id: _id,
    requireExisting: _r,
    commandId: _c,
    createdBy: _b,
    creationSource: _s,
    ...input
  } = decoded.success;
  return { ok: true, input, meta };
};

const scheduleKey = (schedule: unknown): string => {
  if (!isRecord(schedule)) return JSON.stringify(schedule);
  const { type, everyMs, timeOfDay, weekdays, runAt } = schedule;
  const at = typeof runAt === "string" ? Date.parse(runAt) : runAt;
  return JSON.stringify(
    type === "webhook" ? { type } : { type, everyMs, timeOfDay, weekdays, runAt: at },
  );
};

export const sameSchedule = (left: unknown, right: unknown) =>
  scheduleKey(left) === scheduleKey(right);

/** Whether the file's schedule text still describes the task, which an edit elsewhere ends. */
export const scheduleTextIsCurrent = (task: ScheduledTask, meta: AutomationMeta) =>
  meta.action === "report" ||
  (meta.compiledSchedule !== undefined && sameSchedule(task.schedule, meta.compiledSchedule));

export const isManualOnly = (task: ScheduledTask) =>
  task.schedule.type === "once" && Date.parse(task.schedule.runAt) === Date.parse(MANUAL_RUN_AT);

/** The schedule a list row shows. */
export const displaySchedule = (task: ScheduledTask, meta: AutomationMeta): string | null => {
  if (meta.scheduleText !== null && scheduleTextIsCurrent(task, meta)) return meta.scheduleText;
  if (isManualOnly(task)) return "manual";
  return describeSchedule(task.schedule);
};

const writeSignature = (signature: { header: string; encoding: string; prefix: string }) => ({
  header: signature.header,
  encoding: signature.encoding,
  prefix: signature.prefix,
});

const writeDedupe = (dedupe: Readonly<Record<string, unknown>>) =>
  Object.fromEntries(
    DEDUPE_KEYS.filter(([, taskKey]) => dedupe[taskKey] !== undefined).map(([fileKey, taskKey]) => [
      fileKey,
      dedupe[taskKey],
    ]),
  );

/** The fields as the preset plus what differs, or null when the task left the preset behind. */
const writePresetWebhook = (
  task: ScheduledTask & { readonly schedule: { readonly type: "webhook" } },
  meta: AutomationMeta,
  preset: AutomationPreset,
): Record<string, unknown> | null => {
  const { signature, dedupe, filters = [] } = task.schedule;
  // The file's filters add to the preset's, so the task must still start with them.
  if (
    filters.length < preset.filters.length ||
    !preset.filters.every((filter, index) => same(filter, filters[index]))
  ) {
    return null;
  }
  const changedDedupe: Record<string, unknown> = {};
  for (const [, taskKey] of DEDUPE_KEYS) {
    const ours = dedupe?.[taskKey];
    const theirs = preset.dedupe?.[taskKey];
    // The file can replace a preset's dedupe key but not remove one.
    if (theirs !== undefined && ours === undefined) return null;
    if (ours !== undefined && ours !== theirs) changedDedupe[taskKey] = ours;
  }
  const block: Record<string, unknown> = { preset: preset.id };
  if (signature === null) {
    if (preset.signature !== null) block.signature = null;
  } else if (!same(writeSignature(signature), preset.signature)) {
    block.signature = writeSignature(signature);
  }
  if (meta.sessionKey !== preset.sessionKey) block["session-key"] = meta.sessionKey;
  if (filters.length > preset.filters.length) {
    block.filters = filters.slice(preset.filters.length);
  }
  if (Object.keys(changedDedupe).length > 0) block.dedupe = writeDedupe(changedDedupe);
  return block;
};

const writeWebhook = (task: ScheduledTask, meta: AutomationMeta): Record<string, unknown> => {
  if (task.schedule.type !== "webhook") return {};
  const webhookTask = task as ScheduledTask & { readonly schedule: { readonly type: "webhook" } };
  const preset = meta.preset === null ? undefined : findAutomationPreset(meta.preset);
  const { signature, maxDeliveryAgeMinutes, dedupe, filters } = task.schedule;
  const age =
    maxDeliveryAgeMinutes == null ? {} : { "max-delivery-age-minutes": maxDeliveryAgeMinutes };
  const fromPreset = preset === undefined ? null : writePresetWebhook(webhookTask, meta, preset);
  if (fromPreset !== null) return { ...fromPreset, ...age, ...meta.webhookExtra };
  const block: Record<string, unknown> = {};
  if (signature !== null) block.signature = writeSignature(signature);
  if (meta.sessionKey !== null) block["session-key"] = meta.sessionKey;
  if (filters !== undefined && filters.length > 0) block.filters = filters;
  if (dedupe !== undefined) block.dedupe = writeDedupe(dedupe);
  return { ...block, ...age, ...meta.webhookExtra };
};

const writeOn = (task: ScheduledTask, meta: AutomationMeta): unknown => {
  const on: Record<string, unknown> = {};
  const spec = scheduleTextIsCurrent(task, meta)
    ? (meta.scheduleSpec ?? meta.scheduleText ?? undefined)
    : undefined;
  const manualOnly = isManualOnly(task);
  if (spec !== undefined && (meta.action === "report" || task.schedule.type !== "webhook")) {
    on.schedule = spec;
  } else if (task.schedule.type !== "webhook" && !manualOnly) {
    on.schedule = describeSchedule(task.schedule);
  }
  if (task.schedule.type === "webhook") {
    const block = writeWebhook(task, meta);
    // A reporting task's plain URL is implied by `action: report`.
    if (meta.action !== "report" || Object.keys(block).length > 0) {
      on.webhook = Object.keys(block).length === 0 ? true : block;
    }
  }
  if (meta.manual || manualOnly) on.manual = true;
  const keys = Object.keys(on);
  if (keys.length === 1 && keys[0] === "schedule" && typeof on.schedule === "string") {
    return on.schedule;
  }
  return keys.length === 0 ? undefined : on;
};

const writeEngine = (selection: ModelSelection) => {
  const options = Array.isArray(selection.options) ? selection.options : [];
  return {
    id: selection.instanceId,
    model: selection.model,
    ...Object.fromEntries(options.map((option) => [option.id, option.value])),
  };
};

const isThreadMode = Schema.is(ScheduledTaskThreadMode);

/** Omitted keeps the stored mode, or derives it from `thread` for a new task. */
const readThreadMode = (value: unknown) => {
  if (value === undefined || value === null) return null;
  if (!isThreadMode(value))
    return bad("`thread-mode` is `new_thread`, `continue` or `fresh_session`.");
  return value;
};

/** Written only when `thread` alone would not give it back. */
const writeThreadMode = (task: ScheduledTask) => {
  const mode = scheduledTaskThreadMode(task);
  return mode === scheduledTaskThreadMode({ threadId: task.threadId }) ? undefined : mode;
};

export const writeAutomationFile = (task: ScheduledTask, meta: AutomationMeta): string => {
  const fields: Array<[string, unknown]> = [
    ["name", task.title],
    ["description", meta.description ?? undefined],
    ["labels", meta.labels.length > 0 ? meta.labels : undefined],
    ["family", meta.family ?? undefined],
    ["desk", meta.desk ?? undefined],
    ["share", meta.share === "off" ? "off" : undefined],
    ["team", meta.team ?? undefined],
    ["on", writeOn(task, meta)],
    ["action", meta.action === "agent" ? undefined : meta.action],
    ["run", meta.run],
    ["settings", Object.keys(meta.settings).length === 0 ? undefined : meta.settings],
    ["engine", meta.noEngine ? undefined : writeEngine(task.modelSelection)],
    [
      "engine-fallback",
      meta.engineFallback.length === 0 ? undefined : meta.engineFallback.map(writeEngine),
    ],
    ["skills", meta.skills.length > 0 ? meta.skills : undefined],
    ["done", meta.done.length > 0 ? meta.done : undefined],
    ["target", meta.target ?? undefined],
    ["timeout-minutes", meta.timeoutMinutes ?? undefined],
    ["concurrency", meta.concurrency === "skip" ? undefined : meta.concurrency],
    // A schedule edited elsewhere to an interval drops it, so the file still reads back.
    ["catch-up", task.schedule.type === "fixed_time" ? (meta.catchUp ?? undefined) : undefined],
    ["safe-outputs", meta.safeOutputs],
    ["owner", meta.owner ?? undefined],
    ["signal", meta.signal ?? undefined],
    ["digest", meta.digest === null ? undefined : { every: meta.digest }],
    ["approve", meta.approve ?? undefined],
    ["scope", meta.scope ?? undefined],
    ["enabled", task.enabled ? undefined : false],
    ["project", task.projectId],
    ["thread", task.threadId ?? undefined],
    ["thread-mode", writeThreadMode(task)],
    [
      "workspace",
      task.workspaceStrategy.type === "root" && task.workspaceStrategy.branch === undefined
        ? undefined
        : task.workspaceStrategy,
    ],
    ["runtime-mode", task.runtimeMode],
    ["interaction-mode", task.interactionMode === "default" ? undefined : task.interactionMode],
    ...Object.entries(meta.extra),
  ];
  const document = new Yaml.Document(
    Object.fromEntries(fields.filter(([, value]) => value !== undefined)),
  );
  Yaml.visit(document, {
    Seq: (_key, node) => {
      if (node.items.every((item) => Yaml.isScalar(item))) node.flow = true;
    },
    Map: (key, node) => {
      // Short maps of scalars read best on one line, as in gh aw's examples.
      const flat = (value: unknown) =>
        Yaml.isScalar(value) ||
        (Yaml.isSeq(value) && value.items.every((item) => Yaml.isScalar(item)));
      if (key !== null && node.items.length <= 4 && node.items.every((pair) => flat(pair.value))) {
        node.flow = true;
      }
    },
  });
  const frontmatter = document.toString({ lineWidth: 0, flowCollectionPadding: false });
  const body = meta.emptyBody ? "" : `\n${task.prompt}\n`;
  return `---\n${frontmatter}---\n${body}`;
};
