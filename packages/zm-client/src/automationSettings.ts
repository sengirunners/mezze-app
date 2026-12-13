// The Automations editors' setting rows (zm-eakh.16.52.3): a job's typed `settings` read from and
// written back into its file's frontmatter, so the text stays the one source of truth. The server
// reads them in apps/server/src/zm/automations/automationFile.ts (`readSettings`); zm checks them
// again (internal/automations/validate.go).
import * as Yaml from "yaml";

/** How a setting is edited. `list` and `json` are for a type zm adds later; its value is kept. */
type SettingControl = "string" | "number" | "boolean" | "enum" | "list" | "json";

export interface SettingRow {
  readonly key: string;
  /** The type as written. */
  readonly type: string;
  readonly control: SettingControl;
  readonly value: unknown;
  /** An enum's values; empty otherwise. */
  readonly options: ReadonlyArray<string>;
  readonly help: string | null;
}

type FileSettings =
  | { readonly kind: "unreadable"; readonly reason: string }
  /** `rows` is empty when the file has no settings. */
  | { readonly kind: "settings"; readonly rows: ReadonlyArray<SettingRow> };

/** What a row's control holds: a boolean for a switch, text for the rest. */
export type SettingDraft = string | boolean;

type ParsedSetting =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: string };

// The server's own split (apps/server/src/zm/automations/automationFile.ts).
const FRONTMATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/;
// A JSON number, as zm decodes one: no hex, no trailing dot, no bare exponent.
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
/** zm's cap on the `{key: value}` map as Go's json.Marshal writes it (validate.go). */
const SETTINGS_MAP_MAX = 3500;

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringList = (value: unknown): value is ReadonlyArray<string> =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const controlOf = (type: string, value: unknown): SettingControl => {
  if (type === "string" || type === "number" || type === "boolean" || type === "enum") return type;
  return isStringList(value) ? "list" : "json";
};

export const readFileSettings = (text: string): FileSettings => {
  const match = FRONTMATTER.exec(text.replace(/^\uFEFF/, ""));
  if (match === null) return { kind: "unreadable", reason: "The file needs its frontmatter." };
  let parsed: unknown;
  try {
    parsed = Yaml.parse(match[1] ?? "");
  } catch {
    return { kind: "unreadable", reason: "Fix the file's YAML to edit settings here." };
  }
  const settings = isMap(parsed) ? parsed.settings : undefined;
  if (settings === undefined || settings === null) return { kind: "settings", rows: [] };
  if (!isMap(settings)) {
    return { kind: "unreadable", reason: "`settings` must be a map of `<key>: {type, value}`." };
  }
  const rows: SettingRow[] = [];
  for (const [key, entry] of Object.entries(settings)) {
    if (!isMap(entry) || typeof entry.type !== "string") {
      return {
        kind: "unreadable",
        reason: `\`settings.${key}\` needs a type and a value; fix it in the text.`,
      };
    }
    rows.push({
      key,
      type: entry.type,
      control: controlOf(entry.type, entry.value),
      value: entry.value,
      options: isStringList(entry.options) ? entry.options : [],
      help: typeof entry.help === "string" ? entry.help : null,
    });
  }
  return { kind: "settings", rows };
};

/** The control's starting state for a row's value. */
export const draftOf = (row: SettingRow): SettingDraft => {
  switch (row.control) {
    case "boolean":
      return row.value === true;
    case "string":
    case "enum":
      return typeof row.value === "string" ? row.value : "";
    case "number":
      return typeof row.value === "number" ? String(row.value) : "";
    case "list":
      return isStringList(row.value) ? row.value.join("\n") : "";
    case "json":
      return JSON.stringify(row.value ?? null, null, 2);
  }
};

/** A draft as the value it saves, or why it can't be saved; checked as zm checks it. */
export const parseSettingDraft = (row: SettingRow, draft: SettingDraft): ParsedSetting => {
  switch (row.control) {
    case "boolean":
      return { ok: true, value: draft === true };
    case "string":
      return { ok: true, value: String(draft) };
    case "enum":
      return row.options.includes(String(draft))
        ? { ok: true, value: String(draft) }
        : { ok: false, error: `Pick one of: ${row.options.join(", ")}.` };
    case "number": {
      const text = String(draft).trim();
      const value = Number(text);
      return NUMBER.test(text) && Number.isFinite(value)
        ? { ok: true, value }
        : { ok: false, error: "Enter a number, like 3 or 0.5." };
    }
    case "list":
      return {
        ok: true,
        value: String(draft)
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line !== ""),
      };
    case "json": {
      let value: unknown;
      try {
        value = JSON.parse(String(draft));
      } catch {
        return { ok: false, error: "Not valid JSON." };
      }
      return value === null ? { ok: false, error: "A value is required." } : { ok: true, value };
    }
  }
};

/**
 * Bytes as Go's json.Marshal writes it, which zm's cap counts: it escapes `<`, `>` and `&` and
 * U+2028, U+2029 as six-byte `\uXXXX` escapes.
 */
const goJsonBytes = (text: string) =>
  new TextEncoder().encode(text).length +
  5 * (text.match(/[<>&]/g)?.length ?? 0) +
  3 * (text.match(/[\u2028\u2029]/g)?.length ?? 0);

/** Why the values can't be handed to a script as one argument, or null when they can. */
const settingsSizeError = (values: Readonly<Record<string, unknown>>): string | null => {
  const size = goJsonBytes(JSON.stringify(values));
  return size > SETTINGS_MAP_MAX
    ? `The settings come to ${size} bytes as JSON; at most ${SETTINGS_MAP_MAX} (a script gets them as one argument).`
    : null;
};

/**
 * The text with `settings.<key>.value` set for each key given; every other line, and every setting
 * not named, stays as written. A key the file has no setting for is left out.
 */
export const writeSettingValues = (
  text: string,
  values: Readonly<Record<string, unknown>>,
): string => {
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const source = text.slice(bom.length);
  const match = FRONTMATTER.exec(source);
  if (match === null) return text;
  const document = Yaml.parseDocument(match[1] ?? "");
  if (document.errors.length > 0) return text;
  let changed = false;
  for (const [key, value] of Object.entries(values)) {
    if (!Yaml.isMap(document.getIn(["settings", key]))) continue;
    document.setIn(["settings", key, "value"], document.createNode(value));
    changed = true;
  }
  if (!changed) return text;
  const start = source.indexOf("\n") + 1;
  // yaml writes LF; a CRLF file keeps its line endings in the frontmatter it rewrites.
  const eol = source.slice(0, start).endsWith("\r\n") ? "\r\n" : "\n";
  const frontmatter = document
    .toString({ lineWidth: 0, flowCollectionPadding: false })
    .replace(/\n$/, "")
    .replace(/\n/g, eol);
  return bom + source.slice(0, start) + frontmatter + source.slice(start + (match[1] ?? "").length);
};

/**
 * `changed` (from `changedSettingValues`) applied to the file as it stands now, or why it can't be:
 * a setting removed, retyped or narrowed meanwhile is refused, not skipped, so an edit is never lost.
 */
export const applySettingEdits = (
  fresh: string,
  from: string,
  changed: Readonly<Record<string, unknown>>,
):
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly error: string } => {
  const now = readFileSettings(fresh);
  if (now.kind !== "settings") return { ok: false, error: now.reason };
  const was = readFileSettings(from);
  for (const [key, value] of Object.entries(changed)) {
    const row = now.rows.find((item) => item.key === key);
    if (row === undefined) {
      return { ok: false, error: `\`${key}\` was removed from the file meanwhile; reopen it.` };
    }
    const before = was.kind === "settings" ? was.rows.find((item) => item.key === key) : undefined;
    if (before !== undefined && before.type !== row.type) {
      return { ok: false, error: `\`${key}\` changed type meanwhile; reopen it.` };
    }
    if (row.control === "enum" && !row.options.includes(String(value))) {
      return { ok: false, error: `\`${key}\` no longer offers that value; reopen it.` };
    }
  }
  return { ok: true, text: writeSettingValues(fresh, changed) };
};

const sameValue = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/** The settings whose value differs from `before` to `after`, keyed as in the file. */
export const changedSettingValues = (before: string, after: string): Record<string, unknown> => {
  const from = readFileSettings(before);
  const to = readFileSettings(after);
  if (to.kind !== "settings") return {};
  const was = new Map(from.kind === "settings" ? from.rows.map((row) => [row.key, row.value]) : []);
  return Object.fromEntries(
    to.rows
      .filter((row) => !was.has(row.key) || !sameValue(was.get(row.key), row.value))
      .map((row) => [row.key, row.value]),
  );
};

/** Drafts belong to the text they were made against; any other edit of the text drops them. */
export interface SettingDrafts {
  readonly text: string;
  readonly byKey: Readonly<Record<string, SettingDraft>>;
}

/** Each row with what its control shows, what that parses to, and whether the person edited it. */
export const draftedRows = (text: string, drafts: SettingDrafts | null) => {
  const settings = readFileSettings(text);
  const byKey = drafts?.text === text ? drafts.byKey : {};
  const rows = settings.kind === "settings" ? settings.rows : [];
  return rows.map((row) => {
    const touched = Object.hasOwn(byKey, row.key);
    const draft = byKey[row.key] ?? draftOf(row);
    return { row, draft, touched, result: parseSettingDraft(row, draft) };
  });
};

/**
 * Why the person's own setting edits can't be saved, or null when they can. A value the file
 * already holds that doesn't fit its type is shown on its row but never holds an unrelated edit.
 */
export const settingsProblem = (text: string, drafts: SettingDrafts | null): string | null => {
  const rows = draftedRows(text, drafts);
  const invalid = rows.find((item) => item.touched && !item.result.ok);
  if (invalid !== undefined && !invalid.result.ok) {
    return `\`${invalid.row.key}\`: ${invalid.result.error}`;
  }
  return rows.some((item) => item.touched)
    ? settingsSizeError(Object.fromEntries(rows.map(({ row }) => [row.key, row.value])))
    : null;
};

/**
 * A control's change: a valid draft is written into the text at once, an invalid one only held.
 * The drafts come back made against the text returned.
 */
export const editSetting = (
  text: string,
  drafts: SettingDrafts | null,
  row: SettingRow,
  draft: SettingDraft,
): { readonly text: string; readonly drafts: SettingDrafts } => {
  const result = parseSettingDraft(row, draft);
  const next = result.ok ? writeSettingValues(text, { [row.key]: result.value }) : text;
  const byKey = drafts?.text === text ? drafts.byKey : {};
  return { text: next, drafts: { text: next, byKey: { ...byKey, [row.key]: draft } } };
};
