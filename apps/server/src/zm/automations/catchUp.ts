/**
 * `catch-up: <duration>` (zm-eakh.16.37): a missed time-of-day firing runs once, late, while the
 * newest missed slot is inside the window; past it upstream's skip stands.
 */
import type { ScheduledTask, ScheduledTaskSchedule } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { isSameSchedule, nextScheduledRunAt } from "../../scheduledTasks/Schedule.ts";
import type { AutomationMeta } from "./AutomationStore.ts";
import { compileSchedule, parseDuration, slotAfter } from "./schedule.ts";

/** Upstream's grace for a late time-of-day firing; a window never shortens it. */
export const UPSTREAM_GRACE_MS = 10 * 60_000;

/** The `catch-up` window in milliseconds (at least upstream's 10 minutes), or null when unset. */
export const catchUpMs = (meta: Pick<AutomationMeta, "catchUp">): number | null => {
  const ms = meta.catchUp === null ? undefined : parseDuration(meta.catchUp);
  return ms === undefined ? null : Math.max(ms, UPSTREAM_GRACE_MS);
};

/** The walk starts at most a week back, so a daily slot is found in eight steps. */
const WALK_LIMIT = 16;
const WEEK_MS = 7 * 86_400_000;

/**
 * The newest slot after `from` and at or before `now`, or null. Walks in `now`'s zone, the zone
 * upstream reads times of day in, and never more than a week back.
 */
export const newestSlot = (
  schedule: ScheduledTaskSchedule,
  from: DateTime.DateTime,
  now: DateTime.DateTime,
): DateTime.DateTime | null => {
  const nowMs = DateTime.toEpochMillis(now);
  const zoned = (at: DateTime.DateTime) =>
    DateTime.isZoned(now) ? DateTime.setZone(at, now.zone) : at;
  const weekAgo = DateTime.subtract(now, { milliseconds: WEEK_MS });
  let newest: DateTime.DateTime | null = null;
  let cursor = zoned(
    DateTime.toEpochMillis(from) < DateTime.toEpochMillis(weekAgo) ? weekAgo : from,
  );
  for (let step = 0; step < WALK_LIMIT; step += 1) {
    const next = nextScheduledRunAt(schedule, cursor);
    if (next === null || DateTime.toEpochMillis(next) > nowMs) break;
    newest = next;
    cursor = next;
  }
  return newest;
};

/**
 * What a zoned task's text compiles to now, when the stored schedule is out of date (an offset
 * changed since it was saved and the automations loop has not re-saved it yet), else null. Until
 * the re-save its stored slots are an offset off, so catch-up leaves that firing to upstream's
 * rule rather than judge a slot it cannot place; the re-save places it (`placeRecompiledRun`).
 */
export const recompiledSchedule = (
  task: Pick<ScheduledTask, "title" | "schedule">,
  meta: Pick<AutomationMeta, "scheduleText" | "scheduleTimezone" | "compiledSchedule">,
  localZone: string,
  nowMs: number,
): ScheduledTaskSchedule | null => {
  if (meta.scheduleTimezone === null || meta.scheduleText === null) return null;
  const stored = meta.compiledSchedule as ScheduledTaskSchedule | undefined;
  // A schedule edited outside the file no longer follows its text.
  if (stored === undefined || !isSameSchedule(task.schedule, stored)) return null;
  const compiled = compileSchedule(meta.scheduleText, { name: task.title, localZone, nowMs });
  if (!compiled.ok || isSameSchedule(compiled.schedule, task.schedule)) return null;
  return compiled.schedule;
};

/**
 * Whether a due time-of-day firing is skipped under a `catch-up` window: on time is upstream's to
 * run; a late one runs while the newest slot is inside the window (several missed slots run once,
 * since the run moves the task to its next slot after now).
 */
export const isMissedUnderCatchUp = (input: {
  readonly schedule: ScheduledTaskSchedule;
  readonly dueAt: DateTime.DateTime;
  readonly now: DateTime.DateTime;
  readonly windowMs: number;
}): boolean => {
  const { schedule, dueAt, now, windowMs } = input;
  if (schedule.type !== "fixed_time") return false;
  if (DateTime.toEpochMillis(now) - DateTime.toEpochMillis(dueAt) <= UPSTREAM_GRACE_MS) {
    return false;
  }
  return newestSlot(schedule, DateTime.subtract(now, { milliseconds: windowMs }), now) === null;
};

/**
 * A run the old offset started this long before a true slot ran that slot: an offset moves a
 * stored time by an hour (half an hour in a few zones), and a late start adds minutes.
 */
const RAN_EARLY_MS = 2 * 3_600_000;

/**
 * The next run for a zoned schedule re-saved after an offset change: from the last run, the newest
 * true slot past while inside the window (else the next), never a slot the last run began up to
 * two hours before (the old offset ran it).
 */
export const placeRecompiledRun = (input: {
  readonly text: string;
  readonly name: string;
  readonly localZone: string;
  readonly nowMs: number;
  readonly lastRunAtMs: number | null;
  readonly createdAtMs: number;
  readonly windowMs: number;
}): number | null => {
  const { nowMs, lastRunAtMs } = input;
  const ranByOldOffset = (slot: number) =>
    lastRunAtMs !== null && slot > lastRunAtMs && slot - lastRunAtMs <= RAN_EARLY_MS;
  let cursor = Math.max(lastRunAtMs ?? input.createdAtMs, nowMs - WEEK_MS);
  let newestPast: number | null = null;
  for (let step = 0; step < WALK_LIMIT; step += 1) {
    const slot = slotAfter(input.text, input, cursor);
    if (slot === null) return null;
    cursor = slot;
    if (ranByOldOffset(slot)) continue;
    if (slot <= nowMs) {
      newestPast = slot;
      continue;
    }
    return newestPast !== null && nowMs - newestPast <= input.windowMs ? newestPast : slot;
  }
  return null;
};
