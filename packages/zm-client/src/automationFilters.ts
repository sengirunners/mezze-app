// The Automations file editor's filter rows (zm-eakh.16.21): `on.webhook.filters` read from and
// written back into the file's frontmatter, so the text stays the one source of truth.
import * as Yaml from "yaml";

import {
  AUTOMATION_PRESETS,
  type AutomationPreset,
  type PresetFilter,
} from "./automationPresets.ts";

export type FilterCondition = PresetFilter["op"];

export const FILTER_CONDITIONS: ReadonlyArray<{
  readonly op: FilterCondition;
  readonly label: string;
}> = [
  { op: "equals", label: "is" },
  { op: "notEquals", label: "is not" },
  { op: "in", label: "is one of" },
  { op: "startsWith", label: "starts with" },
  { op: "exists", label: "exists" },
];

/** One row. `in` uses every value, the single-value conditions the first, `exists` none. */
export interface FilterRow {
  readonly path: string;
  readonly op: FilterCondition;
  readonly values: ReadonlyArray<string>;
}

export type FileFilters =
  | { readonly kind: "none" }
  | { readonly kind: "unreadable"; readonly reason: string }
  | {
      readonly kind: "webhook";
      readonly preset: AutomationPreset | null;
      /** The preset's own filters: always applied, changed only by changing the preset. */
      readonly locked: ReadonlyArray<FilterRow>;
      readonly rows: ReadonlyArray<FilterRow>;
      /** Paths worth suggesting: the preset's and the prompt's placeholders. */
      readonly fields: ReadonlyArray<string>;
    };

// The server's own split (apps/server/src/zm/automations/automationFile.ts).
const FRONTMATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/;
const PLACEHOLDER = /\{\{\s*((?:body|headers|query)(?:\.[^{}\s]+)+)\s*\}\}/g;
const CONDITIONS = new Set<unknown>(FILTER_CONDITIONS.map((condition) => condition.op));

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const rowOf = (filter: PresetFilter): FilterRow => ({
  path: filter.path,
  op: filter.op,
  values: filter.op === "exists" ? [] : filter.op === "in" ? filter.value : [filter.value],
});

const scalarText = (value: unknown) =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : null;

const readRow = (item: unknown): FilterRow | null => {
  if (!isMap(item) || typeof item.path !== "string" || !CONDITIONS.has(item.op)) return null;
  const op = item.op as FilterCondition;
  if (op === "exists") return { path: item.path, op, values: [] };
  const list = Array.isArray(item.value) ? item.value : [item.value ?? ""];
  const values = list.map(scalarText);
  if (values.some((value) => value === null)) return null;
  return { path: item.path, op, values: values as string[] };
};

const placeholders = (text: string) => [...text.matchAll(PLACEHOLDER)].map((match) => match[1]!);

const presetFields = (preset: AutomationPreset) => [
  ...preset.filters.map((filter) => filter.path),
  ...placeholders(
    [preset.prompt, preset.sessionKey ?? "", ...Object.values(preset.dedupe ?? {})].join("\n"),
  ),
];

export const readFileFilters = (text: string): FileFilters => {
  const match = FRONTMATTER.exec(text.replace(/^﻿/, ""));
  if (match === null) return { kind: "unreadable", reason: "The file needs its frontmatter." };
  let parsed: unknown;
  try {
    parsed = Yaml.parse(match[1] ?? "");
  } catch {
    return { kind: "unreadable", reason: "Fix the file's YAML to edit filters here." };
  }
  if (!isMap(parsed)) return { kind: "none" };
  const on = parsed.on;
  // A report task may write `on` as a schedule string; its filters stay in the text.
  if (on !== undefined && on !== null && !isMap(on)) return { kind: "none" };
  const webhook = isMap(on) ? on.webhook : undefined;
  if (webhook === undefined && parsed.action !== "report") return { kind: "none" };
  const block = isMap(webhook) ? webhook : {};
  const preset =
    typeof block.preset === "string"
      ? (AUTOMATION_PRESETS.find((item) => item.id === block.preset) ?? null)
      : null;
  const listed = block.filters ?? [];
  if (!Array.isArray(listed)) {
    return { kind: "unreadable", reason: "`on.webhook.filters` must be a list." };
  }
  const rows: FilterRow[] = [];
  for (const [index, item] of listed.entries()) {
    const row = readRow(item);
    if (row === null) {
      return {
        kind: "unreadable",
        reason: `Filter ${index + 1} needs a path, an op and a value; fix it in the text.`,
      };
    }
    rows.push(row);
  }
  const fields = new Set([
    ...(preset === null ? [] : presetFields(preset)),
    ...placeholders(match[2] ?? ""),
  ]);
  return {
    kind: "webhook",
    preset,
    locked: preset?.filters.map(rowOf) ?? [],
    rows,
    fields: [...fields].sort(),
  };
};

const filterOf = (row: FilterRow) =>
  row.op === "exists"
    ? { path: row.path, op: row.op }
    : { path: row.path, op: row.op, value: row.op === "in" ? row.values : (row.values[0] ?? "") };

/** The text with `on.webhook.filters` set to the rows; everything else stays as written. */
export const writeFileFilters = (text: string, rows: ReadonlyArray<FilterRow>): string => {
  const source = text.replace(/^﻿/, "");
  const match = FRONTMATTER.exec(source);
  if (match === null) return text;
  const document = Yaml.parseDocument(match[1] ?? "");
  if (document.errors.length > 0) return text;
  if (document.has("on") && !Yaml.isMap(document.get("on"))) return text;
  if (!Yaml.isMap(document.getIn(["on", "webhook"])))
    document.setIn(["on", "webhook"], document.createNode({}));
  if (rows.length === 0) {
    document.deleteIn(["on", "webhook", "filters"]);
  } else {
    const node = document.createNode(rows.map(filterOf));
    Yaml.visit(node, {
      Map: (_key, map) => {
        map.flow = true;
      },
      Seq: (_key, seq) => {
        if (seq !== node) seq.flow = true;
      },
    });
    document.setIn(["on", "webhook", "filters"], node);
  }
  const frontmatter = document
    .toString({ lineWidth: 0, flowCollectionPadding: false })
    .replace(/\n$/, "");
  const start = source.indexOf("\n") + 1;
  return source.slice(0, start) + frontmatter + source.slice(start + (match[1] ?? "").length);
};
