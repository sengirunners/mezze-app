import type {
  OrchestrationV2TurnItem,
  ScheduledTask,
  ScheduledTaskSchedule,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { nextScheduledRunAt } from "../../scheduledTasks/Schedule.ts";

const MINUTE_MS = 60_000;
const FIRST_RETRY_MS = 5 * MINUTE_MS;
const MAX_RETRY_MS = 60 * MINUTE_MS;
const GIVE_UP_AFTER_MS = 12 * 60 * MINUTE_MS;

export const isOfflineError = (error: string | null | undefined): boolean =>
  error != null &&
  /\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET)\b|\bconnection[ -]reset\b|\bsocket hang up\b/i.test(
    error,
  );

// Items a run can leave without doing anything a re-run would repeat.
const QUIET_TURN_ITEMS: ReadonlySet<string> = new Set([
  "user_message",
  "error",
  "system_notice",
  "notification",
  "reasoning",
  "checkpoint",
  "compaction",
  "thread_created",
  "run_interrupt_request",
  "run_interrupt_result",
]);

// Orchestrator.ts adds this item before a worktree launch's provider starts.
const WORKSPACE_PREPARATION_INPUT = "Preparing workspace";

/** An item by its type and, from its payload, an assistant reply's text or a command's input. */
export const isQuietItem = (item: {
  readonly type: string;
  readonly text?: string | null | undefined;
  readonly input?: string | null | undefined;
}): boolean =>
  QUIET_TURN_ITEMS.has(item.type) ||
  // Claude Code reports an unreachable API as a synthetic assistant reply.
  (item.type === "assistant_message" && isOfflineError(item.text)) ||
  (item.type === "command_execution" && item.input === WORKSPACE_PREPARATION_INPUT);

const isQuiet = (item: OrchestrationV2TurnItem): boolean =>
  isQuietItem({
    type: item.type,
    text: item.type === "assistant_message" ? item.text : null,
    input: item.type === "command_execution" ? item.input : null,
  });

export const didWork = (
  runId: string,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
): boolean => turnItems.some((item) => item.runId === runId && !isQuiet(item));

/** The latest regular occurrence at or before `atMs`; `now` carries the zone times of day are read in. */
const regularSlotAtOrBefore = (
  schedule: ScheduledTaskSchedule,
  atMs: number,
  now: DateTime.DateTime,
): number | null => {
  if (schedule.type === "once") {
    const runAtMs = Date.parse(schedule.runAt);
    return runAtMs <= atMs ? runAtMs : null;
  }
  if (schedule.type !== "fixed_time") return null;
  let slot: number | null = null;
  let cursor = DateTime.add(now, {
    milliseconds: atMs - DateTime.toEpochMillis(now) - 8 * 24 * 60 * MINUTE_MS,
  });
  for (let step = 0; step < 16; step += 1) {
    const next = nextScheduledRunAt(schedule, cursor);
    if (next === null || DateTime.toEpochMillis(next) > atMs) break;
    slot = DateTime.toEpochMillis(next);
    cursor = next;
  }
  return slot;
};

/**
 * When to retry a scheduled run that failed offline, or null to fall back to the regular next run.
 * Each retry waits as long as the outage has lasted (5 minutes up to an hour). Retries stop 12 hours
 * after the missed run, before a daily task's next regular occurrence.
 */
export const offlineRetryAt = (input: {
  readonly task: Pick<ScheduledTask, "enabled" | "schedule">;
  readonly trigger: "scheduled" | "manual" | "webhook";
  readonly dueAt: string | null;
  readonly error: string | null;
  readonly now: DateTime.DateTime;
}): string | null => {
  const { task, now } = input;
  if (
    !task.enabled ||
    input.trigger !== "scheduled" ||
    input.dueAt === null ||
    !isOfflineError(input.error)
  )
    return null;
  const nowMs = DateTime.toEpochMillis(now);
  const missedAt = regularSlotAtOrBefore(task.schedule, Date.parse(input.dueAt), now);
  if (missedAt === null) return null;
  const outageMs = nowMs - missedAt;
  if (outageMs >= GIVE_UP_AFTER_MS) return null;
  return DateTime.formatIso(
    DateTime.makeUnsafe(nowMs + Math.min(Math.max(outageMs, FIRST_RETRY_MS), MAX_RETRY_MS)),
  );
};

/**
 * The time a due run's lateness is judged against, or null for an offline retry that may still run
 * late. A regular due time is its own; a retry is judged by a later occurrence that overtook it, or
 * by its own time once retries have given up on the missed run.
 */
export const lateAgainst = (
  schedule: ScheduledTaskSchedule,
  dueAt: DateTime.DateTime,
  now: DateTime.DateTime,
): DateTime.DateTime | null => {
  if (schedule.type !== "fixed_time") return dueAt;
  const dueMs = DateTime.toEpochMillis(dueAt);
  const nowMs = DateTime.toEpochMillis(now);
  const missedAt = regularSlotAtOrBefore(schedule, dueMs, now);
  if (missedAt === dueMs) return dueAt;
  const latest = regularSlotAtOrBefore(schedule, nowMs, now);
  if (latest !== null && latest > dueMs) return DateTime.makeUnsafe(latest);
  return missedAt !== null && nowMs - missedAt >= GIVE_UP_AFTER_MS ? dueAt : null;
};
