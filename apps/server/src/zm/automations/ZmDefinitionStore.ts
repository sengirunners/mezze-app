/**
 * `zm` mode's store of record: a definition write goes to the home's zm record, then returns once
 * applied here. Apply (compile, upsert under the task's id, meta, then the link row as its commit
 * marker) is the one local writer of a definition. A stop never waits on zm: it is held.
 */
import {
  type ScheduledTask,
  ScheduledTaskError,
  ScheduledTaskId,
  type ScheduledTaskUpsertInput,
} from "@t3tools/contracts";
import {
  type AutomationRecordContent,
  contentOf,
  type ZmAutomationRecord,
  type ZmAutomationRecords,
} from "@t3tools/zm-client/automationRecords";
import { AUTOMATION_SECRET_MISSING } from "@t3tools/zm-client/rpc";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import type * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import { CloudRunTarget } from "../cloudRuns/contract.ts";
import type { AutomationFields } from "./automationFile.ts";
import * as AutomationStore from "./AutomationStore.ts";
import * as RecordLinks from "./RecordLinks.ts";
import type { DefinitionWrites } from "./DefinitionWrites.ts";
import { ZM_CALL_TIMEOUT, type HomeClaimShape } from "./HomeClaim.ts";
import { agreedHash, compileRecord, recordOf, recordPatch, zmRefusal } from "./record.ts";
import { projectOf, taskProject } from "./StoreMode.ts";

export const ZM_DOWN = "zm unreachable, not saved.";
export const IMPORTING = "Automations are being imported into zm; try again shortly.";
export const NOT_HOME =
  "This install does not hold the automations home, so it can't change tasks.";
const NOT_LINKED =
  "This task has no zm record yet, so it can't be changed here; send it to zm first.";
export const NO_PROJECT =
  "This job is kept on this machine: its file names no team on this install's list.";
export const IN_CONFLICT =
  "This task changed both here and in zm; pick which version to keep before editing it.";
/** Why no definition write can land now, whatever it says. */
const CANNOT_WRITE_NOW = new Set([
  ZM_DOWN,
  IMPORTING,
  NOT_HOME,
  NOT_LINKED,
  IN_CONFLICT,
  NO_PROJECT,
]);
export const SECRET_MISSING = AUTOMATION_SECRET_MISSING;

type Records = Pick<ZmAutomationRecords, "list" | "get" | "create" | "patch" | "remove">;

type UpsertSignature = NonNullable<
  Extract<AutomationFields["schedule"], { readonly type: "webhook" }>["signature"]
>;

/** A webhook's signing secret: kept in memory for the one apply after the record write. */
export interface SecretCarry {
  readonly secret?: UpsertSignature["secret"];
  readonly secretRef?: UpsertSignature["secretRef"];
}

export type ApplyResult =
  | { readonly _tag: "applied"; readonly task: ScheduledTask }
  | { readonly _tag: "refused"; readonly error: string };

const taskError = (message: string, taskId?: string, cause?: unknown) =>
  new ScheduledTaskError({
    message,
    ...(taskId === undefined ? {} : { taskId: ScheduledTaskId.make(taskId) }),
    ...(cause === undefined ? {} : { cause }),
  });

/** What a failed zm call means to the person whose write it was. */
export const zmFailure = (error: { readonly _tag: string; readonly message?: unknown }) =>
  error._tag === "TimeoutError" ||
  (error._tag === "ZmError" &&
    "reason" in error &&
    (error.reason === "not_installed" || error.reason === "timed_out"))
    ? ZM_DOWN
    : `zm refused, not saved: ${String(error.message ?? error._tag)}`;

export const UNCONFIRMED =
  "zm did not confirm this save in time. If zm took it, the task appears here shortly; saving again makes no second task.";
/** A disable that landed here alone: why the rest of its save did not. */
const stoppedNotSaved = (why: string) =>
  `Turned off here; the rest of this save was not saved: ${why}`;
/** zm took a save that turns the task off, and this machine could not apply it. */
const stoppedNotApplied = (why: string) =>
  `Turned off here; zm saved the rest, but this machine could not apply it: ${why}`;

/** A failure after which zm may still have done the write. */
const isAmbiguous = (error: { readonly _tag: string }) =>
  error._tag === "TimeoutError" ||
  (error._tag === "ZmError" &&
    "reason" in error &&
    (error.reason === "timed_out" || error.reason === "unexpected_output"));

const PLACEHOLDER = {
  createdBy: "user",
  creationSource: "web",
  createdAt: "1970-01-01T00:00:00.000Z",
  updatedAt: "1970-01-01T00:00:00.000Z",
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
} as const;

/** Upsert fields as the task they would save, for the codec; secrets never reach it. */
export const taskOf = (
  fields: AutomationFields,
  base: ScheduledTask | null,
  id: string,
): ScheduledTask => {
  const { schedule } = fields;
  const kept = base?.schedule.type === "webhook" ? base.schedule : undefined;
  const normal =
    schedule.type === "webhook"
      ? {
          type: "webhook" as const,
          signature:
            schedule.signature == null
              ? null
              : {
                  header: schedule.signature.header.toLowerCase(),
                  encoding: schedule.signature.encoding,
                  prefix: schedule.signature.prefix,
                },
          maxDeliveryAgeMinutes: schedule.maxDeliveryAgeMinutes ?? null,
          ...((schedule.dedupe ?? kept?.dedupe) === undefined
            ? {}
            : { dedupe: schedule.dedupe ?? kept?.dedupe }),
          ...((schedule.filters ?? kept?.filters) === undefined
            ? {}
            : { filters: schedule.filters ?? kept?.filters }),
        }
      : schedule;
  const threadMode = fields.threadMode ?? base?.threadMode;
  return {
    ...PLACEHOLDER,
    ...base,
    id: ScheduledTaskId.make(id),
    title: fields.title,
    prompt: fields.prompt,
    enabled: fields.enabled,
    schedule: normal as ScheduledTask["schedule"],
    projectId: fields.projectId,
    threadId:
      threadMode === "new_thread"
        ? null
        : fields.threadId === undefined
          ? (base?.threadId ?? null)
          : fields.threadId,
    ...(threadMode === undefined ? {} : { threadMode }),
    workspaceStrategy: fields.workspaceStrategy,
    modelSelection: fields.modelSelection,
    runtimeMode: fields.runtimeMode,
    interactionMode: fields.interactionMode,
  };
};

export const secretOf = (fields: AutomationFields): SecretCarry | undefined => {
  const { schedule } = fields;
  if (schedule.type !== "webhook" || schedule.signature == null) return undefined;
  const { secret, secretRef } = schedule.signature;
  return secret === undefined && secretRef === undefined ? undefined : { secret, secretRef };
};

const withSecret = (fields: AutomationFields, carry: SecretCarry | undefined): AutomationFields => {
  const { schedule } = fields;
  if (carry === undefined || schedule.type !== "webhook" || schedule.signature == null) {
    return fields;
  }
  return {
    ...fields,
    schedule: {
      ...schedule,
      signature: {
        ...schedule.signature,
        ...(carry.secret === undefined ? {} : { secret: carry.secret }),
        ...(carry.secretRef === undefined ? {} : { secretRef: carry.secretRef }),
      },
    },
  };
};

const isSigned = (fields: AutomationFields) =>
  fields.schedule.type === "webhook" && fields.schedule.signature != null;

/** What a writer changes, read from the task as it is now. */
export interface WriteEdit {
  /**
   * Runs once zm has answered and before the change is read: a person's enable ends an auto
   * hold here, so a refused write leaves the hold in place.
   */
  readonly prepare?: (
    task: ScheduledTask,
    link: RecordLinks.Link,
  ) => Effect.Effect<void, ScheduledTaskError>;
  readonly after: (
    task: ScheduledTask,
    row: AutomationStore.MetaRow,
    link: RecordLinks.Link,
  ) => Effect.Effect<
    {
      readonly content: AutomationRecordContent;
      readonly secret?: SecretCarry | undefined;
      /** The meta the person saved, when it differs from the row's (their `team`). */
      readonly local?: AutomationStore.AutomationMeta | undefined;
    },
    ScheduledTaskError
  >;
}

export interface CompileContext {
  readonly localZone: string;
  readonly nowMs: number;
  readonly cloudNames: ReadonlyArray<string>;
}

export const makeRecordStore = Effect.fn("zm.automations.recordStore.make")(function* (input: {
  readonly claim: HomeClaimShape;
  readonly inner: ScheduledTaskService.ScheduledTaskService["Service"];
  readonly records: Records;
  /** A fresh task id's suffix, as upstream mints `scheduled-task:<uuid>`. */
  readonly newId: Effect.Effect<string>;
  readonly cloudNames?: Effect.Effect<ReadonlyArray<string>> | undefined;
}) {
  const { claim, inner, records } = input;
  /** The list now, for `projectOf` and `taskProject`; read once per decision. */
  const listed = claim.projects.pipe(Effect.map((projects) => ({ projects })));
  const sql = yield* SqlClient.SqlClient;
  const lock = yield* Semaphore.make(1);
  const withSql = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    Effect.provideService(effect, SqlClient.SqlClient, sql);
  const db = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    withSql(effect).pipe(
      Effect.mapError((cause) =>
        taskError("Could not read or write automations.", undefined, cause),
      ),
    );
  const zm = <A, E>(effect: Effect.Effect<A, E>) => effect.pipe(Effect.timeout(ZM_CALL_TIMEOUT));

  const compileContext = Effect.gen(function* () {
    const names =
      input.cloudNames === undefined ? CloudRunTarget.literals : yield* input.cloudNames;
    return {
      localZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      nowMs: DateTime.toEpochMillis(yield* DateTime.now),
      cloudNames: names,
    } satisfies CompileContext;
  });

  const findTask = Effect.fn("zm.automations.recordStore.findTask")(function* (taskId: string) {
    const { tasks } = yield* inner.list();
    return tasks.find((task) => task.id === taskId) ?? null;
  });

  const localContent = (
    task: ScheduledTask,
    row: AutomationStore.MetaRow,
    hold: RecordLinks.LinkHold | null,
  ) => recordOf(task, row.meta, { autoPausedAt: row.autoPausedAt, hold });

  /**
   * Creates zm may have saved without saying so (it timed out), by project and name, until a
   * look settles them: a save again of that name in that project reuses the task id, so it
   * makes no second record. `local` is the person's meta, for the look that builds it; only a
   * look of the zm project the create went to settles it.
   */
  const unsure = new Map<
    string,
    {
      readonly taskId: string;
      readonly zmProject: string;
      readonly seq: number;
      readonly local: AutomationStore.AutomationMeta;
    }
  >();
  let unsureSeq = 0;
  const unsureKey = (projectId: string, name: string) => JSON.stringify([projectId, name]);
  const unsureLocal = (taskId: string) =>
    [...unsure.values()].find((entry) => entry.taskId === taskId)?.local;

  /** The task a record compiles to here, over the local meta it lands on, or why it can't. */
  const compile = Effect.fn("zm.automations.recordStore.compile")(function* (
    content: AutomationRecordContent,
    enabledHere: boolean,
    existing: ScheduledTask | null,
    local: AutomationStore.AutomationMeta | null,
  ) {
    return compileRecord(content, enabledHere, local, { existing, ...(yield* compileContext) });
  });

  const install = claim.install.pipe(Effect.map((current) => current.id));

  /** Applies one record to its task; the caller holds the lock. */
  const applyLocked = Effect.fn("zm.automations.recordStore.apply")(function* (
    record: ZmAutomationRecord,
    options: {
      readonly secret?: SecretCarry | undefined;
      readonly origin?: Pick<ScheduledTaskUpsertInput, "createdBy" | "creationSource"> | undefined;
      /** A person's save; any other apply lands on the stored meta. */
      readonly local?: AutomationStore.AutomationMeta | undefined;
    } = {},
  ) {
    const taskId = record.task_id;
    const existing = yield* findTask(taskId);
    const local =
      options.local ??
      (existing === null ? unsureLocal(taskId) : undefined) ??
      (yield* db(AutomationStore.readMeta(taskId))).meta;
    const previous =
      (yield* db(RecordLinks.readLink(taskId))) ??
      RecordLinks.newLink(taskId, record.id, record.project);
    if (previous.hold === "conflict") return { _tag: "refused", error: IN_CONFLICT } as ApplyResult;
    let hold = previous.hold;
    // The owner turned it off: a pause or a held stop has nothing left to keep off.
    if (!record.enabled && (hold === "auto" || hold === "stop")) {
      hold = null;
      yield* db(AutomationStore.resetHealth(taskId));
    }
    const refuse = (error: string) =>
      db(
        RecordLinks.writeLink({
          ...previous,
          recordId: record.id,
          zmProject: record.project,
          listedRev: record.rev,
          failedRev: record.rev,
          failedError: error.slice(0, 300),
          hold,
        }),
      ).pipe(Effect.as({ _tag: "refused", error } as ApplyResult));
    const read = yield* compile(
      contentOf(record),
      record.enabled && hold === null,
      existing,
      local,
    );
    if (!read.ok) return yield* refuse(read.error);
    const fields = withSecret(read.input, options.secret);
    if (existing === null && isSigned(fields) && secretOf(fields) === undefined) {
      return yield* refuse(SECRET_MISSING);
    }
    const saved = yield* Effect.result(
      inner.upsert({
        ...fields,
        id: ScheduledTaskId.make(taskId),
        ...(existing === null ? (options.origin ?? {}) : { requireExisting: true }),
      }),
    );
    if (saved._tag === "Failure") return yield* refuse(saved.failure.message);
    yield* db(AutomationStore.writeMeta(taskId, read.meta));
    const task = saved.success.task;
    const row = yield* db(AutomationStore.readMeta(taskId));
    yield* db(
      RecordLinks.writeLink({
        ...previous,
        recordId: record.id,
        zmProject: record.project,
        listedRev: record.rev,
        appliedRev: record.rev,
        appliedEnabled: record.enabled,
        failedRev: null,
        failedError: null,
        agreedHash: agreedHash(localContent(task, row, hold)),
        hold,
        holdRev: hold === null ? null : previous.holdRev,
        threadId: task.threadId,
        stale: false,
      }),
    );
    return { _tag: "applied", task } as ApplyResult;
  });

  const apply = (record: ZmAutomationRecord, options?: Parameters<typeof applyLocked>[1]) =>
    lock.withPermits(1)(applyLocked(record, options));

  /** The zm project a task's record is (or would be) in, or null for a job kept here. */
  const projectFor = Effect.fn("zm.automations.recordStore.projectFor")(function* (taskId: string) {
    const link = yield* db(RecordLinks.readLink(taskId));
    const { meta } = yield* db(AutomationStore.readMeta(taskId));
    return taskProject(yield* listed, { id: taskId }, meta, link);
  });

  /** Definition writes into a project wait for its import and need its claim. */
  const requireWritable = Effect.fn("zm.automations.recordStore.requireWritable")(function* (
    zmProject: string | null,
    taskId?: string,
  ) {
    if (zmProject === null) return yield* taskError(NO_PROJECT, taskId);
    if (!(yield* claim.mayWrite(zmProject))) return yield* taskError(NOT_HOME, taskId);
    if ((yield* db(RecordLinks.importDone(zmProject))) === null) {
      return yield* taskError(IMPORTING, taskId);
    }
    return zmProject;
  });

  const requireLink = Effect.fn("zm.automations.recordStore.requireLink")(function* (
    taskId: string,
  ) {
    const link = yield* db(RecordLinks.readLink(taskId));
    if (link === null) return yield* taskError(NOT_LINKED, taskId);
    if (link.stale) return yield* taskError(IMPORTING, taskId);
    if (link.hold === "conflict") return yield* taskError(IN_CONFLICT, taskId);
    return link;
  });

  const getRecord = (recordId: string, taskId: string) =>
    zm(records.get(recordId)).pipe(Effect.mapError((error) => taskError(zmFailure(error), taskId)));

  /** PATCH from the rev read; once more from a fresh read if zm moved meanwhile. */
  const patchRecord = Effect.fn("zm.automations.recordStore.patchRecord")(function* (
    record: ZmAutomationRecord,
    change: NonNullable<ReturnType<typeof recordPatch>>,
    taskId: string,
  ) {
    const id = yield* install;
    const once = (from: ZmAutomationRecord) =>
      zm(records.patch(from.id, { ...change, rev: from.rev, install: id }));
    const first = yield* Effect.result(once(record));
    if (first._tag === "Success") return first.success;
    if (first.failure._tag !== "ZmAutomationConflict") {
      return yield* taskError(zmFailure(first.failure), taskId);
    }
    const fresh = yield* getRecord(record.id, taskId);
    return yield* once(fresh).pipe(Effect.mapError((error) => taskError(zmFailure(error), taskId)));
  });

  const applyOrFail = (
    record: ZmAutomationRecord,
    secret?: SecretCarry,
    local?: AutomationStore.AutomationMeta,
  ) =>
    applyLocked(record, { secret, local }).pipe(
      Effect.flatMap((result) =>
        result._tag === "applied"
          ? Effect.succeed(result.task)
          : Effect.fail(taskError(result.error, record.task_id)),
      ),
    );

  /**
   * One definition write: read zm, change the record by what the writer changed locally (a
   * merge, so a zm edit to other keys stays), then apply what zm answered.
   */
  const write = Effect.fn("zm.automations.recordStore.write")(function* (
    taskId: string,
    edit: WriteEdit,
  ) {
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        yield* requireWritable(yield* projectFor(taskId), taskId);
        const link = yield* requireLink(taskId);
        const task = yield* findTask(taskId);
        if (task === null) return yield* taskError("Schedule task not found.", taskId);
        const record = yield* getRecord(link.recordId, taskId);
        const row = yield* db(AutomationStore.readMeta(taskId));
        const before = localContent(task, row, link.hold);
        if (edit.prepare !== undefined) yield* edit.prepare(task, link);
        const nowLink = (yield* db(RecordLinks.readLink(taskId))) ?? link;
        const nowRow = yield* db(AutomationStore.readMeta(taskId));
        const edited = yield* edit.after(task, nowRow, nowLink);
        const { content: after, secret } = edited;
        const local = edited.local ?? nowRow.meta;
        const refusal = zmRefusal(after);
        if (refusal !== null) return yield* taskError(refusal, taskId);
        const check = yield* compile(after, after.enabled && nowLink.hold === null, task, local);
        if (!check.ok) return yield* taskError(check.error, taskId);
        const diff = recordPatch(before, after);
        // `enabled` only when this writer changed it and zm does not already say so.
        const change =
          diff === null
            ? null
            : (({ enabled, ...rest }) =>
                enabled !== undefined && enabled !== record.enabled ? { ...rest, enabled } : rest)(
                diff,
              );
        const target =
          change === null || Object.keys(change).length === 0
            ? record
            : yield* patchRecord(record, change, taskId);
        return yield* applyOrFail(target, secret, local).pipe(
          // zm says off: a task this machine could not update must not keep firing.
          Effect.catch((error) =>
            target.enabled || !task.enabled
              ? Effect.fail(error)
              : inner
                  .setEnabled({ id: ScheduledTaskId.make(taskId), enabled: false })
                  .pipe(
                    Effect.andThen(db(AutomationStore.resetHealth(taskId))),
                    Effect.andThen(
                      Effect.fail(taskError(stoppedNotApplied(error.message), taskId, error)),
                    ),
                  ),
          ),
        );
      }),
    );
  });

  /** A new task's id: a fresh one, or the one an unconfirmed create of that name used. */
  const newTaskId = (projectId: string, name: string) =>
    Effect.suspend(() => {
      const known = unsure.get(unsureKey(projectId, name));
      return known === undefined
        ? input.newId.pipe(Effect.map((suffix) => `scheduled-task:${suffix}`))
        : Effect.succeed(known.taskId);
    });

  /** Taken before a look lists zm's records; `settleUnsure` then forgets what that list settled. */
  const unsureMark = Effect.sync(() => unsureSeq);

  /**
   * Forgets a create once its task is built here (a new save of that name is a new task), or
   * when a list taken after it holds no record for it (zm never saved it). A record this home
   * could not build (a signed webhook without its secret) stays, so a save again finishes it.
   */
  const settleUnsure = Effect.fn("zm.automations.recordStore.settleUnsure")(function* (
    zmProject: string,
    mark: number,
    listed: ReadonlySet<string>,
  ) {
    if (unsure.size === 0) return;
    const { tasks } = yield* inner.list();
    const built = new Set(tasks.map((task) => task.id as string));
    for (const [key, entry] of unsure) {
      const unlisted =
        entry.zmProject === zmProject && entry.seq <= mark && !listed.has(entry.taskId);
      if (built.has(entry.taskId) || unlisted) {
        unsure.delete(key);
      }
    }
  });

  /**
   * A new record for a new task. A retried create (same task id) finds the record it made and
   * takes this save's content; a record the home then refuses is tombstoned, so no orphan is
   * left in zm. A create that timed out is looked up before the answer.
   */
  const create = Effect.fn("zm.automations.recordStore.create")(function* (inputCreate: {
    readonly taskId: string;
    readonly projectId: string;
    readonly content: AutomationRecordContent;
    /** The meta `content` was written from: the person's `team` stays here. */
    readonly local: AutomationStore.AutomationMeta;
    readonly secret?: SecretCarry | undefined;
    readonly origin?: Pick<ScheduledTaskUpsertInput, "createdBy" | "creationSource"> | undefined;
  }) {
    const { taskId, content, local } = inputCreate;
    const key = unsureKey(inputCreate.projectId, content.name);
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const project = yield* requireWritable(
          projectOf(yield* listed, { id: taskId }, local),
          taskId,
        );
        const refusal = zmRefusal(content);
        if (refusal !== null) return yield* taskError(refusal, taskId);
        const check = yield* compile(content, content.enabled, null, local);
        if (!check.ok) return yield* taskError(check.error, taskId);
        const id = yield* install;
        const home = (yield* claim.install).home;
        if (home === null) return yield* taskError(NOT_HOME, taskId);
        const made = yield* Effect.result(
          zm(records.create({ ...content, project, home, taskId, install: id })),
        );
        const found =
          made._tag === "Success"
            ? made.success
            : made.failure._tag === "ZmAutomationConflict"
              ? yield* findRecordFor(taskId, home, project)
              : isAmbiguous(made.failure)
                ? yield* lookUp(taskId, home, project)
                : yield* taskError(zmFailure(made.failure), taskId);
        if (found === null) {
          unsure.set(key, { taskId, zmProject: project, seq: ++unsureSeq, local });
          return yield* taskError(UNCONFIRMED, taskId);
        }
        const change = made._tag === "Success" ? null : recordPatch(contentOf(found), content);
        const record = change === null ? found : yield* patchRecord(found, change, taskId);
        unsure.delete(key);
        const result = yield* applyLocked(record, {
          secret: inputCreate.secret,
          origin: inputCreate.origin,
          local,
        }).pipe(Effect.mapError((cause) => taskError("Could not save the task.", taskId, cause)));
        if (result._tag === "applied") return result.task;
        yield* Effect.ignore(zm(records.remove(record.id, id)));
        yield* db(RecordLinks.deleteLink(taskId));
        return yield* taskError(result.error, taskId);
      }),
    );
  });

  const findRecordFor = Effect.fn("zm.automations.recordStore.findRecordFor")(function* (
    taskId: string,
    home: string,
    project: string,
  ) {
    const listed = yield* zm(records.list({ project, home })).pipe(
      Effect.mapError((error) => taskError(zmFailure(error), taskId)),
    );
    const envelope = listed.automations.find((entry) => entry.task_id === taskId);
    if (envelope === undefined) {
      return yield* taskError("zm refused the new record and holds none for it.", taskId);
    }
    return yield* getRecord(envelope.id, taskId);
  });

  /** After a create zm may have taken: its record, or null when zm holds none or can't say. */
  const lookUp = (taskId: string, home: string, project: string) =>
    zm(records.list({ project, home })).pipe(
      Effect.flatMap((listed) => {
        const envelope = listed.automations.find((entry) => entry.task_id === taskId);
        return envelope === undefined ? Effect.succeed(null) : zm(records.get(envelope.id));
      }),
      Effect.orElseSucceed(() => null),
    );

  /**
   * A person's off switch (a disable, a retire): the task stops here first, always. zm hears it
   * now, or as a held `stop` once it answers.
   */
  const stop = Effect.fn("zm.automations.recordStore.stop")(function* (taskId: string) {
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const result = yield* inner.setEnabled({
          id: ScheduledTaskId.make(taskId),
          enabled: false,
        });
        yield* db(AutomationStore.resetHealth(taskId));
        const link = yield* db(RecordLinks.readLink(taskId));
        if (link === null || link.stale || link.hold === "conflict") return result.task;
        const pushed = yield* Effect.result(pushStop(link));
        if (pushed._tag === "Failure") {
          yield* db(RecordLinks.writeLink({ ...link, hold: "stop", holdRev: link.listedRev }));
        }
        return (yield* findTask(taskId)) ?? result.task;
      }),
    );
  });

  /** zm's record set false and applied, which clears any hold. Lock held. */
  const pushStop = Effect.fn("zm.automations.recordStore.pushStop")(function* (
    link: RecordLinks.Link,
  ) {
    const record = yield* getRecord(link.recordId, link.taskId);
    const target = record.enabled
      ? yield* patchRecord(record, { enabled: false }, link.taskId)
      : record;
    return yield* applyOrFail(target);
  });

  /** A delete through upstream's paths: the record's tombstone first, then the task. */
  const remove = Effect.fn("zm.automations.recordStore.remove")(function* (taskId: string) {
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        yield* requireWritable(yield* projectFor(taskId), taskId);
        const link = yield* requireLink(taskId);
        yield* zm(records.remove(link.recordId, yield* install)).pipe(
          Effect.catchTags({ ZmAutomationNotFound: () => Effect.void }),
          Effect.mapError((error) => taskError(zmFailure(error), taskId)),
        );
        const result = yield* inner.delete({ id: ScheduledTaskId.make(taskId) });
        yield* db(RecordLinks.deleteLink(taskId));
        return result;
      }),
    );
  });

  /**
   * Pushes what a link holds for zm: a delete or move that followed a thread's, and a stop.
   * Lock held; a failure leaves it held for the next look. The link is read here, under the
   * lock, so a pause or stop written while the caller waited is kept.
   */
  const pushHeld = Effect.fn("zm.automations.recordStore.pushHeld")(function* (taskId: string) {
    const found = yield* db(RecordLinks.readLink(taskId));
    if (found === null) return;
    let link = found;
    if (link.pending?.delete) {
      yield* zm(records.remove(link.recordId, yield* install)).pipe(
        Effect.catchTags({ ZmAutomationNotFound: () => Effect.void }),
        Effect.mapError((error) => taskError(zmFailure(error), taskId)),
      );
      yield* db(RecordLinks.deleteLink(link.taskId));
      return;
    }
    // Taken back: the record's tombstone, then the link; the task stays and fires here.
    if (link.pending?.unpublish) {
      const { meta } = yield* db(AutomationStore.readMeta(taskId));
      const wanted =
        link.zmProject !== "" && projectOf(yield* listed, { id: taskId }, meta) === link.zmProject;
      if (!wanted) {
        const { recordId } = link;
        yield* zm(records.remove(recordId, yield* install)).pipe(
          Effect.catchTags({ ZmAutomationNotFound: () => Effect.void }),
          Effect.mapError((error) => taskError(zmFailure(error), taskId)),
        );
        yield* db(RecordLinks.deleteLink(taskId));
        return;
      }
      // The team names this project again since the unpublish was held: only that fact goes.
      const { unpublish: _dropped, ...rest } = link.pending;
      link = { ...link, pending: Object.keys(rest).length === 0 ? null : rest };
      yield* db(RecordLinks.writeLink(link));
    }
    if (link.pending?.project !== undefined) {
      const record = yield* getRecord(link.recordId, link.taskId);
      const moved = yield* patchRecord(
        record,
        { fields: { project: link.pending.project } },
        link.taskId,
      );
      yield* db(RecordLinks.writeLink({ ...link, pending: null }));
      yield* applyOrFail(moved);
    }
    if (link.hold === "stop") {
      const now = (yield* db(RecordLinks.readLink(link.taskId))) ?? link;
      yield* pushStop(now);
    }
  });

  /** A held fact zm has not heard: the fact stays in the link row until it does. Lock held. */
  const hold = Effect.fn("zm.automations.recordStore.hold")(function* (
    taskId: string,
    pending: RecordLinks.LinkPending,
  ) {
    const link = yield* db(RecordLinks.readLink(taskId));
    if (link === null) return;
    yield* db(RecordLinks.writeLink({ ...link, pending: { ...link.pending, ...pending } }));
  });

  /**
   * The router: a task with no link is a job kept here, written by `local` under the apply lock
   * (so a publish in the look never misses it); a linked one is left to the zm writer (none).
   */
  const keptHere = <A, E>(taskId: string, local: Effect.Effect<A, E>) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        if ((yield* db(RecordLinks.readLink(taskId))) !== null) return Option.none<A>();
        return Option.some(yield* local);
      }),
    );

  /** Whether a definition write can land now: a repair asks before it spends its day. */
  const ready = Effect.fn("zm.automations.recordStore.ready")(
    function* (taskId: string) {
      const link = yield* withSql(RecordLinks.readLink(taskId));
      if (link === null || link.stale || link.hold === "conflict") return false;
      if (!(yield* claim.mayWrite(link.zmProject))) return false;
      if ((yield* withSql(RecordLinks.importDone(link.zmProject))) === null) return false;
      return (yield* Effect.result(zm(records.get(link.recordId))))._tag === "Success";
    },
    Effect.orElseSucceed(() => false),
  );

  return {
    settings: claim.settings,
    listed,
    claim,
    inner,
    newId: input.newId,
    records,
    lock,
    install,
    projectFor,
    db,
    zm,
    findTask,
    localContent,
    compile,
    applyLocked,
    apply,
    write,
    create,
    newTaskId,
    unsureMark,
    settleUnsure,
    stop,
    remove,
    pushHeld,
    hold,
    keptHere,
    ready,
    getRecord,
    patchRecord,
  };
});

export type RecordStore = Effect.Success<ReturnType<typeof makeRecordStore>>;

/** A write of file keys Z3 keeps beside the task (its meta), through zm like any other. */
export const writeMetaPatch = (
  store: RecordStore,
  taskId: string,
  patch: Partial<AutomationStore.AutomationMeta>,
) =>
  store
    .write(taskId, {
      after: (task, row, link) => {
        const local = { ...row.meta, ...patch };
        return Effect.succeed({
          content: store.localContent(task, { ...row, meta: local }, link.hold),
          local,
        });
      },
    })
    .pipe(Effect.asVoid);

/**
 * The automations brick's definition writers: a published job's through the record store, a job
 * kept here (no link) through `local`, the same writers `z3` mode uses.
 */
export const definitionWritesOf = (
  store: RecordStore,
  local: DefinitionWrites["Service"],
): DefinitionWrites["Service"] => {
  const routed = <A, E1, E2>(
    taskId: string,
    here: Effect.Effect<A, E1>,
    published: Effect.Effect<A, E2>,
  ) =>
    store
      .keptHere(taskId, here)
      .pipe(
        Effect.flatMap((kept) => (Option.isSome(kept) ? Effect.succeed(kept.value) : published)),
      );
  const metaWrite = (taskId: string, patch: Partial<AutomationStore.AutomationMeta>) =>
    writeMetaPatch(store, taskId, patch);
  const editPublished = Effect.fn("zm.automations.definitions.zm.editPrompt")(function* (
    task: ScheduledTask,
    prompt: string,
    options?: { readonly enable: true },
  ) {
    yield* store.write(task.id, {
      after: (current, row, link) =>
        Effect.succeed({
          content: { ...store.localContent(current, row, link.hold), body: prompt },
        }),
    });
    // A repair's order: the new prompt applied, then the pause ended, then (its caller) a run.
    if (options?.enable) yield* resumeTask(store, task.id);
  });

  return {
    ready: (taskId) =>
      routed(taskId, local.ready(taskId), store.ready(taskId)).pipe(
        Effect.orElseSucceed(() => false),
      ),

    putFile: Effect.fn("zm.automations.definitions.zm.putFile")(function* (input) {
      const secret = secretOf(input.fields);
      if (input.existing === null) {
        // A new job is published only when it names a listed team.
        if (projectOf(yield* store.listed, { id: "" }, input.meta) === null) {
          return yield* local.putFile(input);
        }
        const taskId = yield* store.newTaskId(input.fields.projectId, input.fields.title);
        return yield* store.create({
          taskId,
          projectId: input.fields.projectId,
          content: recordOf(taskOf(input.fields, null, taskId), input.meta, {
            autoPausedAt: null,
            hold: null,
          }),
          local: input.meta,
          secret,
          origin: input.origin,
        });
      }
      return yield* routed(
        input.existing.id,
        local.putFile(input),
        saveOver(store, input.existing.id, input.fields, input.meta, secret),
      );
    }),

    describe: (taskId, description) =>
      routed(taskId, local.describe(taskId, description), metaWrite(taskId, { description })),

    editPrompt: (task, prompt, options) =>
      routed(
        task.id,
        local.editPrompt(task, prompt, options),
        editPublished(task, prompt, options),
      ),

    retire: (task) => routed(task.id, local.retire(task), store.stop(task.id).pipe(Effect.asVoid)),

    setSignal: (taskId, signal) =>
      routed(taskId, local.setSignal(taskId, signal), metaWrite(taskId, { signal })),

    setOwner: (taskId, owner) =>
      routed(taskId, local.setOwner(taskId, owner), metaWrite(taskId, { owner })),
  };
};

/** A person's enable on the home ends Z3's own pause and its stamp (lock held). */
const endPause = Effect.fn("zm.automations.recordStore.endPause")(function* (
  store: RecordStore,
  taskId: string,
) {
  const link = yield* store.db(RecordLinks.readLink(taskId));
  if (link !== null && link.hold !== null && link.hold !== "conflict") {
    yield* store.db(RecordLinks.writeLink({ ...link, hold: null, holdRev: null }));
  }
  yield* store.db(AutomationStore.resetHealth(taskId));
});

/** A person's enable on the home, through upstream's toggle. */
export const enableTask = (store: RecordStore, taskId: string) =>
  store.write(taskId, {
    prepare: () => endPause(store, taskId),
    after: (task, row, link) =>
      Effect.succeed({ content: store.localContent({ ...task, enabled: true }, row, link.hold) }),
  });

/**
 * A save over an existing task (a file, upstream's form). Its `enabled` is a toggle only when
 * it differs from the task's: a disable lands with the rest of the save, or alone (held) when zm
 * is down; an enable ends Z3's own pause and its stamp, so an auto-paused task saved as shown
 * stays paused.
 */
export const saveOver = Effect.fn("zm.automations.recordStore.saveOver")(function* (
  store: RecordStore,
  taskId: string,
  fields: AutomationFields,
  meta: AutomationStore.AutomationMeta | null,
  secret: SecretCarry | undefined,
) {
  const current = yield* store.findTask(taskId);
  const disabling = current !== null && current.enabled && !fields.enabled;
  const saved = yield* Effect.result(writeOver(store, taskId, fields, meta, secret));
  if (saved._tag === "Success") {
    if (disabling) yield* store.db(AutomationStore.resetHealth(taskId));
    return saved.success;
  }
  // A person can always turn a task off here; an edit zm or this machine refused is not saved.
  if (disabling && CANNOT_WRITE_NOW.has(saved.failure.message)) {
    yield* store.stop(taskId);
    return yield* taskError(stoppedNotSaved(saved.failure.message), taskId, saved.failure);
  }
  return yield* saved.failure;
});

const writeOver = (
  store: RecordStore,
  taskId: string,
  fields: AutomationFields,
  meta: AutomationStore.AutomationMeta | null,
  secret: SecretCarry | undefined,
) =>
  store.write(taskId, {
    prepare: (task) => (fields.enabled && !task.enabled ? endPause(store, task.id) : Effect.void),
    after: (task, row, link) =>
      Effect.succeed({
        content: recordOf(taskOf(fields, task, task.id), meta ?? row.meta, {
          autoPausedAt: row.autoPausedAt,
          hold: link.hold,
        }),
        local: meta ?? row.meta,
        secret,
      }),
  });

/**
 * Ends Z3's pause: the hold cleared, health reset, and the task set to the last applied
 * record's `enabled`, never a blind enable.
 */
export const resumeTask = (store: RecordStore, taskId: string) =>
  store.lock.withPermits(1)(
    Effect.gen(function* () {
      const link = yield* store.db(RecordLinks.readLink(taskId));
      if (link === null || link.hold === "conflict") {
        yield* store.inner.setEnabled({ id: ScheduledTaskId.make(taskId), enabled: true });
        yield* store.db(AutomationStore.resetHealth(taskId));
        return;
      }
      yield* store.inner.setEnabled({
        id: ScheduledTaskId.make(taskId),
        enabled: link.appliedEnabled ?? true,
      });
      yield* store.db(RecordLinks.writeLink({ ...link, hold: null, holdRev: null }));
      yield* store.db(AutomationStore.resetHealth(taskId));
    }),
  );
