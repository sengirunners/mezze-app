/**
 * The dry run before automations move to zm records: each task is written as its file, split into
 * a record, joined back and compiled twice, against the task and as if its row were lost. Writes
 * nothing anywhere.
 */
import {
  type ScheduledTask,
  scheduledTaskThreadMode,
  type ScheduledTaskThreadMode,
} from "@t3tools/contracts";
import type { AutomationRecordContent } from "@t3tools/zm-client/automationRecords";

import type { MetaRow } from "./AutomationStore.ts";
import { type ReadResult, scheduleTextIsCurrent } from "./automationFile.ts";
import { agreedHash, type AutomationHold, compileRecord, recordOf, zmRefusal } from "./record.ts";

export interface CompileContext {
  readonly localZone: string;
  readonly cloudNames: ReadonlyArray<string>;
  readonly nowMs: number;
}

const canonical = (value: unknown): string =>
  JSON.stringify(value ?? null, (_key, item: unknown) =>
    typeof item === "object" && item !== null && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );

/** A schedule as the scheduler reads it: one spelling of an instant, no empty optional keys or lists. */
const scheduleKey = (schedule: unknown) =>
  typeof schedule === "object" && schedule !== null
    ? canonical(
        Object.fromEntries(
          Object.entries(schedule)
            .filter(([, value]) => value != null && !(Array.isArray(value) && value.length === 0))
            .map(([key, value]) => [key, key === "runAt" ? Date.parse(String(value)) : value]),
        ),
      )
    : canonical(schedule);

const SCHEDULE_TEXT_KEYS: ReadonlySet<string> = new Set([
  "scheduleText",
  "scheduleSpec",
  "scheduleTimezone",
  "compiledSchedule",
]);

const TASK_KEYS = [
  "title",
  "prompt",
  "enabled",
  "projectId",
  "workspaceStrategy",
  "modelSelection",
  "runtimeMode",
  "interactionMode",
] as const;

/**
 * Upstream's choice for a mode the input leaves out (ScheduledTaskService.resolveThreadMode),
 * without its project-move rule: a dry run never moves a task.
 */
const resolvedMode = (
  input: {
    readonly threadId?: string | null | undefined;
    readonly threadMode?: ScheduledTaskThreadMode | undefined;
  },
  existing: ScheduledTask | null,
): ScheduledTaskThreadMode => {
  if (input.threadMode !== undefined) return input.threadMode;
  const stored = existing === null ? "new_thread" : scheduledTaskThreadMode(existing);
  return stored === "new_thread" && input.threadId != null ? "continue" : stored;
};

/**
 * What a record compiled over `existing` (or as a new task) would change against `task` and
 * `meta`: the differing keys, `meta.<key>` for meta, or the read error.
 */
const compileDiff = (
  task: ScheduledTask,
  meta: MetaRow["meta"],
  read: ReadResult,
  existing: ScheduledTask | null,
): ReadonlyArray<string> => {
  if (!read.ok) return [`unreadable: ${read.error}`];
  const { input } = read;
  const mode = resolvedMode(input, existing);
  const threadId = mode === "new_thread" ? null : (input.threadId ?? existing?.threadId ?? null);
  const diff: string[] = TASK_KEYS.filter((key) => canonical(input[key]) !== canonical(task[key]));
  if (scheduleKey(input.schedule) !== scheduleKey(task.schedule)) diff.push("schedule");
  if (threadId !== task.threadId) diff.push("threadId");
  if (mode !== scheduledTaskThreadMode(task)) diff.push("threadMode");
  // A task made or rescheduled outside the file (upstream's form, MCP) gets its schedule's text
  // written fresh; the stored text was not in use, nor a catch-up off a time-of-day schedule.
  const textFilledIn =
    (meta.scheduleText === null || !scheduleTextIsCurrent(task, meta)) &&
    scheduleKey(input.schedule) === scheduleKey(task.schedule);
  const before = new Map(Object.entries(meta));
  const after = new Map(Object.entries(read.meta));
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    if (textFilledIn && SCHEDULE_TEXT_KEYS.has(key)) continue;
    if (key === "catchUp" && task.schedule.type !== "fixed_time" && after.get(key) == null)
      continue;
    if (canonical(before.get(key)) !== canonical(after.get(key))) diff.push(`meta.${key}`);
  }
  return diff;
};

/** Z3's own pause is the only hold before the switch. */
const holdOf = (task: ScheduledTask, row: MetaRow): AutomationHold =>
  !task.enabled && row.autoPausedAt !== null ? "auto" : null;

const offWhy = (task: ScheduledTask, row: MetaRow) =>
  row.autoPausedAt !== null
    ? "paused by Mezze after failures"
    : task.schedule.type === "once" && task.lastRunAt !== null
      ? "one-time job that ran"
      : "turned off by a person";

/** A rebuilt row may only lose the thread its first run bound. */
const REBUILD_MAY_DIFFER: ReadonlySet<string> = new Set(["threadId"]);

export const dryRunTask = (task: ScheduledTask, row: MetaRow, context: CompileContext) => {
  const hold = holdOf(task, row);
  // As zm stores and answers it.
  const record: AutomationRecordContent = JSON.parse(
    JSON.stringify(recordOf(task, row.meta, { autoPausedAt: row.autoPausedAt, hold })),
  );
  // As zm's answer is applied here, over the stored meta (ZmDefinitionStore's compile).
  const compiled = (existing: ScheduledTask | null) =>
    compileDiff(
      task,
      row.meta,
      compileRecord(record, record.enabled && hold === null, row.meta, { existing, ...context }),
      existing,
    );
  const kept = compiled(task);
  const rebuilt = compiled(null);
  const zmRefuses =
    zmRefusal(record) ??
    (/^[\x21-\x7e]{1,200}$/.test(task.id) ? null : "task id is not 1-200 printable characters");
  return {
    taskId: task.id,
    title: task.title,
    schedule: task.schedule.type,
    action: row.meta.action,
    team: row.meta.team,
    enabled: task.enabled,
    intent: record.enabled,
    hold,
    agreedHash: agreedHash(record),
    nextRunAt: task.nextRunAt,
    offWhy: task.enabled ? null : offWhy(task, row),
    keptDiff: kept,
    rebuiltDiff: rebuilt,
    zmRefuses,
    // Kept only in the task's row: a rebuilt webhook also gets a new URL and needs its secret.
    rebuildLoses: [
      "created by",
      "run history",
      ...(task.schedule.type === "webhook"
        ? ["webhook URL", ...(task.schedule.signature == null ? [] : ["signing secret"])]
        : []),
    ],
    ok:
      zmRefuses === null &&
      kept.length === 0 &&
      rebuilt.every((key) => REBUILD_MAY_DIFFER.has(key)),
  };
};

const countBy = <T>(items: ReadonlyArray<T>, key: (item: T) => string) => {
  const counts: Record<string, number> = {};
  for (const item of items) counts[key(item)] = (counts[key(item)] ?? 0) + 1;
  return counts;
};

/** The whole report; `ok` only when every task round-trips. */
export const dryRun = (
  tasks: ReadonlyArray<ScheduledTask>,
  metas: ReadonlyMap<string, MetaRow>,
  emptyRow: MetaRow,
  context: CompileContext,
  /** Rows that did not decode as a task, by id. */
  unreadable: ReadonlyArray<{ readonly taskId: string; readonly error: string }> = [],
) => {
  const rows = tasks.map((task) => dryRunTask(task, metas.get(task.id) ?? emptyRow, context));
  return {
    ok: unreadable.length === 0 && rows.every((row) => row.ok),
    unreadable,
    total: rows.length,
    bySchedule: countBy(rows, (row) => row.schedule),
    byAction: countBy(rows, (row) => row.action),
    // No slug has a space, so "this machine" names no project.
    byTeam: countBy(rows, (row) => row.team ?? "this machine"),
    byEnabled: countBy(rows, (row) => (row.enabled ? "on" : "off")),
    byHold: countBy(rows, (row) => row.hold ?? "none"),
    off: rows
      .filter((row) => !row.enabled)
      .map(({ taskId, title, offWhy: why }) => ({ taskId, title, why })),
    nextRuns: rows.map(({ taskId, nextRunAt }) => ({ taskId, nextRunAt })),
    problems: rows
      .filter((row) => !row.ok)
      .map(({ taskId, title, keptDiff, rebuiltDiff, zmRefuses }) => ({
        taskId,
        title,
        keptDiff,
        rebuiltDiff,
        zmRefuses,
      })),
    tasks: rows,
  };
};
