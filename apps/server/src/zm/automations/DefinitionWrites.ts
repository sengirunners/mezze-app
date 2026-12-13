/**
 * Every change the automations brick makes to what a task is (its file, prompt, owner, signal,
 * off switch). Today's only implementation writes the local scheduler and meta; a store of record
 * elsewhere provides this tag instead.
 */
import {
  type ScheduledTask,
  type ScheduledTaskError,
  ScheduledTaskId,
  type ScheduledTaskUpsertInput,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import type { AutomationFields } from "./automationFile.ts";
import * as AutomationStore from "./AutomationStore.ts";

/** A task's fields as an upsert that changes nothing; a webhook keeps its token and secret. */
export const upsertOf = (task: ScheduledTask): AutomationFields => ({
  title: task.title,
  prompt: task.prompt,
  enabled: task.enabled,
  schedule: task.schedule.type === "webhook" ? { type: "webhook" } : task.schedule,
  projectId: task.projectId,
  threadId: task.threadId,
  workspaceStrategy: task.workspaceStrategy,
  modelSelection: task.modelSelection,
  runtimeMode: task.runtimeMode,
  interactionMode: task.interactionMode,
});

export const makeLocal = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const withSql = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    Effect.provideService(effect, SqlClient.SqlClient, sql);

  const patchMeta = Effect.fn("zm.automations.definitions.patchMeta")(function* (
    taskId: string,
    patch: Partial<AutomationStore.AutomationMeta>,
  ) {
    const { meta } = yield* withSql(AutomationStore.readMeta(taskId));
    yield* withSql(AutomationStore.writeMeta(taskId, { ...meta, ...patch }));
  });

  return {
    /** Whether a write can land now; a repair asks before it spends its day on one. */
    ready: (_taskId: string) => Effect.succeed(true),

    /** Creates the task, or replaces an existing one, from a read file. */
    putFile: Effect.fn("zm.automations.definitions.putFile")(function* (input: {
      readonly existing: ScheduledTask | null;
      readonly fields: AutomationFields;
      readonly meta: AutomationStore.AutomationMeta;
      readonly origin?: Pick<ScheduledTaskUpsertInput, "createdBy" | "creationSource"> | undefined;
    }) {
      const { task } = yield* scheduledTasks.upsert({
        ...input.fields,
        ...(input.existing === null
          ? (input.origin ?? {})
          : { id: ScheduledTaskId.make(input.existing.id), requireExisting: true }),
      });
      yield* withSql(AutomationStore.writeMeta(task.id, input.meta));
      return task;
    }),

    describe: (taskId: string, description: string | null) => patchMeta(taskId, { description }),

    /**
     * A repair's or a digest's new prompt. `enable` (a repair) turns the task on in the same
     * write, so a refused enable saves no prompt either.
     */
    editPrompt: Effect.fn("zm.automations.definitions.editPrompt")(function* (
      task: ScheduledTask,
      prompt: string,
      options?: { readonly enable: true },
    ) {
      yield* scheduledTasks.upsert({
        ...upsertOf(task),
        prompt,
        ...(options?.enable ? { enabled: true } : {}),
        id: task.id,
        requireExisting: true,
      });
    }),

    /** A decision turned the task off. */
    retire: Effect.fn("zm.automations.definitions.retire")(function* (task: ScheduledTask) {
      if (task.enabled) yield* scheduledTasks.setEnabled({ id: task.id, enabled: false });
    }),

    /** A fix agent said the job reports to this bead. */
    setSignal: (taskId: string, signal: string) => patchMeta(taskId, { signal }),

    /** The owner bead Z3 filed for a task that named none. */
    setOwner: (taskId: string, owner: string) => patchMeta(taskId, { owner }),
  };
});

/** A store of record elsewhere may refuse any write (zm unreachable, a conflict). */
export type Refusable<S> = {
  readonly [K in keyof S]: S[K] extends (
    ...args: infer P
  ) => Effect.Effect<infer A, infer E, infer R>
    ? (...args: P) => Effect.Effect<A, E | ScheduledTaskError, R>
    : S[K];
};

export class DefinitionWrites extends Context.Service<
  DefinitionWrites,
  Refusable<Effect.Success<typeof makeLocal>>
>()("t3/zm/automations/DefinitionWrites") {}
