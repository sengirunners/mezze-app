/**
 * An automation as a zm record and back. A record keeps the file's frontmatter as `fields`, with
 * `name`, `enabled`, `owner` and the typed `settings` only at its top level; the body is the
 * prompt. One compiler
 * exists, in `automationFile.ts`: a record is joined back into a file and read there.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- sha256 of the agreed content.
import * as NodeCrypto from "node:crypto";
import type { ScheduledTask } from "@t3tools/contracts";
import type { AutomationRecordContent } from "@t3tools/zm-client/automationRecords";
import * as Yaml from "yaml";

import type { AutomationMeta } from "./AutomationStore.ts";
import { type ReadContext, readAutomationFile, writeAutomationFile } from "./automationFile.ts";

/** Facts zm keeps once, at the record's top level. */
const TOP_LEVEL = new Set(["name", "enabled", "owner"]);

/** File keys a record never holds: `team` is a person's choice on this machine. */
const HOME_ONLY = new Set(["team"]);

/**
 * Why Z3 keeps a task off while its record says on; `stop` waits to be pushed to zm. A
 * `conflict` freezes the task as it was, so its own `enabled` is its intent.
 */
export type AutomationHold = "auto" | "stop" | "conflict" | null;

/**
 * The owner's intent for `enabled`: Z3's own pause and a stop not yet pushed leave the record on.
 */
export const intent = (input: {
  readonly enabled: boolean;
  readonly autoPausedAt: string | null;
  readonly hold: AutomationHold;
}) =>
  input.hold === "conflict"
    ? input.enabled
    : input.enabled || input.autoPausedAt !== null || input.hold === "stop";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const frontmatterOf = (text: string): Record<string, unknown> => {
  // writeAutomationFile's own shape: `---\n<yaml>---\n<body>`.
  const end = text.indexOf("\n---\n", 3);
  if (end === -1) throw new Error("not a file writeAutomationFile wrote");
  const parsed: unknown = Yaml.parse(text.slice(4, end + 1));
  return isObject(parsed) ? parsed : {};
};

/** A task as the record zm would hold for it. */
export const recordOf = (
  task: ScheduledTask,
  meta: AutomationMeta,
  state: { readonly autoPausedAt: string | null; readonly hold: AutomationHold },
): AutomationRecordContent => {
  const fields = Object.fromEntries(
    Object.entries(frontmatterOf(writeAutomationFile(task, meta))).filter(
      ([key]) => !TOP_LEVEL.has(key) && !HOME_ONLY.has(key) && key !== "settings",
    ),
  );
  // zm takes `on` only as a map; the file's short form is `on.schedule` alone.
  if (typeof fields.on === "string") fields.on = { schedule: fields.on };
  return {
    name: task.title,
    enabled: intent({ enabled: task.enabled, ...state }),
    owner: meta.owner,
    fields,
    body: meta.emptyBody ? "" : task.prompt,
    ...(Object.keys(meta.settings).length === 0 ? {} : { settings: meta.settings }),
  };
};

const hasSettings = (record: AutomationRecordContent) =>
  record.settings !== undefined && Object.keys(record.settings).length > 0;

/** The mode `fields` mean: a missing `thread-mode` is what `thread` alone implies. */
const threadModeOf = (fields: Readonly<Record<string, unknown>>) =>
  fields["thread-mode"] ?? (fields.thread == null ? "new_thread" : "continue");

/**
 * The file a record compiles from. `enabled` is what the task should be here (the record's,
 * unless a hold keeps it off) and the thread mode are always written, so reading never keeps a
 * stale stored value. `team` is the one given, whatever the record's fields say.
 */
export const fileOf = (
  record: AutomationRecordContent,
  enabled = record.enabled,
  team: string | null = null,
): string => {
  const { name: _name, enabled: _enabled, owner: _owner, team: _team, ...rest } = record.fields;
  const on = rest.on;
  const fields =
    isObject(on) && Object.keys(on).length === 1 && typeof on.schedule === "string"
      ? { ...rest, on: on.schedule }
      : rest;
  const frontmatter = Yaml.stringify(
    {
      name: record.name,
      ...fields,
      ...(team === null ? {} : { team }),
      "thread-mode": threadModeOf(record.fields),
      ...(record.owner === null ? {} : { owner: record.owner }),
      ...(hasSettings(record) ? { settings: record.settings } : {}),
      enabled,
    },
    { lineWidth: 0 },
  );
  return `---\n${frontmatter}---\n${record.body === "" ? "" : `\n${record.body}\n`}`;
};

/**
 * A record read as this machine's task, over `local`, the meta it lands on. Only a person's save
 * here sets `team`, never a record: `local.team` is kept, none when `local` is null.
 */
export const compileRecord = (
  record: AutomationRecordContent,
  enabled: boolean,
  local: Pick<AutomationMeta, "team"> | null,
  context: ReadContext,
) => readAutomationFile(fileOf(record, enabled, local?.team ?? null), context);

const oneLine = (what: string, text: string, max: number) =>
  Buffer.byteLength(text) > max
    ? `${what} is over ${max} bytes`
    : [...text].some((char) => char < " " || char === "\x7f")
      ? `${what} must be one line of text`
      : null;

const SECRET_KEYS = ["secret", "secret-ref", "secretRef", "secret_ref"];

/** Why zm would refuse this record (its checkDef for kind `automation`), or null. */
export const zmRefusal = (record: AutomationRecordContent): string | null => {
  const { fields } = record;
  const webhook = isObject(fields.on) ? fields.on.webhook : undefined;
  const signature = isObject(webhook) ? webhook.signature : undefined;
  const topLevel = [...TOP_LEVEL, "settings"].find((key) => key in fields);
  // Go's TrimSpace also trims U+0085, which JS's \s leaves.
  if (/^[\s\u0085]*$/u.test(record.name)) return "name is required";
  const line =
    oneLine("name", record.name, 200) ??
    (record.owner === null ? null : oneLine("owner", record.owner, 200));
  if (line !== null) return line;
  if (Buffer.byteLength(record.body) > 64 << 10) return "body is over 65536 bytes";
  if (Buffer.byteLength(JSON.stringify(fields)) > 32 << 10) return "fields are over 32768 bytes";
  if (topLevel !== undefined) return `fields.${topLevel} is a top-level key of the record`;
  if (fields.on != null && !isObject(fields.on)) return "fields.on must be a map";
  if ([webhook, signature].some((map) => isObject(map) && SECRET_KEYS.some((key) => key in map)))
    return "a webhook's signing secret is in fields";
  return null;
};

/** Plain data in one spelling whatever its key order. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "object" && item !== null && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );

/**
 * What local and zm last agreed on, without `team` (this machine's own) or the thread, so a
 * first run's binding is not a change (nor, accepted, a person moving the task to another thread);
 * the mode is kept as resolved, since the file drops `thread-mode` once a bound thread implies it.
 * The schedule is its text, so a DST re-save is not a change either.
 */
export const agreedHash = (record: AutomationRecordContent): string => {
  const { thread, "thread-mode": mode, team: _team, ...fields } = record.fields;
  return NodeCrypto.createHash("sha256")
    .update(
      canonical({
        name: record.name,
        owner: record.owner,
        fields,
        threadMode: threadModeOf({ thread, "thread-mode": mode }),
        body: record.body,
        intent: record.enabled,
        // Only when there are some: a record without keeps the hash it had before settings.
        ...(hasSettings(record) ? { settings: record.settings } : {}),
      }),
    )
    .digest("hex");
};

/** A null a merge patch would read as a delete; a list is replaced whole, nulls and all. */
const hasNull = (value: unknown): boolean =>
  value === null || (isObject(value) && Object.values(value).some(hasNull));

/** RFC 7396 from `from` to `to`, or undefined when equal; `lossy` when `to` holds a null. */
const mergeDiff = (from: unknown, to: unknown): { patch: unknown; lossy: boolean } | undefined => {
  if (canonical(from) === canonical(to)) return undefined;
  if (!isObject(from) || !isObject(to)) return { patch: to, lossy: hasNull(to) };
  const patch: Record<string, unknown> = {};
  let lossy = false;
  for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
    if (to[key] === undefined) {
      patch[key] = null;
      continue;
    }
    const inner = mergeDiff(from[key], to[key]);
    if (inner === undefined) continue;
    patch[key] = inner.patch;
    lossy ||= inner.lossy;
  }
  return { patch, lossy };
};

export interface RecordPatch {
  readonly name?: string;
  readonly enabled?: boolean;
  readonly owner?: string | null;
  readonly body?: string;
  /** A JSON merge patch (RFC 7396) over `fields`. */
  readonly fields?: Readonly<Record<string, unknown>>;
  /**
   * Set when `fields` must hold a null (a preset's `signature: null`), which a merge patch
   * deletes: `fields` is then the whole new value, to replace rather than merge.
   */
  readonly replaceFields?: true;
  /** A JSON merge patch over `settings`; a removed setting is a null. A value is never null. */
  readonly settings?: Readonly<Record<string, unknown>>;
}

/**
 * The change from `from` to `to`, or null when there is none. `enabled` only when it changes.
 * `thread` goes as the home wrote it, though the hash ignores it: only the home reads it.
 */
export const recordPatch = (
  from: AutomationRecordContent,
  to: AutomationRecordContent,
): RecordPatch | null => {
  const fields = mergeDiff(from.fields, to.fields);
  const settings = mergeDiff(from.settings ?? {}, to.settings ?? {});
  const patch: RecordPatch = {
    ...(from.name === to.name ? {} : { name: to.name }),
    ...(from.enabled === to.enabled ? {} : { enabled: to.enabled }),
    ...(from.owner === to.owner ? {} : { owner: to.owner }),
    ...(from.body === to.body ? {} : { body: to.body }),
    ...(fields === undefined
      ? {}
      : fields.lossy
        ? { fields: to.fields, replaceFields: true as const }
        : { fields: fields.patch as Record<string, unknown> }),
    ...(settings === undefined ? {} : { settings: settings.patch as Record<string, unknown> }),
  };
  return Object.keys(patch).length === 0 ? null : patch;
};

const merge = (target: unknown, change: unknown): unknown => {
  if (!isObject(change)) return change;
  const out: Record<string, unknown> = isObject(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(change)) {
    if (value === null) delete out[key];
    else out[key] = merge(out[key], value);
  }
  return out;
};

/** `fields` after a patch, as zm applies it. */
export const applyFieldsPatch = (
  fields: Readonly<Record<string, unknown>>,
  patch: RecordPatch,
): Readonly<Record<string, unknown>> => {
  if (patch.fields === undefined) return fields;
  if (patch.replaceFields) return patch.fields;
  return merge(fields, patch.fields) as Record<string, unknown>;
};

/** `settings` after a patch, as zm applies it. */
export const applySettingsPatch = (
  settings: AutomationRecordContent["settings"],
  patch: RecordPatch,
): AutomationRecordContent["settings"] =>
  patch.settings === undefined
    ? settings
    : (merge(settings ?? {}, patch.settings) as AutomationRecordContent["settings"]);
