/**
 * The seam for automations as zm records (ZM-SEAMS.md): the runtime's one scheduled-task layer
 * value, wrapped. In `zm` mode upstream's tag is a wrapper whose definition writes go to the
 * record first, and the inner scheduler (the only one that fires) has its own tag; in `z3` mode
 * the tag is the inner service, unchanged.
 */
import {
  ScheduledTaskError,
  ScheduledTaskId,
  SecretRef,
  type ScheduledTaskUpsertInput,
  type ThreadId,
} from "@t3tools/contracts";
import { makeZmAutomationRecords } from "@t3tools/zm-client/automationRecords";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";

import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../../serverActivation.ts";
import type { AutomationFields } from "./automationFile.ts";
import * as AutomationStore from "./AutomationStore.ts";
import * as RecordLinks from "./RecordLinks.ts";
import * as DefinitionWrites from "./DefinitionWrites.ts";
import { FORWARD_EVERY, makeForwarder } from "./forward.ts";
import * as HomeClaim from "./HomeClaim.ts";
import * as LocalTaskState from "./LocalTaskState.ts";
import { LOOK_EVERY, makeProjection, type Projection } from "./Projection.ts";
import { makeRecordHealth, type PostHealth, type RecordHealth } from "./RecordHealth.ts";
import { recordOf } from "./record.ts";
import { rollBack, unappliedSince } from "./RecordImport.ts";
import { conflictVersions, keepLocal, sendToZm, takeZm } from "./RecordResolve.ts";
import {
  definitionWritesOf,
  enableTask,
  makeRecordStore,
  type RecordStore,
  saveOver,
  secretOf,
  taskOf,
  writeMetaPatch,
} from "./ZmDefinitionStore.ts";
import { localTaskStateOf } from "./ZmLocalTaskState.ts";
import { keptHere, projectOf } from "./StoreMode.ts";

/** The scheduler that fires; local writers in `zm` mode use it, never the wrapper. */
export class ZmInnerScheduledTasks extends Context.Service<
  ZmInnerScheduledTasks,
  ScheduledTaskService.ScheduledTaskService["Service"]
>()("t3/zm/automations/ZmStoreScheduledTasks/ZmInnerScheduledTasks") {}

export interface ActiveRecordStore {
  readonly store: RecordStore;
  readonly projection: Projection;
  readonly health: RecordHealth;
  readonly definitions: DefinitionWrites.DefinitionWrites["Service"];
  readonly local: LocalTaskState.LocalTaskState["Service"];
}

/** `active` is null in `z3` mode. */
export class ZmAutomationRecordStore extends Context.Service<
  ZmAutomationRecordStore,
  { readonly active: ActiveRecordStore | null; readonly claim: HomeClaim.HomeClaimShape }
>()("t3/zm/automations/ZmStoreScheduledTasks/ZmAutomationRecordStore") {}

const fieldsOf = (input: ScheduledTaskUpsertInput): AutomationFields => {
  const {
    id: _id,
    requireExisting: _require,
    commandId: _command,
    createdBy: _by,
    creationSource: _source,
    ...fields
  } = input;
  return fields;
};

/**
 * Upstream's service with a published job's definition writes sent to the record store; a job
 * kept here (no link) is written straight to the inner scheduler, as in `z3` mode.
 */
const makeWrapped = (store: RecordStore): ScheduledTaskService.ScheduledTaskService["Service"] => {
  const { inner } = store;
  const keepGoing = (what: string) => (cause: unknown) =>
    Effect.logWarning(`zm automations: ${what}; held for zm`, { cause });
  const routed = <A, E1, E2>(
    taskId: string,
    here: Effect.Effect<A, E1>,
    published: () => Effect.Effect<A, E2>,
  ) =>
    store
      .keptHere(taskId, here)
      .pipe(
        Effect.flatMap((kept) => (Option.isSome(kept) ? Effect.succeed(kept.value) : published())),
      );

  const upsert: ScheduledTaskService.ScheduledTaskService["Service"]["upsert"] = Effect.fn(
    "zm.automations.wrapper.upsert",
  )(function* (input) {
    const fields = fieldsOf(input);
    // Upstream's rule, so a replayed create finds the record it made.
    const taskId =
      input.id ??
      (input.commandId === undefined
        ? yield* store.newTaskId(fields.projectId, fields.title)
        : `scheduled-task:${input.commandId}`);
    const secret = secretOf(fields);
    const existing = yield* store.findTask(taskId);
    if (existing !== null) {
      return yield* routed(taskId, inner.upsert(input), () =>
        saveOver(store, taskId, fields, null, secret).pipe(Effect.map((task) => ({ task }))),
      );
    }
    if (input.requireExisting) {
      return yield* new ScheduledTaskError({
        message: "Schedule task not found.",
        taskId: ScheduledTaskId.make(taskId),
      });
    }
    const { meta } = yield* store.db(AutomationStore.readMeta(taskId));
    // A new job is kept here unless it already names a listed team.
    if (projectOf(yield* store.listed, { id: taskId }, meta) === null) {
      return yield* inner.upsert(input);
    }
    const task = yield* store.create({
      taskId,
      projectId: fields.projectId,
      content: recordOf(taskOf(fields, null, taskId), meta, { autoPausedAt: null, hold: null }),
      local: meta,
      secret,
      origin: {
        ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
        ...(input.creationSource === undefined ? {} : { creationSource: input.creationSource }),
      },
    });
    return { task };
  });

  const setEnabled: ScheduledTaskService.ScheduledTaskService["Service"]["setEnabled"] = Effect.fn(
    "zm.automations.wrapper.setEnabled",
  )(function* (input) {
    return yield* routed(input.id, inner.setEnabled(input), () =>
      (input.enabled ? enableTask(store, input.id) : store.stop(input.id)).pipe(
        Effect.map((task) => ({ task })),
      ),
    );
  });

  const deleteTask: ScheduledTaskService.ScheduledTaskService["Service"]["delete"] = (input) =>
    routed(input.id, inner.delete(input), () => store.remove(input.id));

  /** Pushes each task's held fact now; one zm can't take waits for the next look. */
  const pushNow = (taskIds: ReadonlyArray<string>, what: string) =>
    Effect.forEach(
      taskIds,
      (taskId) =>
        store.lock
          .withPermits(1)(store.pushHeld(taskId))
          .pipe(Effect.catchCause(keepGoing(what))),
      { discard: true },
    );

  /**
   * Upstream deletes first (a thread's deletion never waits on zm); zm hears it now or later.
   * The delete and its held fact share the apply lock, so no look sees the row gone and unheld.
   */
  const deleteForThread = Effect.fn("zm.automations.wrapper.deleteForThread")(function* (
    threadId: ThreadId,
  ) {
    const gone = yield* store.lock.withPermits(1)(
      Effect.gen(function* () {
        const bound = (yield* inner.list()).tasks.filter((task) => task.threadId === threadId);
        yield* inner.deleteForThread(threadId);
        if (bound.length === 0) return [];
        const left = new Set((yield* inner.list()).tasks.map((task) => task.id as string));
        const deleted = bound.filter((task) => !left.has(task.id)).map((task) => task.id as string);
        yield* Effect.forEach(
          deleted,
          (taskId) =>
            store
              .hold(taskId, { delete: true })
              .pipe(Effect.catchCause(keepGoing("a deleted thread's task is not held for zm"))),
          { discard: true },
        );
        return deleted;
      }),
    );
    yield* pushNow(gone, "a deleted thread's task is not tombstoned yet");
  });

  const moveThreadTasks: ScheduledTaskService.ScheduledTaskService["Service"]["moveThreadTasks"] =
    Effect.fn("zm.automations.wrapper.moveThreadTasks")(function* (input) {
      const threads = new Set<string>(input.threadIds);
      const moved = yield* store.lock.withPermits(1)(
        Effect.gen(function* () {
          const moving = (yield* inner.list()).tasks
            .filter(
              (task) =>
                task.threadId !== null &&
                threads.has(task.threadId) &&
                task.projectId !== input.projectId,
            )
            .map((task) => task.id as string);
          yield* inner.moveThreadTasks(input);
          yield* Effect.forEach(
            moving,
            (taskId) =>
              store
                .hold(taskId, { project: input.projectId })
                .pipe(Effect.catchCause(keepGoing("a moved thread's task is not held for zm"))),
            { discard: true },
          );
          return moving;
        }),
      );
      yield* pushNow(moved, "a moved thread's task is not moved in zm yet");
    });

  return ScheduledTaskService.ScheduledTaskService.of({
    ...inner,
    upsert,
    setEnabled,
    delete: deleteTask,
    deleteForThread,
    moveThreadTasks,
  });
};

/**
 * In `z3` mode, per listed project and per project a link is in: a claim that failed at start is
 * tried again, and moved records are logged once.
 */
const z3Upkeep = Effect.fn("zm.automations.z3Upkeep")(function* (
  claim: HomeClaim.HomeClaimShape,
  rolledBack: ReadonlyArray<RecordLinks.Link>,
) {
  const records = makeZmAutomationRecords();
  const linked = rolledBack.map((link) => link.zmProject).filter((project) => project !== "");
  const logged = new Set<string>();
  // The list is read each pass, so a project added while running is claimed on the next one.
  const pass = Effect.gen(function* () {
    const listed = yield* claim.projects;
    for (const project of listed) if (!linked.includes(project)) logged.add(project);
    return [...new Set([...listed, ...linked])];
  });
  yield* Effect.flatMap(pass, (projects) =>
    Effect.forEach(
      projects,
      (project) =>
        Effect.gen(function* () {
          const outcome = yield* claim.claim(project);
          if (outcome._tag !== "holds" || logged.has(project)) return;
          const listed = yield* records
            .list({ project, home: outcome.home, deleted: true })
            .pipe(Effect.timeout(HomeClaim.ZM_CALL_TIMEOUT), Effect.option);
          if (Option.isNone(listed)) return;
          logged.add(project);
          const moved = unappliedSince(
            rolledBack.filter((link) => link.zmProject === project),
            listed.value.automations,
          );
          if (moved.length > 0) {
            yield* Effect.logWarning(
              "zm automations: zm holds changes this home did not apply before switching to z3",
              { project, records: moved },
            );
          }
        }),
      { discard: true },
    ),
  ).pipe(Effect.repeat(Schedule.spaced(Duration.minutes(15))));
});

type Provided =
  | ScheduledTaskService.ScheduledTaskService
  | ZmInnerScheduledTasks
  | ZmAutomationRecordStore
  | HomeClaim.ZmHomeClaim;

type Records = Parameters<typeof makeRecordStore>[0]["records"] & {
  readonly putHealth: PostHealth;
};

const build = Effect.fn("zm.automations.storeSwitch.build")(function* (
  records: Records,
  options: { readonly loop: boolean },
): Effect.fn.Return<
  Context.Context<Provided>,
  never,
  | ScheduledTaskService.ScheduledTaskService
  | HomeClaim.ZmHomeClaim
  | SqlClient.SqlClient
  | SecureRandom.SecureRandom
  | Scope.Scope
> {
  const service = yield* ScheduledTaskService.ScheduledTaskService;
  const claim = yield* HomeClaim.ZmHomeClaim;
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  // A database that can't be read at start is the server's failure, not a reason to fire unchecked.
  yield* AutomationStore.ensureTables().pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.orDie,
  );
  const base = Context.make(ZmInnerScheduledTasks, service).pipe(
    Context.add(HomeClaim.ZmHomeClaim, claim),
  );
  if (claim.settings.mode === "z3") {
    const rolledBack = yield* rollBack().pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.orDie,
    );
    if (claim.settings.claims) yield* forkParked(z3Upkeep(claim, rolledBack));
    return base.pipe(
      Context.add(ScheduledTaskService.ScheduledTaskService, service),
      Context.add(ZmAutomationRecordStore, { active: null, claim }),
    );
  }
  const store = yield* makeRecordStore({
    claim,
    inner: service,
    records,
    newId: random.uuidV4().pipe(Effect.orDie),
  }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
  const health = yield* makeRecordHealth(store, records.putHealth);
  const projection = yield* makeProjection(store, health);
  if (options.loop) {
    yield* forkParked(projection.look.pipe(Effect.repeat(Schedule.spaced(LOOK_EVERY))));
    yield* forkParked(health.loop);
    // Only here: in `z3` mode no task has a record, so no run or block leaves the home.
    const forwarder = yield* makeForwarder({
      mayWrite: claim.mayWrite,
      install: claim.install.pipe(Effect.map((install) => install.id)),
      records: makeZmAutomationRecords(),
      turnOff: (taskId) => writeMetaPatch(store, taskId, { share: "off" }),
    });
    yield* forkParked(
      forwarder
        .pass()
        .pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.ignoreCause({ log: true }),
          Effect.repeat(Schedule.spaced(FORWARD_EVERY)),
        ),
    );
  }
  const localDefinitions = yield* DefinitionWrites.makeLocal.pipe(
    Effect.provideService(ScheduledTaskService.ScheduledTaskService, service),
    Effect.provideService(SqlClient.SqlClient, sql),
  );
  const definitions = definitionWritesOf(store, localDefinitions);
  const local = localTaskStateOf(store);
  // The brick reads these two where it reads the scheduler (Automations.makeWith), so no local
  // writer reaches the wrapper, which would read it as a person's edit.
  return base.pipe(
    Context.add(ScheduledTaskService.ScheduledTaskService, makeWrapped(store)),
    Context.add(ZmAutomationRecordStore, {
      active: { store, projection, health, definitions, local },
      claim,
    }),
    Context.add(DefinitionWrites.DefinitionWrites, definitions),
    Context.add(LocalTaskState.LocalTaskState, local),
  );
});

/**
 * Wraps the runtime's one scheduled-task layer value. Layers memoize by reference, so every
 * consumer of that value shares one inner service: one scheduler.
 */
export const wrap = <E, R>(inner: Layer.Layer<ScheduledTaskService.ScheduledTaskService, E, R>) =>
  wrapWith(inner, HomeClaim.layer, makeZmAutomationRecords(), { loop: true });

/** Over any claim and zm client; tests pass fakes. */
export const wrapWith = <E, R, E2, R2>(
  inner: Layer.Layer<ScheduledTaskService.ScheduledTaskService, E, R>,
  claim: Layer.Layer<HomeClaim.ZmHomeClaim, E2, R2>,
  records: Records,
  options: { readonly loop: boolean },
) => Layer.effectContext(build(records, options)).pipe(Layer.provide(inner), Layer.provide(claim));

const NOT_ZM_MODE = "Automations are kept in Mezze here (Z3_AUTOMATION_STORE is not zm).";

/** `zm.automationRecords`: how this home's tasks stand against its records. */
export const recordState = Effect.fn("zm.automations.recordState")(function* () {
  const found = yield* Effect.serviceOption(ZmAutomationRecordStore);
  const sql = yield* SqlClient.SqlClient;
  const withSql = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    Effect.provideService(effect, SqlClient.SqlClient, sql);
  const claim = Option.isSome(found) ? yield* found.value.claim.status : null;
  const active = Option.isSome(found) ? found.value.active : null;
  const projects = Option.isSome(found) ? yield* found.value.claim.projects : [];
  const base = {
    mode: claim?.mode ?? ("z3" as const),
    project: projects[0] ?? null,
    claim: {
      install: claim?.install ?? "",
      home: claim?.home ?? null,
      holds: claim?.holds ?? false,
      reason: claim?.reason ?? null,
      refused: claim?.refused ?? null,
    },
  };
  if (active === null) {
    return {
      ...base,
      claims: (claim?.projects ?? []).map((entry) => ({ ...entry, importDone: false })),
      asOf: null,
      zmError: null,
      importDone: false,
      links: [],
      unlinked: [],
      kept: [],
    };
  }
  yield* withSql(AutomationStore.ensureTables());
  const imported = new Map<string, boolean>();
  for (const project of projects) {
    imported.set(project, (yield* withSql(RecordLinks.importDone(project))) !== null);
  }
  const links = yield* withSql(RecordLinks.readLinks());
  const { tasks } = yield* active.store.inner.list();
  const present = new Set(tasks.map((task) => task.id as string));
  const linked = new Set(links.map((link) => link.taskId));
  const projection = yield* active.projection.state;
  const unlinked = yield* Effect.forEach(
    tasks.filter((task) => !linked.has(task.id)),
    (task) =>
      withSql(AutomationStore.readMeta(task.id)).pipe(
        Effect.map(({ meta }) => ({ taskId: task.id as string, meta })),
      ),
  );
  return {
    ...base,
    claims: (claim?.projects ?? []).map((entry) => ({
      ...entry,
      importDone: imported.get(entry.project) ?? false,
    })),
    asOf: projection.asOf,
    zmError: projection.lastError,
    importDone: imported.size > 0 && [...imported.values()].every(Boolean),
    links: links.map((link) => ({
      taskId: link.taskId,
      recordId: link.recordId,
      zmProject: link.zmProject === "" ? null : link.zmProject,
      appliedRev: link.appliedRev,
      listedRev: link.listedRev,
      hold: link.hold,
      unapplied: link.failedRev !== null ? link.failedError : null,
      stale: link.stale,
      held: link.pending !== null || link.hold === "stop",
      present: present.has(link.taskId),
    })),
    // A job with no team is local by design; only one meant for zm and not in it is listed.
    unlinked: unlinked.flatMap(({ taskId, meta }) =>
      projectOf({ projects }, { id: taskId }, meta) === null ? [] : [taskId],
    ),
    kept: unlinked.flatMap(({ taskId, meta }) => {
      const reason = keptHere({ projects }, meta);
      return reason === null ? [] : [{ taskId, reason }];
    }),
  };
});

/** `zm.automationSecretSet`: applies a signed record with the secret typed on this machine. */
export const setRecordSecret = Effect.fn("zm.automations.setRecordSecret")(function* (input: {
  readonly recordId: string;
  readonly secret?: string | undefined;
  readonly secretRef?: string | undefined;
}) {
  const found = yield* Effect.serviceOption(ZmAutomationRecordStore);
  const active = Option.isSome(found) ? found.value.active : null;
  if (active === null) return yield* new ScheduledTaskError({ message: NOT_ZM_MODE });
  const secret = input.secret?.trim() || undefined;
  const secretRef = input.secretRef?.trim() || undefined;
  if ((secret === undefined) === (secretRef === undefined)) {
    return yield* new ScheduledTaskError({ message: "Give the signing secret or a secret-ref." });
  }
  const result = yield* active.projection.setSecret(input.recordId, {
    secret,
    secretRef: secretRef === undefined ? undefined : SecretRef.make(secretRef),
  });
  return result._tag === "applied"
    ? { taskId: result.task.id as string, applied: true, error: null }
    : { taskId: "", applied: false, error: result.error };
});

/** `zm.automationRecordVersions`: a conflicted task's file here and its file in zm. */
export const recordVersions = Effect.fn("zm.automations.recordVersions")(function* (input: {
  readonly taskId: string;
}) {
  const found = yield* Effect.serviceOption(ZmAutomationRecordStore);
  const active = Option.isSome(found) ? found.value.active : null;
  if (active === null) return yield* new ScheduledTaskError({ message: NOT_ZM_MODE });
  return yield* conflictVersions(active.store, input.taskId);
});

const RESOLVE = { keepLocal, takeZm, sendToZm } as const;

/** `zm.automationRecordResolve`: keep local or take zm for a conflict, or send a task to zm. */
export const resolveRecord = Effect.fn("zm.automations.resolveRecord")(function* (input: {
  readonly taskId: string;
  readonly action: keyof typeof RESOLVE;
}) {
  const found = yield* Effect.serviceOption(ZmAutomationRecordStore);
  const active = Option.isSome(found) ? found.value.active : null;
  if (active === null) return yield* new ScheduledTaskError({ message: NOT_ZM_MODE });
  yield* RESOLVE[input.action](active.store, active.health, input.taskId);
  return {};
});
