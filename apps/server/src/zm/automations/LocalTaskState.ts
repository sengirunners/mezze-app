/**
 * What the automations brick does to a task on this machine without changing what the task is:
 * Z3's pause, its undo, the DST re-save and a run. These never leave the machine that fires it.
 */
import type { ScheduledTask, ScheduledTaskError, ScheduledTaskId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as AutomationStore from "./AutomationStore.ts";
import { sameSchedule, scheduleTextIsCurrent } from "./automationFile.ts";
import { type Refusable, upsertOf } from "./DefinitionWrites.ts";
import type { CompiledSchedule } from "./schedule.ts";

/**
 * The DST re-save against what is stored now, not the caller's earlier read: a save that landed
 * in between keeps its fields (a `share: off` stays off), and one that changed the schedule
 * compiled its own, so the re-save steps aside.
 */
export const resaveCurrent = Effect.fn("zm.automations.local.resaveCurrent")(function* (
  inner: ScheduledTaskService.ScheduledTaskService["Service"],
  db: <A, E>(
    effect: Effect.Effect<A, E, SqlClient.SqlClient>,
  ) => Effect.Effect<A, E | ScheduledTaskError>,
  read: { readonly task: ScheduledTask; readonly meta: AutomationStore.AutomationMeta },
  schedule: CompiledSchedule,
) {
  const task = (yield* inner.list()).tasks.find((candidate) => candidate.id === read.task.id);
  const { meta } = yield* db(AutomationStore.readMeta(read.task.id));
  if (
    task === undefined ||
    meta.scheduleText !== read.meta.scheduleText ||
    meta.scheduleTimezone !== read.meta.scheduleTimezone ||
    !scheduleTextIsCurrent(task, meta) ||
    sameSchedule(task.schedule, schedule)
  ) {
    return;
  }
  yield* inner.upsert({ ...upsertOf(task), schedule, id: task.id, requireExisting: true });
  yield* db(AutomationStore.writeMeta(task.id, { ...meta, compiledSchedule: schedule }));
});

export const makeLocal = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const withSql = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    Effect.provideService(effect, SqlClient.SqlClient, sql);

  return {
    /** Stamped first, so heal never reads the pause as a person's. */
    autoPause: Effect.fn("zm.automations.local.autoPause")(function* (
      taskId: ScheduledTaskId,
      at: string,
    ) {
      yield* withSql(AutomationStore.markAutoPaused(taskId, at));
      yield* scheduledTasks.setEnabled({ id: taskId, enabled: false });
    }),

    /** Ends Z3's pause; on first, so a refused enable leaves the pause stamped. */
    resume: Effect.fn("zm.automations.local.resume")(function* (taskId: ScheduledTaskId) {
      yield* scheduledTasks.setEnabled({ id: taskId, enabled: true });
      yield* withSql(AutomationStore.resetHealth(taskId));
    }),

    /** The same schedule text compiled again after an offset change. */
    resaveSchedule: Effect.fn("zm.automations.local.resaveSchedule")(function* (
      task: ScheduledTask,
      meta: AutomationStore.AutomationMeta,
      schedule: CompiledSchedule,
    ) {
      yield* resaveCurrent(scheduledTasks, withSql, { task, meta }, schedule);
    }),

    runNow: (taskId: ScheduledTaskId) => scheduledTasks.runNow({ id: taskId }),
  };
});

export class LocalTaskState extends Context.Service<
  LocalTaskState,
  Refusable<Effect.Success<typeof makeLocal>>
>()("t3/zm/automations/LocalTaskState") {}
