/**
 * Marks provider sessions a scheduled task's run starts (ZM-SEAMS.md), so hooks and commands in
 * them can tell automation from chat. A live process keeps the env of the run that started it.
 */
import type { ScheduledTaskId } from "@t3tools/contracts";

export const SCHEDULED_TASK_ENV = "T3CODE_SCHEDULED_TASK_ID";
export const RUN_KIND_ENV = "T3CODE_RUN_KIND";

export const scheduledRunEnvironment = (
  scheduledTaskId: ScheduledTaskId | undefined,
): Readonly<Record<string, string>> =>
  scheduledTaskId === undefined
    ? {}
    : { [SCHEDULED_TASK_ENV]: scheduledTaskId, [RUN_KIND_ENV]: "scheduled" };

/** Codex's per-thread shell config, since one app-server process serves many threads. */
export const codexScheduledRunConfig = (
  scheduledTaskId: ScheduledTaskId | undefined,
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    Object.entries(scheduledRunEnvironment(scheduledTaskId)).map(([key, value]) => [
      `shell_environment_policy.set.${key}`,
      value,
    ]),
  );
