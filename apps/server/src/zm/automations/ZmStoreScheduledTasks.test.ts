import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  type ScheduledTaskUpsertInput,
  ThreadId,
} from "@t3tools/contracts";
import {
  type ZmAutomationCreate,
  type ZmAutomationHealth,
  type ZmAutomationPatch,
  type ZmAutomationRecord,
  ZmAutomationConflict,
  ZmAutomationNotFound,
} from "@t3tools/zm-client/automationRecords";
import { ZmError } from "@t3tools/zm-client/schema";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import * as SecretRequests from "../../secrets/SecretRequests.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as AutomationStore from "./AutomationStore.ts";
import * as RecordLinks from "./RecordLinks.ts";
import * as DefinitionWrites from "./DefinitionWrites.ts";
import * as HomeClaim from "./HomeClaim.ts";
import * as LocalTaskState from "./LocalTaskState.ts";
import { readAutomationFile, writeAutomationFile } from "./automationFile.ts";
import { applyFieldsPatch, applySettingsPatch, intent, zmRefusal } from "./record.ts";
import { runImport } from "./RecordImport.ts";
import { ZmRunTargets, type ZmRunTargetsShape } from "./runTargets.ts";
import * as ScopeRepos from "./scope.ts";
import * as ZmScheduledTaskHooks from "./ScheduledTaskHooks.ts";
import {
  keptHere,
  parseProjects,
  readProjectsFile,
  readStoreSettings,
  type StoreSettings,
  PROJECTS_FILE_UNREADABLE,
  ZM_PROJECT_NOT_SLUG,
} from "./StoreMode.ts";
import {
  ALREADY_LINKED,
  conflictVersions,
  keepLocal,
  NOT_IN_CONFLICT,
  sendToZm,
  takeZm,
} from "./RecordResolve.ts";
import {
  IMPORTING,
  IN_CONFLICT,
  SECRET_MISSING,
  UNCONFIRMED,
  ZM_DOWN,
} from "./ZmDefinitionStore.ts";
import {
  recordState,
  wrapWith,
  ZmAutomationRecordStore,
  ZmInnerScheduledTasks,
} from "./ZmStoreScheduledTasks.ts";

const NOW = "2026-11-17T12:00:00.000Z";
const PROJECT = "proj-home";
const HOME = "home-box";
const ZM: StoreSettings = { mode: "zm", projects: [PROJECT], claims: true, misconfigured: null };
const Z3: StoreSettings = { mode: "z3", projects: [PROJECT], claims: true, misconfigured: null };

/** zm's automation records, claim and machine name, in memory; `up = false` is a dead daemon. */
const makeFakeZm = () => {
  const state = {
    up: true,
    /** Each project's home holder. */
    holders: new Map<string, string>(),
    /** `PROJECT`'s holder. */
    get holder(): string | null {
      return this.holders.get(PROJECT) ?? null;
    },
    set holder(install: string | null) {
      if (install === null) this.holders.delete(PROJECT);
      else this.holders.set(PROJECT, install);
    },
    claims: 0,
    records: new Map<string, ZmAutomationRecord>(),
    nextId: 1,
    writes: 0,
    /** Fails the create made after this many, once: an import killed midway. */
    failCreateAfter: null as number | null,
    creates: 0,
    installs: 0,
    /** The next create (or patch) commits, then answers as a timeout; `downAfter` then stops zm. */
    commitThenTimeout: null as "create" | "patch" | null,
    downAfter: false,
    /** Task ids whose create zm refuses by a rule Z3 does not mirror. */
    refuseCreate: new Set<string>(),
    /** Task ids whose next create zm answers with a 500, once. */
    serverErrorCreate: new Set<string>(),
    /** Runs once, inside the next `get`. */
    onGet: null as ((id: string) => Effect.Effect<void>) | null,
    /** Health posts zm took, in order. */
    health: [] as Array<{ readonly id: string; readonly body: ZmAutomationHealth }>,
    /** Health posts zm refused with a 409 (not the holder). */
    healthRefused: 0,
  };
  /** A write zm committed but did not confirm in time. */
  const unconfirmed = <A>(kind: "create" | "patch", value: A): Effect.Effect<A, ZmError> => {
    if (state.commitThenTimeout !== kind) return Effect.succeed(value);
    state.commitThenTimeout = null;
    if (state.downAfter) state.up = false;
    return Effect.fail(down());
  };
  const down = () => new ZmError({ reason: "timed_out", message: "zm did not answer" });
  const guard = <A, E>(run: () => Effect.Effect<A, E>): Effect.Effect<A, E | ZmError> =>
    Effect.suspend((): Effect.Effect<A, E | ZmError> => (state.up ? run() : Effect.fail(down())));
  const envelope = ({ fields: _f, body: _b, settings: _s, ...rest }: ZmAutomationRecord) => rest;
  const bump = (record: ZmAutomationRecord, change: Partial<ZmAutomationRecord>) => {
    const next = { ...record, ...change, rev: record.rev + 1, updated: NOW };
    state.records.set(record.id, next);
    return next;
  };
  const records = {
    list: (input: {
      readonly project: string;
      readonly home?: string | undefined;
      readonly deleted?: boolean | undefined;
    }) =>
      guard(() =>
        Effect.succeed({
          automations: [...state.records.values()]
            .filter(
              (record) =>
                record.project === input.project &&
                (input.home === undefined || record.home === input.home) &&
                (input.deleted === true || record.deleted == null),
            )
            .map(envelope),
          holder: state.holders.get(input.project) ?? null,
          truncated: false,
        }),
      ),
    get: (id: string) =>
      guard<ZmAutomationRecord, ZmAutomationNotFound>(() => {
        const hook = state.onGet;
        state.onGet = null;
        return (hook === null ? Effect.void : hook(id)).pipe(
          Effect.andThen(
            Effect.suspend(() => {
              const record = state.records.get(id);
              return record === undefined
                ? Effect.fail(new ZmAutomationNotFound({ message: "not found" }))
                : Effect.succeed(record);
            }),
          ),
        );
      }),
    create: (input: ZmAutomationCreate) =>
      guard<ZmAutomationRecord, ZmAutomationConflict | ZmError>(() => {
        // zm's own check of a record (Z-1 mirrors it in zmRefusal).
        const invalid = zmRefusal(input);
        if (invalid !== null) {
          return Effect.fail(
            new ZmError({ reason: "command_failed", message: invalid, status: 422 }),
          );
        }
        if (state.refuseCreate.has(input.taskId)) {
          return Effect.fail(
            new ZmError({ reason: "command_failed", message: "a zm-only rule", status: 400 }),
          );
        }
        if (state.serverErrorCreate.delete(input.taskId)) {
          return Effect.fail(
            new ZmError({ reason: "command_failed", message: "internal error", status: 500 }),
          );
        }
        if (state.failCreateAfter === state.creates) {
          state.failCreateAfter = null;
          return Effect.fail(down());
        }
        const same = [...state.records.values()].find(
          (record) =>
            record.project === input.project &&
            record.home === input.home &&
            record.task_id === input.taskId,
        );
        if (same !== undefined) {
          return Effect.fail(new ZmAutomationConflict({ message: `record ${same.id}` }));
        }
        state.writes += 1;
        state.creates += 1;
        const record: ZmAutomationRecord = JSON.parse(
          JSON.stringify({
            id: `rec-${state.nextId++}`,
            project: input.project,
            kind: "automation",
            name: input.name,
            enabled: input.enabled,
            owner: input.owner,
            home: input.home,
            task_id: input.taskId,
            rev: 1,
            created: NOW,
            updated: NOW,
            fields: input.fields,
            body: input.body,
            settings: input.settings,
          }),
        );
        state.records.set(record.id, record);
        return unconfirmed("create", record);
      }),
    patch: (id: string, change: ZmAutomationPatch) =>
      guard<ZmAutomationRecord, ZmAutomationConflict | ZmAutomationNotFound | ZmError>(() => {
        const record = state.records.get(id);
        if (record === undefined) {
          return Effect.fail(new ZmAutomationNotFound({ message: "not found" }));
        }
        if (change.rev !== record.rev) {
          return Effect.fail(new ZmAutomationConflict({ message: "changed since" }));
        }
        state.writes += 1;
        const {
          rev: _rev,
          install: _install,
          replaceFields: _replace,
          settings: _settings,
          ...top
        } = change;
        return unconfirmed(
          "patch",
          bump(record, {
            ...(top.name === undefined ? {} : { name: top.name }),
            ...(top.enabled === undefined ? {} : { enabled: top.enabled }),
            ...(top.owner === undefined ? {} : { owner: top.owner }),
            ...(top.body === undefined ? {} : { body: top.body }),
            fields: JSON.parse(JSON.stringify(applyFieldsPatch(record.fields, change))),
            settings: applySettingsPatch(record.settings ?? undefined, change) ?? null,
          }),
        );
      }),
    putHealth: (id: string, body: ZmAutomationHealth) =>
      guard<void, ZmAutomationConflict | ZmAutomationNotFound>(() => {
        const record = state.records.get(id);
        if (record === undefined) {
          return Effect.fail(new ZmAutomationNotFound({ message: "not found" }));
        }
        if (state.holders.get(record.project) !== body.install) {
          state.healthRefused += 1;
          return Effect.fail(new ZmAutomationConflict({ message: "not the home's holder" }));
        }
        state.health.push({ id, body: JSON.parse(JSON.stringify(body)) });
        return Effect.void;
      }),
    remove: (id: string, _install: string, _rev?: number) =>
      guard<undefined, ZmAutomationNotFound>(() => {
        const record = state.records.get(id);
        if (record === undefined) {
          return Effect.fail(new ZmAutomationNotFound({ message: "not found" }));
        }
        state.writes += 1;
        bump(record, { deleted: NOW });
        return Effect.undefined;
      }),
  };
  /** An approved proposal landing in zm (not the home's own write). */
  const approve = (id: string, change: Partial<ZmAutomationRecord>) =>
    bump(state.records.get(id)!, change);
  const resume = (id: string) => {
    const record = state.records.get(id)!;
    return bump(record, { resume_rev: record.rev + 1 });
  };
  const byTask = (taskId: string) =>
    [...state.records.values()].find((record) => record.task_id === taskId);
  return { state, records, approve, resume, byTask };
};
type FakeZm = ReturnType<typeof makeFakeZm>;

/** One install's disk: its install file and a claim copy per project. */
const claimKey = (project: string) => (project === PROJECT ? "claim" : `claim:${project}`);

const makeDisk = () => ({ files: new Map<string, string>(), unreadable: false });
type Disk = ReturnType<typeof makeDisk>;

const claimIo = (
  disk: Disk,
  zm: FakeZm,
  options: { readonly path?: string; readonly fingerprint?: string | null } = {},
): HomeClaim.HomeClaimIo => ({
  path: options.path ?? "/var/lib/z3/userdata",
  readInstall: Effect.sync(() => disk.files.get("install") ?? null),
  writeInstall: (text) => Effect.sync(() => void disk.files.set("install", text)),
  readClaim: (project) =>
    Effect.suspend(() =>
      disk.unreadable
        ? Effect.fail(new HomeClaim.ClaimFileError({ message: "permission denied" }))
        : Effect.succeed(disk.files.get(claimKey(project)) ?? null),
    ),
  writeClaim: (project, text) => Effect.sync(() => void disk.files.set(claimKey(project), text)),
  clearClaim: (project) => Effect.sync(() => void disk.files.delete(claimKey(project))),
  fingerprint: Effect.succeed(
    options.fingerprint === undefined ? "machine-1" : options.fingerprint,
  ),
  newId: Effect.sync(() => `install-${++zm.state.installs}`),
  machine: Effect.suspend(() =>
    zm.state.up
      ? Effect.succeed(HOME)
      : Effect.fail(new ZmError({ reason: "timed_out", message: "down" })),
  ),
  claimHome: (input) =>
    Effect.suspend((): ReturnType<HomeClaim.HomeClaimIo["claimHome"]> => {
      if (!zm.state.up) return Effect.fail(new ZmError({ reason: "timed_out", message: "down" }));
      zm.state.claims += 1;
      const held = zm.state.holders.get(input.project);
      if (held !== undefined && held !== input.install) {
        return Effect.fail(new ZmAutomationConflict({ message: `install ${held} holds it` }));
      }
      zm.state.holders.set(input.project, input.install);
      return Effect.succeed({ home: input.home, install: input.install, store: input.store });
    }),
});

const claimLayer = (settings: StoreSettings, io: HomeClaim.HomeClaimIo) =>
  Layer.effect(HomeClaim.ZmHomeClaim, HomeClaim.makeWith(settings, io));

const noTargets: ZmRunTargetsShape = {
  acquire: () => Effect.die("no run target expected"),
  status: () => Effect.die("no run target expected"),
  release: () => Effect.die("no run target expected"),
  askNew: () => Effect.die("no ask expected"),
  askShow: () => Effect.die("no ask expected"),
  askWithdraw: () => Effect.die("no ask expected"),
  askNote: () => Effect.die("no ask expected"),
  workComment: () => Effect.die("no comment expected"),
  workShow: () => Effect.die("no bead read expected"),
  workSetStatus: () => Effect.die("no bead write expected"),
  fileWork: () => Effect.die("no bead expected"),
};

const launchInto = (sent: Ref.Ref<ReadonlyArray<string>>) =>
  ((input: { readonly initialMessage: { readonly text: string } }) =>
    Ref.updateAndGet(sent, (all) => [...all, input.initialMessage.text]).pipe(
      Effect.map((all) => ({ threadId: ThreadId.make(`thread:${all.length}`) })),
    )) as unknown as ThreadLaunchService.ThreadLaunchService["Service"]["launch"];

/** The runtime's graph in small: the real scheduler and hooks, wrapped, over a fake zm. */
const harness = (
  claim: Layer.Layer<HomeClaim.ZmHomeClaim>,
  zm: FakeZm,
  sent: Ref.Ref<ReadonlyArray<string>>,
  options: {
    readonly scheduler?: typeof ScheduledTaskService.layer;
    readonly threads?: Partial<ThreadManagementService.ThreadManagementService["Service"]>;
    readonly targets?: ZmRunTargetsShape;
  } = {},
) =>
  wrapWith(options.scheduler ?? ScheduledTaskService.layer, claim, zm.records, {
    loop: false,
  }).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ManagedPolicy.layerTest(),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({ launch: launchInto(sent) }),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          namedProjectsRoot: "/projects",
          isScratchProject: () => Effect.succeed(false),
        }),
        Layer.mock(ThreadManagementService.ThreadManagementService)(options.threads ?? {}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        NodeCrypto.layer,
        Scheduler.layer,
        Layer.provideMerge(
          ZmScheduledTaskHooks.layerWith,
          Layer.mergeAll(
            Layer.succeed(ZmRunTargets, options.targets ?? noTargets),
            Layer.succeed(ScopeRepos.ZmScopeRepos, ScopeRepos.unavailable),
            ServerSettings.layerTest({}),
            claim,
          ),
        ),
      ),
    ),
  );

const pieces = (context: Context.Context<never>) => {
  const all = context as Context.Context<
    | ScheduledTaskService.ScheduledTaskService
    | ZmInnerScheduledTasks
    | ZmAutomationRecordStore
    | ZmScheduledTaskHooks.ZmScheduledTaskHooks
  >;
  const found = Context.get(all, ZmAutomationRecordStore);
  return {
    wrapped: Context.get(all, ScheduledTaskService.ScheduledTaskService),
    inner: Context.get(all, ZmInnerScheduledTasks),
    hooks: Context.get(all, ZmScheduledTaskHooks.ZmScheduledTaskHooks),
    active: found.active,
    claim: found.claim,
    definitions: Option.getOrUndefined(
      Context.getOption(
        context as Context.Context<DefinitionWrites.DefinitionWrites>,
        DefinitionWrites.DefinitionWrites,
      ),
    ),
    local: Option.getOrUndefined(
      Context.getOption(
        context as Context.Context<LocalTaskState.LocalTaskState>,
        LocalTaskState.LocalTaskState,
      ),
    ),
  };
};

const form = (overrides: Partial<ScheduledTaskUpsertInput> = {}): ScheduledTaskUpsertInput => ({
  title: "nightly triage",
  prompt: "Triage the queue",
  enabled: true,
  schedule: { type: "interval", everyMs: 3_600_000 },
  projectId: ProjectId.make("project:test"),
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
  runtimeMode: "full-access",
  interactionMode: "default",
  ...overrides,
});

/** A job's file names `team`, which publishes it into that project once it is listed. */
const teamed = (id: string, team: string | null = PROJECT) =>
  AutomationStore.ensureTables().pipe(
    Effect.andThen(AutomationStore.writeMeta(id, { ...AutomationStore.DEFAULT_META, team })),
  );

const insertTask = (
  sql: SqlClient.SqlClient,
  id: string,
  title: string,
  next: string | null,
  team: string | null = PROJECT,
) =>
  sql`INSERT INTO scheduled_tasks ${sql.insert({
    task_id: id,
    title,
    prompt: `Run ${title}`,
    enabled: 1,
    schedule_json: '{"type":"interval","everyMs":3600000}',
    project_id: "project:test",
    thread_id: null,
    workspace_strategy_json: '{"type":"root"}',
    model_selection_json: '{"instanceId":"codex","model":"gpt-5"}',
    runtime_mode: "full-access",
    interaction_mode: "default",
    created_by: "user",
    creation_source: "web",
    created_at: NOW,
    updated_at: NOW,
    next_run_at: next,
    last_run_at: null,
    last_run_status: "never",
    last_run_error: null,
    run_count: 0,
  })}`.pipe(Effect.andThen(teamed(id, team)));

const taskOf = (inner: ScheduledTaskService.ScheduledTaskService["Service"], id: string) =>
  inner.list().pipe(Effect.map(({ tasks }) => tasks.find((task) => task.id === id)));

const linkOf = (id: string) => RecordLinks.readLink(id);

const failure = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit) ? String(exit.cause) : "succeeded";

it.effect(
  "reads the store switch: zm with no project publishes nothing, and a dev server claims only when told",
  () =>
    Effect.sync(() => {
      assert.deepEqual(
        readStoreSettings({ store: "zm", projects: undefined, sync: undefined, devServer: false }),
        { mode: "zm", projects: [], claims: true, misconfigured: null },
      );
      // A file that can't be read is not an empty list: it would take every job back.
      assert.deepEqual(
        readStoreSettings({
          store: "zm",
          projects: undefined,
          projectsFile: "unreadable",
          zmProject: "zm",
          sync: undefined,
          devServer: false,
        }),
        { mode: "z3", projects: [], claims: false, misconfigured: PROJECTS_FILE_UNREADABLE },
      );
      // The brick's file, even empty, wins over the older one-project setting.
      assert.deepEqual(
        readStoreSettings({
          store: "zm",
          projects: undefined,
          projectsFile: [],
          zmProject: "zm",
          sync: undefined,
          devServer: false,
        }).projects,
        [],
      );
      for (const store of ["zm", undefined]) {
        // One name that is no slug refuses the whole list, so no job lands in the next one.
        assert.deepEqual(
          readStoreSettings({
            store,
            projects: parseProjects("zm, Harbor Team"),
            sync: undefined,
            devServer: false,
          }),
          { mode: "z3", projects: [], claims: false, misconfigured: ZM_PROJECT_NOT_SLUG },
        );
      }
      assert.include(
        readStoreSettings({ store: "zm", projects: ["p"], sync: undefined, devServer: true }),
        { mode: "zm", claims: false },
      );
      assert.include(
        readStoreSettings({ store: "zm", projects: ["p"], sync: "1", devServer: true }),
        { mode: "zm", claims: true },
      );
      assert.include(
        readStoreSettings({
          store: undefined,
          projects: undefined,
          sync: undefined,
          devServer: false,
        }),
        { mode: "z3", claims: false },
      );
      // An install from before the list keeps its one project.
      assert.deepEqual(
        readStoreSettings({
          store: "zm",
          projects: undefined,
          zmProject: "zm",
          sync: undefined,
          devServer: false,
        }),
        { mode: "zm", projects: ["zm"], claims: true, misconfigured: null },
      );
      // The env list wins over the brick's file; the file serves where no env is set.
      assert.deepEqual(
        readStoreSettings({
          store: "zm",
          projects: parseProjects("zm atlas,zm"),
          projectsFile: ["harbor"],
          sync: undefined,
          devServer: false,
        }).projects,
        ["zm", "atlas"],
      );
      assert.deepEqual(
        readStoreSettings({
          store: "zm",
          projects: parseProjects(" "),
          projectsFile: ["harbor"],
          sync: undefined,
          devServer: false,
        }),
        { mode: "zm", projects: ["harbor"], claims: true, misconfigured: null },
      );
    }),
);

it.effect(
  "the wrapped layer value builds one scheduler; zm mode wraps it and adds the writers",
  () =>
    Effect.gen(function* () {
      for (const settings of [ZM, Z3]) {
        let built = 0;
        const inner = ScheduledTaskService.ScheduledTaskService.of({
          list: () => Effect.succeed({ tasks: [] }),
        } as unknown as ScheduledTaskService.ScheduledTaskService["Service"]);
        const counted = Layer.effect(
          ScheduledTaskService.ScheduledTaskService,
          Effect.sync(() => {
            built += 1;
            return inner;
          }),
        );
        const zm = makeFakeZm();
        const provided = wrapWith(
          counted,
          claimLayer(settings, claimIo(makeDisk(), zm)),
          zm.records,
          { loop: false },
        );
        const seen: Array<{ service: unknown; writers: boolean }> = [];
        const consumer = () =>
          Layer.effectDiscard(
            Effect.gen(function* () {
              seen.push({
                service: yield* ScheduledTaskService.ScheduledTaskService,
                writers: Option.isSome(
                  yield* Effect.serviceOption(DefinitionWrites.DefinitionWrites),
                ),
              });
            }),
          );
        // As runtimeLayer.ts uses it: one value, provided to several consumers.
        yield* Effect.scoped(
          Layer.build(
            Layer.mergeAll(
              provided,
              consumer().pipe(Layer.provide(provided)),
              consumer().pipe(Layer.provide(provided)),
            ),
          ),
        ).pipe(Effect.provide(Layer.merge(SqlitePersistence.layerMemory, NodeCrypto.layer)));
        assert.equal(built, 1, `${settings.mode}: one inner scheduler`);
        assert.equal(seen.length, 2);
        assert.strictEqual(seen[0]!.service, seen[1]!.service);
        if (settings.mode === "zm") {
          assert.notStrictEqual(seen[0]!.service, inner);
          assert.isTrue(seen[0]!.writers);
        } else {
          assert.strictEqual(seen[0]!.service, inner);
          assert.isFalse(seen[0]!.writers);
        }
      }
    }),
);

it.effect("the home claim: a holder fires through a restart with zm down; copies never do", () =>
  Effect.gen(function* () {
    const zm = makeFakeZm();
    const disk = makeDisk();
    const holder = yield* HomeClaim.makeWith(ZM, claimIo(disk, zm));
    assert.equal((yield* holder.claim(PROJECT))._tag, "holds");
    assert.isNull(yield* holder.firingGate(PROJECT));
    assert.isTrue(disk.files.has("claim"));

    // Restart on the same machine with zm down: the confirmed copy names this install.
    zm.state.up = false;
    const restarted = yield* HomeClaim.makeWith(ZM, claimIo(disk, zm));
    assert.equal((yield* restarted.claim(PROJECT))._tag, "unreachable");
    assert.isNull(yield* restarted.firingGate(PROJECT));

    // A copy restored elsewhere on disk, or on a machine whose id differs: a new install.
    const copied = { files: new Map(disk.files), unreadable: false };
    const elsewhere = yield* HomeClaim.makeWith(
      ZM,
      claimIo(copied, zm, { path: "/backup/userdata" }),
    );
    assert.equal(yield* elsewhere.firingGate(PROJECT), HomeClaim.NOT_HOLDER);
    const otherMachine = { files: new Map(disk.files), unreadable: false };
    const moved = yield* HomeClaim.makeWith(
      ZM,
      claimIo(otherMachine, zm, { fingerprint: "machine-2" }),
    );
    assert.equal(yield* moved.firingGate(PROJECT), HomeClaim.NOT_HOLDER);
    // And once zm answers, the copy's claim is refused and it still fires nothing.
    zm.state.up = true;
    assert.equal((yield* moved.claim(PROJECT))._tag, "refused");
    assert.include(yield* moved.firingGate(PROJECT), "zm refused");

    // An unreadable claim fails closed.
    disk.unreadable = true;
    assert.equal(yield* restarted.firingGate(PROJECT), HomeClaim.CANNOT_TELL);
    assert.isFalse(yield* restarted.mayWrite(PROJECT));
  }),
);

const OTHER = "proj-two";
const TWO: StoreSettings = { ...ZM, projects: [PROJECT, OTHER] };

it.effect("two projects: one install holds the same home in both, through a restart", () =>
  Effect.gen(function* () {
    const zm = makeFakeZm();
    const disk = makeDisk();
    const holder = yield* HomeClaim.makeWith(TWO, claimIo(disk, zm));
    for (const project of [PROJECT, OTHER]) {
      assert.deepInclude(yield* holder.claim(project), { _tag: "holds", home: HOME });
    }
    assert.equal(zm.state.holders.get(PROJECT), zm.state.holders.get(OTHER));
    assert.isTrue(disk.files.has(claimKey(OTHER)));
    assert.isTrue(yield* holder.mayWriteDoor);
    // A delisted project is still claimed, so its jobs can be taken back; the door needs only the list.
    assert.deepInclude(yield* holder.claim("proj-off"), { _tag: "holds", home: HOME });
    assert.isTrue(yield* holder.mayWrite("proj-off"));

    zm.state.up = false;
    const restarted = yield* HomeClaim.makeWith(TWO, claimIo(disk, zm));
    const copy = yield* HomeClaim.makeWith(
      TWO,
      claimIo({ files: new Map(disk.files), unreadable: false }, zm, { path: "/backup/userdata" }),
    );
    for (const project of [PROJECT, OTHER]) {
      assert.equal((yield* restarted.claim(project))._tag, "unreachable");
      assert.isNull(yield* restarted.firingGate(project));
      assert.equal(yield* copy.firingGate(project), HomeClaim.NOT_HOLDER);
    }
  }),
);

it.effect(
  "the claim file from before claims were per project serves its project until replaced",
  () =>
    Effect.gen(function* () {
      const zm = makeFakeZm();
      const disk = makeDisk();
      assert.equal(
        (yield* (yield* HomeClaim.makeWith(ZM, claimIo(disk, zm))).claim(PROJECT))._tag,
        "holds",
      );
      disk.files.set("legacy", disk.files.get("claim")!);
      disk.files.delete("claim");
      const upgraded = (settings: StoreSettings) => {
        const io = claimIo(disk, zm);
        return HomeClaim.makeWith(settings, {
          ...io,
          ...HomeClaim.withLegacyClaim(io, {
            read: Effect.sync(() => disk.files.get("legacy") ?? null),
            remove: Effect.sync(() => void disk.files.delete("legacy")),
          }),
        });
      };
      zm.state.up = false;
      const restarted = yield* upgraded(TWO);
      assert.isNull(yield* restarted.firingGate(PROJECT));
      assert.equal(yield* restarted.firingGate(OTHER), HomeClaim.NOT_HOLDER);
      zm.state.up = true;
      assert.equal((yield* restarted.claim(PROJECT))._tag, "holds");
      assert.isTrue(disk.files.has("claim"));
      assert.isFalse(disk.files.has("legacy"));
    }),
);

it.effect("a link from before links kept a project goes stale, so the import finds it again", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE zm_automation_links (
      task_id TEXT PRIMARY KEY, record_id TEXT NOT NULL UNIQUE, listed_rev INTEGER,
      applied_rev INTEGER NOT NULL DEFAULT 0, applied_enabled INTEGER, failed_rev INTEGER,
      failed_error TEXT, agreed_hash TEXT, hold TEXT, hold_rev INTEGER, pending TEXT,
      thread_id TEXT, stale INTEGER NOT NULL DEFAULT 0)`;
    yield* sql`INSERT INTO zm_automation_links (task_id, record_id) VALUES ('task-old', 'rec-old')`;
    yield* RecordLinks.ensureLinkTables();
    assert.deepInclude(yield* linkOf("task-old"), { stale: true, zmProject: "" });
    assert.isFalse(yield* RecordLinks.anyImportDone());
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "an old link whose record is in another listed project is linked there, not made again",
  () =>
    Effect.gen(function* () {
      yield* seedTwo;
      const sql = yield* SqlClient.SqlClient;
      const zm = makeFakeZm();
      const sent = yield* Ref.make<ReadonlyArray<string>>([]);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { active } = pieces(
            yield* Layer.build(harness(claimLayer(TWO, claimIo(makeDisk(), zm)), zm, sent)),
          );
          yield* active!.projection.look;
          const record = zm.byTask("task-a")!;
          assert.equal(record.project, PROJECT);
          zm.state.records.set(record.id, { ...record, project: OTHER });
          // From before `team`: the job names none, and nothing is named until the import finds it.
          yield* teamed("task-a", null);
          yield* sql`DELETE FROM zm_automation_marks`;
          yield* RecordLinks.writeLink({
            ...(yield* linkOf("task-a"))!,
            zmProject: "",
            stale: true,
          });
          yield* sql`DELETE FROM zm_automation_imports`;

          yield* active!.projection.look;
          yield* active!.projection.look;
          assert.equal(zm.state.records.size, 2);
          assert.deepInclude(yield* linkOf("task-a"), { zmProject: OTHER, stale: false });
          assert.isNotNull(yield* RecordLinks.importDone(OTHER));
          assert.equal((yield* AutomationStore.readMeta("task-a")).meta.team, OTHER);
          assert.deepEqual(liveIn(zm, "task-a"), [OTHER]);
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("two projects: a claim refused in one stops only that project's jobs", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const zm = makeFakeZm();
    zm.state.holders.set(OTHER, "install-elsewhere");
    const sent = yield* Ref.make<ReadonlyArray<string>>([]);
    for (const id of ["task-home", "task-two", "task-new"]) yield* insertTask(sql, id, id, null);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(
          harness(claimLayer(TWO, claimIo(makeDisk(), zm)), zm, sent),
        );
        const { inner, hooks } = pieces(context);
        const claim = Context.get(
          context as Context.Context<HomeClaim.ZmHomeClaim>,
          HomeClaim.ZmHomeClaim,
        );
        assert.equal((yield* claim.claim(PROJECT))._tag, "holds");
        assert.equal((yield* claim.claim(OTHER))._tag, "refused");
        yield* RecordLinks.writeLink(RecordLinks.newLink("task-home", "rec-1", PROJECT));
        yield* RecordLinks.writeLink(RecordLinks.newLink("task-two", "rec-2", OTHER));

        const gate = (id: string) =>
          taskOf(inner, id).pipe(Effect.flatMap((task) => hooks.beforeRun(task!, "scheduled")));
        assert.isNull(yield* gate("task-home"));
        assert.include(yield* gate("task-two"), "zm refused");
        // An unlinked job fires on its team's project.
        assert.isNull(yield* gate("task-new"));
        // The door writes only while every listed project is held.
        assert.isFalse(yield* claim.mayWriteDoor);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "z3 mode claims only with a project, keeps firing when refused, and a later zm start reads it",
  () =>
    Effect.gen(function* () {
      const zm = makeFakeZm();
      const untouched = makeDisk();
      const noProject = yield* HomeClaim.makeWith(
        { ...Z3, projects: [], claims: false },
        claimIo(untouched, zm),
      );
      assert.equal((yield* noProject.claim(PROJECT))._tag, "off");
      assert.equal(zm.state.claims, 0);
      assert.isNull(yield* noProject.firingGate(PROJECT));
      assert.equal(untouched.files.size, 0);

      const disk = makeDisk();
      const home = yield* HomeClaim.makeWith(Z3, claimIo(disk, zm));
      assert.equal((yield* home.claim(PROJECT))._tag, "holds");
      assert.include(disk.files.get("claim"), '"store":"z3"');
      // The first zm-mode start with zm down fires from the z3-mode claim naming itself.
      zm.state.up = false;
      const switched = yield* HomeClaim.makeWith(ZM, claimIo(disk, zm));
      assert.isNull(yield* switched.firingGate(PROJECT));
      // A copy without a claim on disk fires nothing.
      const bare = yield* HomeClaim.makeWith(ZM, claimIo(makeDisk(), zm));
      assert.equal(yield* bare.firingGate(PROJECT), HomeClaim.NOT_HOLDER);

      // A z3-mode install refused since: it logs, clears its copy and keeps firing in z3 mode,
      // and a later zm start on it fires nothing.
      zm.state.up = true;
      const second = makeDisk();
      const refusedZ3 = yield* HomeClaim.makeWith(Z3, claimIo(second, zm));
      assert.equal((yield* refusedZ3.claim(PROJECT))._tag, "refused");
      assert.isFalse(second.files.has("claim"));
      assert.isNull(yield* refusedZ3.firingGate(PROJECT));
      zm.state.up = false;
      const afterRefusal = yield* HomeClaim.makeWith(ZM, claimIo(second, zm));
      assert.equal(yield* afterRefusal.firingGate(PROJECT), HomeClaim.NOT_HOLDER);
    }),
);

it.effect(
  "with the claim unreadable every firing is skipped: scheduled, manual, webhook, report",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* TestClock.setTime(Date.parse(NOW) - 60_000);
      yield* insertTask(sql, "task-due", "due job", NOW);
      const zm = makeFakeZm();
      const disk = makeDisk();
      const sent = yield* Ref.make<ReadonlyArray<string>>([]);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { inner, hooks } = pieces(
            yield* Layer.build(harness(claimLayer(ZM, claimIo(disk, zm)), zm, sent)),
          );
          disk.unreadable = true;
          const due = (yield* taskOf(inner, "task-due"))!;
          for (const trigger of ["scheduled", "manual", "webhook"] as const) {
            assert.equal(yield* hooks.beforeRun(due, trigger), HomeClaim.CANNOT_TELL);
          }
          yield* AutomationStore.writeMeta("task-due", {
            ...AutomationStore.DEFAULT_META,
            team: PROJECT,
            action: "report",
          });
          // Before the report webhook's own early return, which would let it through.
          assert.equal(yield* hooks.beforeRun(due, "webhook"), HomeClaim.CANNOT_TELL);
          yield* teamed("task-due");

          const manual = yield* Effect.exit(inner.runNow({ id: due.id }));
          assert.include(failure(manual), HomeClaim.CANNOT_TELL);
          const moved = yield* inner.subscribeList().pipe(
            Stream.filter(({ tasks }) => (tasks[0]?.nextRunAt ?? NOW) > NOW),
            Stream.runHead,
            Effect.forkScoped,
          );
          yield* TestClock.adjust("70 seconds");
          yield* Fiber.join(moved);
        }),
      );
      assert.deepEqual(yield* Ref.get(sent), []);
      const rows = yield* sql<{ trigger: string; status: string; result: string | null }>`
      SELECT trigger, status, result FROM zm_automation_runs WHERE trigger = 'scheduled'`;
      assert.deepInclude(rows, {
        trigger: "scheduled",
        status: "skipped",
        result: HomeClaim.CANNOT_TELL,
      });
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

/** A zm-mode home that has imported its two tasks. */
const importedHome = Effect.fn("test.importedHome")(function* (
  zm: FakeZm,
  disk: Disk,
  sent: Ref.Ref<ReadonlyArray<string>>,
  options?: Parameters<typeof harness>[3],
) {
  const parts = pieces(
    yield* Layer.build(harness(claimLayer(ZM, claimIo(disk, zm)), zm, sent, options)),
  );
  yield* parts.active!.projection.look;
  assert.isNotNull(yield* RecordLinks.importDone(PROJECT));
  return parts;
});

const seedTwo = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* TestClock.setTime(Date.parse(NOW));
  yield* insertTask(sql, "task-a", "job a", "2026-11-17T13:00:00.000Z");
  yield* insertTask(sql, "task-b", "job b", "2026-11-17T13:00:00.000Z");
});

it.effect(
  "imports, applies a zm edit within one look, and every writer survives a later edit",
  () =>
    Effect.gen(function* () {
      yield* seedTwo;
      const sql = yield* SqlClient.SqlClient;
      yield* insertTask(sql, "task-c", "job c", null);
      yield* sql`UPDATE scheduled_tasks SET thread_id = 'thread:c', thread_mode = 'continue' WHERE task_id = 'task-c'`;
      const zm = makeFakeZm();
      const sent = yield* Ref.make<ReadonlyArray<string>>([]);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { inner, wrapped, definitions, local, active } = yield* importedHome(
            zm,
            makeDisk(),
            sent,
          );
          assert.equal(zm.state.records.size, 3);
          const a = zm.byTask("task-a")!;
          zm.approve(a.id, { body: "Edited in zm" });
          yield* active!.projection.look;
          assert.equal((yield* taskOf(inner, "task-a"))!.prompt, "Edited in zm");

          // Every writer, then an unrelated zm edit to the same record: each effect stays.
          yield* wrapped.upsert({
            ...form({ title: "renamed by form" }),
            id: ScheduledTaskId.make("task-a"),
          });
          yield* definitions!.describe("task-a", "what it does");
          yield* definitions!.setSignal("task-a", "zm-sig1");
          yield* definitions!.setOwner("task-a", "zm-own1");
          yield* definitions!.editPrompt((yield* taskOf(inner, "task-a"))!, "Prompt by digest");
          yield* local!.autoPause(ScheduledTaskId.make("task-b"), NOW);
          yield* wrapped.setEnabled({ id: ScheduledTaskId.make("task-a"), enabled: false });
          // A file save, a thread move and a retire.
          const c = (yield* taskOf(inner, "task-c"))!;
          const file = writeAutomationFile(c, {
            ...(yield* AutomationStore.readMeta("task-c")).meta,
            family: "nightly",
            team: PROJECT,
          });
          const read = readAutomationFile(file, {
            existing: c,
            localZone: "UTC",
            nowMs: Date.parse(NOW),
            cloudNames: [],
          });
          assert.isTrue(read.ok, read.ok ? "" : read.error);
          if (read.ok) {
            yield* definitions!.putFile({ existing: c, fields: read.input, meta: read.meta });
          }
          yield* wrapped.moveThreadTasks({
            threadIds: [ThreadId.make("thread:c")],
            projectId: ProjectId.make("project:other"),
          });
          yield* definitions!.retire((yield* taskOf(inner, "task-c"))!);
          const recordC = zm.byTask("task-c")!;
          zm.approve(recordC.id, { body: "Edited in zm too" });
          const now = zm.byTask("task-a")!;
          zm.approve(now.id, {
            fields: { ...now.fields, labels: ["unrelated"], team: "elsewhere" },
          });
          zm.approve(zm.byTask("task-b")!.id, { name: "job b, renamed in zm" });
          yield* active!.projection.look;

          const taskA = (yield* taskOf(inner, "task-a"))!;
          const metaA = (yield* AutomationStore.readMeta("task-a")).meta;
          assert.include(taskA, {
            title: "renamed by form",
            prompt: "Prompt by digest",
            enabled: false,
          });
          assert.include(metaA, {
            description: "what it does",
            signal: "zm-sig1",
            owner: "zm-own1",
          });
          assert.deepEqual(metaA.labels, ["unrelated"]);
          const taskB = (yield* taskOf(inner, "task-b"))!;
          assert.include(taskB, { title: "job b, renamed in zm", enabled: false });
          assert.equal((yield* linkOf("task-b"))!.hold, "auto");
          assert.isTrue(zm.byTask("task-b")!.enabled);
          const taskC = (yield* taskOf(inner, "task-c"))!;
          assert.include(taskC, {
            projectId: ProjectId.make("project:other"),
            enabled: false,
            prompt: "Edited in zm too",
          });
          assert.include((yield* AutomationStore.readMeta("task-c")).meta, {
            family: "nightly",
            team: PROJECT,
          });
          assert.isFalse(zm.byTask("task-c")!.enabled);
          // `team` is only a person's save here: zm never holds it, and no apply sets or drops it.
          assert.notProperty(zm.byTask("task-c")!.fields, "team");
          assert.equal(metaA.team, PROJECT);
          assert.equal((yield* AutomationStore.readMeta("task-b")).meta.team, PROJECT);

          const teamAfterZmEdit = (taskId: string) =>
            Effect.gen(function* () {
              const record = zm.byTask(taskId)!;
              zm.approve(record.id, { body: `${record.body} again` });
              yield* active!.projection.look;
              return (yield* AutomationStore.readMeta(taskId)).meta.team;
            });
          // zm's own `team` on task-a's record (a stray) set nothing; a person's choice holds.
          assert.equal(yield* teamAfterZmEdit("task-a"), PROJECT);
          // A new job keeps the team its file names.
          const fresh = readAutomationFile(
            writeAutomationFile(taskA, { ...metaA, team: PROJECT }),
            { existing: null, localZone: "UTC", nowMs: Date.parse(NOW), cloudNames: [] },
          );
          if (!fresh.ok) return assert.fail(fresh.error);
          const made = yield* definitions!.putFile({
            existing: null,
            fields: { ...fresh.input, title: "made with a team" },
            meta: fresh.meta,
          });
          assert.equal(yield* teamAfterZmEdit(made.id), PROJECT);
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "holds: an auto-paused task's edits keep its pause; enables, resumes and repairs end it",
  () =>
    Effect.gen(function* () {
      yield* seedTwo;
      const zm = makeFakeZm();
      const sent = yield* Ref.make<ReadonlyArray<string>>([]);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { inner, wrapped, definitions, local, active } = yield* importedHome(
            zm,
            makeDisk(),
            sent,
          );
          const idB = ScheduledTaskId.make("task-b");
          yield* local!.autoPause(idB, NOW);
          // A prompt edit and a form save of the paused task, shown off: pause and intent stay.
          yield* definitions!.editPrompt((yield* taskOf(inner, "task-b"))!, "New prompt");
          yield* wrapped.upsert({ ...form({ title: "job b", enabled: false }), id: idB });
          assert.equal((yield* linkOf("task-b"))!.hold, "auto");
          assert.isTrue(zm.byTask("task-b")!.enabled);
          assert.isFalse((yield* taskOf(inner, "task-b"))!.enabled);

          // A person's enable ends the pause; their disable then means off.
          yield* wrapped.setEnabled({ id: idB, enabled: true });
          assert.isNull((yield* linkOf("task-b"))!.hold);
          assert.isTrue((yield* taskOf(inner, "task-b"))!.enabled);
          yield* wrapped.setEnabled({ id: idB, enabled: false });
          assert.isFalse(zm.byTask("task-b")!.enabled);
          const row = yield* AutomationStore.readMeta("task-b");
          const off = (yield* taskOf(inner, "task-b"))!;
          assert.isFalse(
            intent({ enabled: off.enabled, autoPausedAt: row.autoPausedAt, hold: null }),
          );

          // A form enable of an owner-off task turns the record on.
          yield* wrapped.upsert({ ...form({ title: "job b", prompt: "New prompt" }), id: idB });
          assert.isTrue(zm.byTask("task-b")!.enabled);
          assert.isTrue((yield* taskOf(inner, "task-b"))!.enabled);

          // An approved resume ends a pause; not when the record says off.
          yield* local!.autoPause(idB, NOW);
          zm.resume(zm.byTask("task-b")!.id);
          yield* active!.projection.look;
          assert.isTrue((yield* taskOf(inner, "task-b"))!.enabled);
          assert.isNull((yield* linkOf("task-b"))!.hold);
          yield* local!.autoPause(idB, NOW);
          const recordB = zm.byTask("task-b")!;
          zm.approve(recordB.id, { enabled: false });
          zm.resume(recordB.id);
          yield* active!.projection.look;
          assert.isFalse((yield* taskOf(inner, "task-b"))!.enabled);

          // A repair: the new prompt applied, the pause ended, then a run of the new prompt.
          const idA = ScheduledTaskId.make("task-a");
          yield* local!.autoPause(idA, NOW);
          yield* definitions!.editPrompt((yield* taskOf(inner, "task-a"))!, "Repaired prompt", {
            enable: true,
          });
          yield* local!.runNow(idA);
          assert.isTrue((yield* taskOf(inner, "task-a"))!.enabled);
          assert.equal(zm.byTask("task-a")!.body, "Repaired prompt");
          assert.include((yield* Ref.get(sent)).at(-1), "Repaired prompt");
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "tombstones, lost rows, retried and refused creates, and secrets that never reach zm",
  () =>
    Effect.gen(function* () {
      yield* seedTwo;
      const zm = makeFakeZm();
      const sent = yield* Ref.make<ReadonlyArray<string>>([]);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { inner, wrapped, active } = yield* importedHome(zm, makeDisk(), sent);
          // A delete in zm stops the task within one look.
          zm.approve(zm.byTask("task-a")!.id, { deleted: NOW });
          yield* active!.projection.look;
          assert.isUndefined(yield* taskOf(inner, "task-a"));
          assert.isNull(yield* linkOf("task-a"));

          // A lost row comes back with the same id.
          yield* inner.delete({ id: ScheduledTaskId.make("task-b") });
          yield* active!.projection.look;
          assert.equal((yield* taskOf(inner, "task-b"))?.title, "job b");

          // A one-time job's row gone after its time ran (upstream removes it): tombstoned, not
          // rebuilt, so it is never refused as past. Before its time, a lost row comes back.
          yield* teamed("task-once");
          yield* wrapped.upsert({
            id: ScheduledTaskId.make("task-once"),
            ...form({
              title: "one time",
              schedule: { type: "once", runAt: "2026-11-17T13:00:00.000Z" },
            }),
          });
          yield* inner.delete({ id: ScheduledTaskId.make("task-once") });
          yield* active!.projection.look;
          assert.equal((yield* taskOf(inner, "task-once"))?.title, "one time");
          yield* TestClock.adjust("2 hours");
          yield* inner.delete({ id: ScheduledTaskId.make("task-once") });
          // As a build without this left it: the rebuild already refused at the applied rev.
          const stuck = (yield* linkOf("task-once"))!;
          yield* RecordLinks.writeLink({
            ...stuck,
            failedRev: stuck.appliedRev,
            failedError: "The run time has passed. Pick a time in the future.",
          });
          yield* active!.projection.look;
          yield* active!.projection.look;
          assert.isUndefined(yield* taskOf(inner, "task-once"));
          assert.isNull(yield* linkOf("task-once"));
          assert.isDefined(zm.byTask("task-once")?.deleted);

          // A retried create (same command id) makes one record and one task.
          const before = zm.state.records.size;
          const create = { ...form({ title: "made twice" }), commandId: CommandId.make("cmd-1") };
          yield* teamed("scheduled-task:cmd-1");
          const first = yield* wrapped.upsert(create);
          const again = yield* wrapped.upsert(create);
          assert.equal(first.task.id, "scheduled-task:cmd-1");
          assert.equal(again.task.id, first.task.id);
          assert.equal(zm.state.records.size, before + 1);

          // A signed webhook keeps its secret here; zm never sees it.
          yield* teamed("task-signed");
          const signed = yield* wrapped.upsert({
            id: ScheduledTaskId.make("task-signed"),
            ...form({
              title: "signed hook",
              schedule: {
                type: "webhook",
                signature: {
                  header: "X-Sig",
                  encoding: "hex",
                  prefix: "sha256=",
                  secret: "s3cr3t-value",
                },
              },
            }),
          });
          assert.isTrue(signed.task.webhook?.hasSecret);
          assert.notInclude(JSON.stringify([...zm.state.records.values()]), "s3cr3t-value");

          // A create the home then refuses is tombstoned in zm.
          yield* teamed("task-late");
          const refused = yield* Effect.exit(
            wrapped.upsert({
              id: ScheduledTaskId.make("task-late"),
              ...form({
                title: "too late",
                schedule: { type: "once", runAt: "2026-11-01T00:00:00.000Z" },
              }),
            }),
          );
          assert.isTrue(Exit.isFailure(refused));
          const orphan = [...zm.state.records.values()].find(
            (record) => record.name === "too late",
          );
          assert.isDefined(orphan?.deleted);
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("zm down: tasks keep firing, edits are refused, a stop is held and pushed later", () =>
  Effect.gen(function* () {
    yield* seedTwo;
    const zm = makeFakeZm();
    const sent = yield* Ref.make<ReadonlyArray<string>>([]);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { inner, wrapped, active, claim } = yield* importedHome(zm, makeDisk(), sent);
        zm.state.up = false;
        assert.isNull(yield* claim.firingGate(PROJECT));
        const edit = yield* Effect.exit(
          wrapped.upsert({
            ...form({ title: "edited offline" }),
            id: ScheduledTaskId.make("task-a"),
          }),
        );
        assert.include(failure(edit), ZM_DOWN);
        yield* wrapped.setEnabled({ id: ScheduledTaskId.make("task-a"), enabled: false });
        assert.isFalse((yield* taskOf(inner, "task-a"))!.enabled);
        assert.equal((yield* linkOf("task-a"))!.hold, "stop");
        assert.isTrue(zm.byTask("task-a")!.enabled);

        zm.state.up = true;
        yield* active!.projection.look;
        assert.isFalse(zm.byTask("task-a")!.enabled);
        assert.isNull((yield* linkOf("task-a"))!.hold);
        assert.isFalse((yield* taskOf(inner, "task-a"))!.enabled);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("an import killed midway finishes on restart, making no second record", () =>
  Effect.gen(function* () {
    yield* seedTwo;
    // One task zm would refuse (its name is over 200 bytes) stays unlinked and blocks no other.
    yield* insertTask(yield* SqlClient.SqlClient, "task-long", "x".repeat(201), null);
    const zm = makeFakeZm();
    const disk = makeDisk();
    const sent = yield* Ref.make<ReadonlyArray<string>>([]);
    zm.state.failCreateAfter = 1;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { active, wrapped } = pieces(
          yield* Layer.build(harness(claimLayer(ZM, claimIo(disk, zm)), zm, sent)),
        );
        yield* active!.store.claim.claim(PROJECT);
        assert.isNull(yield* runImport(active!.store, PROJECT));
        assert.isNull(yield* RecordLinks.importDone(PROJECT));
        assert.equal(zm.state.records.size, 1);
        // Until the marker, definition writes wait.
        const early = yield* Effect.exit(
          wrapped.upsert({ ...form(), id: ScheduledTaskId.make("task-a") }),
        );
        assert.include(failure(early), IMPORTING);
      }),
    );
    yield* Effect.scoped(importedHome(zm, disk, sent));
    assert.equal(zm.state.records.size, 2);
    assert.isNotNull(yield* linkOf("task-a"));
    assert.isNotNull(yield* linkOf("task-b"));
    assert.isNull(yield* linkOf("task-long"));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a takeover from a stale copy (no links) changes no record; zm's version applies", () =>
  Effect.gen(function* () {
    yield* seedTwo;
    const zm = makeFakeZm();
    const sent = yield* Ref.make<ReadonlyArray<string>>([]);
    yield* Effect.scoped(importedHome(zm, makeDisk(), sent));
    const a = zm.byTask("task-a")!;
    zm.approve(a.id, { body: "Newer in zm" });
    const sql = yield* SqlClient.SqlClient;
    // The copy: same tasks, no link rows, no marker; a person gave it the home.
    yield* sql`DELETE FROM zm_automation_links`;
    yield* sql`DELETE FROM zm_automation_imports`;
    zm.state.holder = null;
    const writes = zm.state.writes;
    const revs = [...zm.state.records.values()].map((record) => record.rev);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { inner } = yield* importedHome(zm, makeDisk(), sent);
        assert.equal(zm.state.writes, writes);
        assert.deepEqual(
          [...zm.state.records.values()].map((record) => record.rev),
          revs,
        );
        assert.equal((yield* taskOf(inner, "task-a"))!.prompt, "Newer in zm");
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "switch, roll back, switch again: local edits win, pauses stay, one conflict holds alone",
  () =>
    Effect.gen(function* () {
      yield* seedTwo;
      const sql = yield* SqlClient.SqlClient;
      yield* insertTask(sql, "task-c", "job c", "2026-11-17T13:00:00.000Z");
      const zm = makeFakeZm();
      const disk = makeDisk();
      const sent = yield* Ref.make<ReadonlyArray<string>>([]);
      yield* Effect.scoped(importedHome(zm, disk, sent));

      // Rolled back to z3: writes go straight to the scheduler; Z3 pauses a task meanwhile.
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { wrapped, inner, active } = pieces(
            yield* Layer.build(harness(claimLayer(Z3, claimIo(disk, zm)), zm, sent)),
          );
          assert.isNull(active);
          assert.strictEqual(wrapped, inner);
          assert.isTrue((yield* linkOf("task-a"))!.stale);
          assert.isNull(yield* RecordLinks.importDone(PROJECT));
          yield* inner.upsert({
            ...form({ title: "edited during rollback" }),
            id: ScheduledTaskId.make("task-a"),
            requireExisting: true,
          });
          yield* AutomationStore.markAutoPaused("task-b", NOW);
          yield* inner.setEnabled({ id: ScheduledTaskId.make("task-b"), enabled: false });
          yield* inner.upsert({
            ...form({ title: "job c, local" }),
            id: ScheduledTaskId.make("task-c"),
            requireExisting: true,
          });
        }),
      );
      // Meanwhile zm took an approved change to task c too.
      zm.approve(zm.byTask("task-c")!.id, { name: "job c, zm" });
      const writesBefore = zm.state.writes;

      yield* Effect.scoped(
        Effect.gen(function* () {
          const { inner, wrapped, active } = yield* importedHome(zm, disk, sent);
          assert.equal(zm.byTask("task-a")!.name, "edited during rollback");
          assert.isAbove(zm.state.writes, writesBefore);
          assert.equal((yield* linkOf("task-b"))!.hold, "auto");
          assert.isTrue(zm.byTask("task-b")!.enabled);
          assert.isFalse((yield* taskOf(inner, "task-b"))!.enabled);

          assert.equal((yield* linkOf("task-c"))!.hold, "conflict");
          const blocked = yield* Effect.exit(
            wrapped.upsert({ ...form({ title: "again" }), id: ScheduledTaskId.make("task-c") }),
          );
          assert.include(failure(blocked), IN_CONFLICT);
          yield* wrapped.upsert({
            ...form({ title: "job a, after" }),
            id: ScheduledTaskId.make("task-a"),
          });
          yield* active!.projection.look;
          assert.equal((yield* taskOf(inner, "task-c"))!.title, "job c, local");
          assert.equal((yield* taskOf(inner, "task-a"))!.title, "job a, after");
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "the way out in Mezze: keep local and take zm each end a conflict, send to zm, a secret applies",
  () =>
    Effect.gen(function* () {
      yield* seedTwo;
      const sql = yield* SqlClient.SqlClient;
      yield* insertTask(sql, "task-c", "job c", "2026-11-17T13:00:00.000Z");
      const zm = makeFakeZm();
      zm.state.refuseCreate.add("task-b");
      const disk = makeDisk();
      const sent = yield* Ref.make<ReadonlyArray<string>>([]);
      yield* Effect.scoped(importedHome(zm, disk, sent));
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { inner } = pieces(
            yield* Layer.build(harness(claimLayer(Z3, claimIo(disk, zm)), zm, sent)),
          );
          for (const id of ["task-a", "task-c"]) {
            yield* inner.upsert({
              ...form({ title: `${id}, local` }),
              id: ScheduledTaskId.make(id),
              requireExisting: true,
            });
          }
        }),
      );
      zm.approve(zm.byTask("task-a")!.id, { name: "task-a, zm" });
      zm.approve(zm.byTask("task-c")!.id, { name: "task-c, zm" });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const { inner, wrapped, active } = yield* importedHome(zm, disk, sent);
          const { store, health } = active!;
          assert.equal((yield* linkOf("task-a"))!.hold, "conflict");
          assert.equal((yield* linkOf("task-c"))!.hold, "conflict");

          const versions = yield* conflictVersions(store, "task-a");
          assert.include(versions.local!, "name: task-a, local");
          assert.include(versions.zm!, "name: task-a, zm");

          // Keep local: zm takes this machine's version; edits work again.
          yield* keepLocal(store, health, "task-a");
          assert.equal(zm.byTask("task-a")!.name, "task-a, local");
          assert.isNull((yield* linkOf("task-a"))!.hold);
          yield* active!.projection.look;
          assert.equal((yield* taskOf(inner, "task-a"))!.title, "task-a, local");
          yield* wrapped.upsert({
            ...form({ title: "a after" }),
            id: ScheduledTaskId.make("task-a"),
          });
          assert.equal(zm.byTask("task-a")!.name, "a after");

          // Take zm: zm's version is applied here.
          yield* takeZm(store, health, "task-c");
          assert.equal((yield* taskOf(inner, "task-c"))!.title, "task-c, zm");
          assert.equal((yield* linkOf("task-c"))!.appliedRev, zm.byTask("task-c")!.rev);
          const again = yield* Effect.exit(keepLocal(store, health, "task-c"));
          assert.include(failure(again), NOT_IN_CONFLICT);

          // Unlinked (zm refused it at import): sent once zm takes it.
          assert.isNull(yield* linkOf("task-b"));
          zm.state.refuseCreate.delete("task-b");
          yield* sendToZm(store, health, "task-b");
          assert.equal((yield* linkOf("task-b"))!.recordId, zm.byTask("task-b")!.id);
          assert.equal(zm.byTask("task-b")!.name, "job b");
          const twice = yield* Effect.exit(sendToZm(store, health, "task-b"));
          assert.include(failure(twice), ALREADY_LINKED);

          // A signed webhook whose row is lost waits for its secret, then applies with it.
          yield* teamed("task-signed");
          const signed = yield* wrapped.upsert({
            id: ScheduledTaskId.make("task-signed"),
            ...form({
              title: "signed hook",
              schedule: {
                type: "webhook",
                signature: { header: "X-Sig", encoding: "hex", prefix: "sha256=", secret: "s3" },
              },
            }),
          });
          yield* inner.delete({ id: signed.task.id });
          yield* active!.projection.look;
          const waiting = (yield* linkOf(signed.task.id))!;
          assert.equal(waiting.failedError, SECRET_MISSING);
          assert.isUndefined(yield* taskOf(inner, signed.task.id));
          const applied = yield* active!.projection.setSecret(waiting.recordId, {
            secret: "new-secret",
          });
          assert.equal(applied._tag, "applied");
          assert.isTrue((yield* taskOf(inner, signed.task.id))!.webhook?.hasSecret);
          assert.isNull((yield* linkOf(signed.task.id))!.failedRev);
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a thread's deletion tombstones its tasks' records, held while zm is down", () =>
  Effect.gen(function* () {
    yield* seedTwo;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE scheduled_tasks SET thread_id = 'thread:bound' WHERE task_id = 'task-a'`;
    const zm = makeFakeZm();
    const sent = yield* Ref.make<ReadonlyArray<string>>([]);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { inner, wrapped, active } = yield* importedHome(zm, makeDisk(), sent);
        zm.state.up = false;
        yield* wrapped.deleteForThread(ThreadId.make("thread:bound"));
        assert.isUndefined(yield* taskOf(inner, "task-a"));
        assert.deepEqual((yield* linkOf("task-a"))!.pending, { delete: true });
        // Held before an upgrade: the migrated link has no project and is stale; it still goes.
        yield* RecordLinks.writeLink({ ...(yield* linkOf("task-a"))!, zmProject: "", stale: true });
        zm.state.up = true;
        yield* active!.projection.look;
        assert.isDefined(zm.byTask("task-a")!.deleted);
        assert.isNull(yield* linkOf("task-a"));
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("z3 mode: the scheduler tag is the inner service and writes never touch zm", () =>
  Effect.gen(function* () {
    yield* seedTwo;
    const zm = makeFakeZm();
    const sent = yield* Ref.make<ReadonlyArray<string>>([]);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { wrapped, inner, active, definitions } = pieces(
          yield* Layer.build(
            harness(
              claimLayer({ ...Z3, projects: [], claims: false }, claimIo(makeDisk(), zm)),
              zm,
              sent,
            ),
          ),
        );
        assert.strictEqual(wrapped, inner);
        assert.isNull(active);
        assert.isUndefined(definitions);
        yield* wrapped.upsert({
          ...form({ title: "local edit" }),
          id: ScheduledTaskId.make("task-a"),
        });
        assert.equal(zm.state.records.size, 0);
        assert.equal(zm.state.claims, 0);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a held thread move pushed by a look keeps a pause or stop written while it waited", () =>
  Effect.gen(function* () {
    yield* seedTwo;
    const sql = yield* SqlClient.SqlClient;
    yield* insertTask(sql, "task-c", "job c", "2026-11-17T13:00:00.000Z");
    yield* sql`UPDATE scheduled_tasks SET thread_id = 'thread:m', thread_mode = 'continue'`;
    const zm = makeFakeZm();
    const sent = yield* Ref.make<ReadonlyArray<string>>([]);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { inner, wrapped, active } = yield* importedHome(zm, makeDisk(), sent);
        zm.state.up = false;
        yield* wrapped.moveThreadTasks({
          threadIds: [ThreadId.make("thread:m")],
          projectId: ProjectId.make("project:other"),
        });
        assert.deepEqual((yield* linkOf("task-a"))!.pending, { project: "project:other" });
        zm.state.up = true;
        // The look has read every link; while it pushes the first, Z3 pauses one of the others
        // and a person's stop of the last can't reach zm, so it is held.
        const paused: string[] = [];
        zm.state.onGet = (recordId) =>
          Effect.gen(function* () {
            const first = [...zm.state.records.values()].find((r) => r.id === recordId)!.task_id;
            const [auto, stop] = ["task-a", "task-b", "task-c"].filter((id) => id !== first);
            paused.push(auto!, stop!);
            yield* AutomationStore.markAutoPaused(auto!, NOW);
            yield* inner.setEnabled({ id: ScheduledTaskId.make(auto!), enabled: false });
            const autoLink = (yield* linkOf(auto!))!;
            yield* RecordLinks.writeLink({
              ...autoLink,
              hold: "auto",
              holdRev: autoLink.listedRev,
            });
            yield* inner.setEnabled({ id: ScheduledTaskId.make(stop!), enabled: false });
            const stopLink = (yield* linkOf(stop!))!;
            yield* RecordLinks.writeLink({
              ...stopLink,
              hold: "stop",
              holdRev: stopLink.listedRev,
            });
          }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie);
        yield* active!.projection.look;
        const [auto, stop] = paused;
        assert.isFalse((yield* taskOf(inner, auto!))!.enabled);
        assert.equal((yield* linkOf(auto!))!.hold, "auto");
        assert.isFalse((yield* taskOf(inner, stop!))!.enabled);
        assert.isFalse(zm.byTask(stop!)!.enabled);
        for (const id of ["task-a", "task-b", "task-c"]) {
          assert.equal(zm.byTask(id)!.fields.project, "project:other");
        }
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a create zm saved without confirming is found; a file saved again makes one task", () =>
  Effect.gen(function* () {
    yield* seedTwo;
    const zm = makeFakeZm();
    const sent = yield* Ref.make<ReadonlyArray<string>>([]);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { inner, definitions, active } = yield* importedHome(zm, makeDisk(), sent);
        const a = (yield* taskOf(inner, "task-a"))!;
        const read = readAutomationFile(
          writeAutomationFile(a, (yield* AutomationStore.readMeta("task-a")).meta),
          { existing: null, localZone: "UTC", nowMs: Date.parse(NOW), cloudNames: [] },
        );
        assert.isTrue(read.ok, read.ok ? "" : read.error);
        if (!read.ok) return;
        const named = (title: string) => ({ ...read.input, title });
        const count = (title: string) =>
          Effect.gen(function* () {
            const { tasks } = yield* inner.list();
            return {
              records: [...zm.state.records.values()].filter((r) => r.name === title).length,
              tasks: tasks.filter((task) => task.title === title).length,
            };
          });

        // zm took it but answered late: the answer says saved, and the task is here.
        zm.state.commitThenTimeout = "create";
        const saved = yield* definitions!.putFile({
          existing: null,
          fields: named("late answer"),
          meta: read.meta,
        });
        assert.equal(saved.title, "late answer");
        assert.deepEqual(yield* count("late answer"), { records: 1, tasks: 1 });

        // zm took it, then could not be asked: never "not saved"; saving again makes one task.
        zm.state.commitThenTimeout = "create";
        zm.state.downAfter = true;
        const unsure = yield* Effect.exit(
          definitions!.putFile({ existing: null, fields: named("saved twice"), meta: read.meta }),
        );
        assert.include(failure(unsure), UNCONFIRMED);
        assert.notInclude(failure(unsure), ZM_DOWN);
        zm.state.up = true;
        zm.state.downAfter = false;
        yield* definitions!.putFile({
          existing: null,
          fields: named("saved twice"),
          meta: read.meta,
        });
        yield* active!.projection.look;
        assert.deepEqual(yield* count("saved twice"), { records: 1, tasks: 1 });

        // Built by the next look instead, it still has the team the person's file named.
        zm.state.commitThenTimeout = "create";
        zm.state.downAfter = true;
        yield* Effect.exit(
          definitions!.putFile({
            existing: null,
            fields: named("late with a team"),
            meta: { ...read.meta, team: "harbor" },
          }),
        );
        zm.state.up = true;
        zm.state.downAfter = false;
        yield* active!.projection.look;
        const late = (yield* inner.list()).tasks.find((task) => task.title === "late with a team");
        assert.equal((yield* AutomationStore.readMeta(late!.id)).meta.team, "harbor");

        // An unconfirmed create in one project is not reused by that name in another.
        zm.state.commitThenTimeout = "create";
        zm.state.downAfter = true;
        yield* Effect.exit(
          definitions!.putFile({ existing: null, fields: named("daily report"), meta: read.meta }),
        );
        zm.state.up = true;
        zm.state.downAfter = false;
        yield* definitions!.putFile({
          existing: null,
          fields: { ...named("daily report"), projectId: ProjectId.make("project:other") },
          meta: read.meta,
        });
        yield* active!.projection.look;
        assert.deepEqual(yield* count("daily report"), { records: 2, tasks: 2 });

        // A signed webhook zm saved unconfirmed can't be built without its secret; saving it
        // again builds that record, leaving no orphan.
        const signed = {
          ...named("signed late"),
          schedule: {
            type: "webhook" as const,
            signature: {
              header: "X-Sig",
              encoding: "hex" as const,
              prefix: "sha256=",
              secret: "s",
            },
          },
        };
        zm.state.commitThenTimeout = "create";
        zm.state.downAfter = true;
        yield* Effect.exit(
          definitions!.putFile({ existing: null, fields: signed, meta: read.meta }),
        );
        zm.state.up = true;
        zm.state.downAfter = false;
        yield* active!.projection.look;
        assert.deepEqual(yield* count("signed late"), { records: 1, tasks: 0 });
        yield* definitions!.putFile({ existing: null, fields: signed, meta: read.meta });
        assert.deepEqual(yield* count("signed late"), { records: 1, tasks: 1 });
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a machine id unreadable at one start keeps the install id and its claim", () =>
  Effect.gen(function* () {
    const zm = makeFakeZm();
    const disk = makeDisk();
    const holder = yield* HomeClaim.makeWith(ZM, claimIo(disk, zm));
    assert.equal((yield* holder.claim(PROJECT))._tag, "holds");
    const installFile = disk.files.get("install");

    const blind = yield* HomeClaim.makeWith(ZM, claimIo(disk, zm, { fingerprint: null }));
    assert.equal(disk.files.get("install"), installFile);
    // Unconfirmed this run, the copy alone does not fire; zm then confirms the same install.
    assert.equal(yield* blind.firingGate(PROJECT), HomeClaim.NOT_HOLDER);
    assert.equal((yield* blind.claim(PROJECT))._tag, "holds");
    assert.isNull(yield* blind.firingGate(PROJECT));

    zm.state.up = false;
    const restarted = yield* HomeClaim.makeWith(ZM, claimIo(disk, zm));
    assert.isNull(yield* restarted.firingGate(PROJECT));
  }),
);

it.effect(
  "an import that pushed a local edit but never linked it resumes linked, not in conflict",
  () =>
    Effect.gen(function* () {
      yield* seedTwo;
      const zm = makeFakeZm();
      const disk = makeDisk();
      const sent = yield* Ref.make<ReadonlyArray<string>>([]);
      yield* Effect.scoped(importedHome(zm, disk, sent));
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { inner } = pieces(
            yield* Layer.build(harness(claimLayer(Z3, claimIo(disk, zm)), zm, sent)),
          );
          yield* inner.upsert({
            ...form({ title: "edited during rollback" }),
            id: ScheduledTaskId.make("task-a"),
            requireExisting: true,
          });
        }),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { active, wrapped } = pieces(
            yield* Layer.build(harness(claimLayer(ZM, claimIo(disk, zm)), zm, sent)),
          );
          yield* active!.store.claim.claim(PROJECT);
          // The local-wins PATCH lands, and the import dies before its link is written.
          zm.state.commitThenTimeout = "patch";
          assert.isNull(yield* runImport(active!.store, PROJECT));
          assert.equal(zm.byTask("task-a")!.name, "edited during rollback");
          const report = yield* runImport(active!.store, PROJECT);
          assert.deepEqual(report?.conflicts, []);
          assert.isTrue(report?.linked.includes("task-a"));
          assert.isNull((yield* linkOf("task-a"))!.hold);
          yield* wrapped.upsert({
            ...form({ title: "edited after" }),
            id: ScheduledTaskId.make("task-a"),
          });
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a look between a thread's task delete and its held tombstone rebuilds nothing", () =>
  Effect.gen(function* () {
    yield* seedTwo;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE scheduled_tasks SET thread_id = 'thread:bound', thread_mode = 'continue' WHERE task_id = 'task-a'`;
    const zm = makeFakeZm();
    const sent = yield* Ref.make<ReadonlyArray<string>>([]);
    // Runs right after upstream deletes the thread's tasks: a look, whenever the lock is free.
    const between = { run: Effect.void as Effect.Effect<void> };
    const scheduler = Layer.effect(
      ScheduledTaskService.ScheduledTaskService,
      Effect.gen(function* () {
        const real = yield* ScheduledTaskService.ScheduledTaskService;
        return ScheduledTaskService.ScheduledTaskService.of({
          ...real,
          deleteForThread: (threadId) =>
            real.deleteForThread(threadId).pipe(Effect.andThen(Effect.suspend(() => between.run))),
        });
      }),
    ).pipe(Layer.provide(ScheduledTaskService.layer));
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { inner, wrapped, active } = pieces(
          yield* Layer.build(
            harness(claimLayer(ZM, claimIo(makeDisk(), zm)), zm, sent, {
              scheduler,
              // The thread still reads as live, so a look's rebuild of the task would land.
              threads: {
                getThreadShell: () =>
                  Effect.succeed({
                    deletedAt: null,
                    archivedAt: null,
                    projectId: ProjectId.make("project:test"),
                  } as never),
              },
            }),
          ),
        );
        yield* active!.projection.look;
        between.run = Effect.gen(function* () {
          const free = yield* active!.store.lock.withPermitsIfAvailable(1)(Effect.void);
          if (Option.isSome(free)) yield* active!.projection.look;
        });
        yield* wrapped.deleteForThread(ThreadId.make("thread:bound"));
        between.run = Effect.void;
        assert.isUndefined(yield* taskOf(inner, "task-a"));
        assert.isDefined(zm.byTask("task-a")!.deleted);
        yield* active!.projection.look;
        assert.isUndefined(yield* taskOf(inner, "task-a"));
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("one task's create refused by zm leaves it unlinked; the import finishes", () =>
  Effect.gen(function* () {
    yield* seedTwo;
    const zm = makeFakeZm();
    zm.state.refuseCreate.add("task-b");
    zm.state.serverErrorCreate.add("task-a");
    const sent = yield* Ref.make<ReadonlyArray<string>>([]);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { inner, wrapped, active } = pieces(
          yield* Layer.build(harness(claimLayer(ZM, claimIo(makeDisk(), zm)), zm, sent)),
        );
        // A 500 is zm failing, not refusing the record: the import runs again next look.
        yield* active!.projection.look;
        assert.isNull(yield* RecordLinks.importDone(PROJECT));
        yield* active!.projection.look;
        assert.isNotNull(yield* RecordLinks.importDone(PROJECT));
        assert.isNotNull(yield* linkOf("task-a"));
        assert.isNull(yield* linkOf("task-b"));
        assert.isTrue((yield* taskOf(inner, "task-b"))!.enabled);
        yield* wrapped.upsert({
          ...form({ title: "job a, edited" }),
          id: ScheduledTaskId.make("task-a"),
        });
        assert.equal(zm.byTask("task-a")!.name, "job a, edited");
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a save that turns a task off and edits it applies whole, or only the off switch", () =>
  Effect.gen(function* () {
    yield* seedTwo;
    const zm = makeFakeZm();
    const sent = yield* Ref.make<ReadonlyArray<string>>([]);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { inner, wrapped } = yield* importedHome(zm, makeDisk(), sent, {
          threads: {
            getThreadShell: () =>
              Effect.succeed({
                deletedAt: null,
                archivedAt: NOW,
                projectId: ProjectId.make("project:test"),
              } as never),
          },
        });
        // An edit zm would refuse (its name is over 200 bytes): nothing applies; it keeps firing.
        const invalid = yield* Effect.exit(
          wrapped.upsert({
            ...form({ title: "x".repeat(201), enabled: false }),
            id: ScheduledTaskId.make("task-b"),
          }),
        );
        assert.isTrue(Exit.isFailure(invalid));
        assert.isTrue((yield* taskOf(inner, "task-b"))!.enabled);
        assert.isTrue(zm.byTask("task-b")!.enabled);

        // zm down: the off switch lands here alone, and the answer says so.
        zm.state.up = false;
        const offline = yield* Effect.exit(
          wrapped.upsert({
            ...form({ title: "renamed offline", enabled: false }),
            id: ScheduledTaskId.make("task-a"),
          }),
        );
        assert.include(failure(offline), "Turned off here");
        const a = (yield* taskOf(inner, "task-a"))!;
        assert.include(a, { enabled: false, title: "job a" });
        assert.equal((yield* linkOf("task-a"))!.hold, "stop");

        // zm takes a move to an archived thread that this machine refuses: it stops here anyway.
        zm.state.up = true;
        const archived = yield* Effect.exit(
          wrapped.upsert({
            ...form({
              enabled: false,
              threadId: ThreadId.make("thread:archived"),
              threadMode: "continue",
            }),
            id: ScheduledTaskId.make("task-b"),
          }),
        );
        assert.include(failure(archived), "archived");
        assert.isFalse(zm.byTask("task-b")!.enabled);
        assert.isFalse((yield* taskOf(inner, "task-b"))!.enabled);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

/** zm's health posts since `from`, per record id. */
const postsSince = (zm: FakeZm, from: number) => zm.state.health.slice(from);

const failedRun = (taskId: string, startedAt: string) =>
  AutomationStore.insertRun({
    taskId,
    createdBy: "user",
    trigger: "scheduled",
    status: "failed",
    startedAt,
    endedAt: startedAt,
    result: "RUN-OUTPUT-TEXT",
    error: "RUN-ERROR-TEXT: token=abc",
  });

it.effect(
  "health: a post after each apply and per listed change, none per run, never a run's text",
  () =>
    Effect.gen(function* () {
      yield* seedTwo;
      const sql = yield* SqlClient.SqlClient;
      const zm = makeFakeZm();
      const sent = yield* Ref.make<ReadonlyArray<string>>([]);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { wrapped, active, claim } = yield* importedHome(zm, makeDisk(), sent);
          const health = active!.health;
          const install = (yield* claim.install).id;
          assert.equal(zm.state.holder, install);
          const idA = zm.byTask("task-a")!.id;
          const idB = zm.byTask("task-b")!.id;
          // The first check is a heartbeat: one post each; a second check with nothing changed, none.
          let from = zm.state.health.length;
          yield* health.tick;
          assert.deepEqual(
            postsSince(zm, from)
              .map((post) => post.id)
              .toSorted(),
            [idA, idB].toSorted(),
          );
          from = zm.state.health.length;
          yield* health.tick;
          assert.lengthOf(postsSince(zm, from), 0);

          // An approved edit applied by a look: one post, right after the apply.
          zm.approve(idA, { body: "Edited in zm" });
          yield* active!.projection.look;
          const applied = postsSince(zm, from);
          assert.lengthOf(applied, 1);
          assert.equal(applied[0]!.id, idA);
          assert.include(applied[0]!.body, {
            install,
            state: "healthy",
            applied_rev: zm.byTask("task-a")!.rev,
          });
          from = zm.state.health.length;
          yield* health.tick;
          assert.lengthOf(postsSince(zm, from), 0);

          // A failed run turns it degraded: one post. A second failed run changes no listed key: none.
          yield* failedRun("task-b", "2026-11-17T12:00:01.000Z");
          yield* sql`UPDATE scheduled_tasks SET last_run_at = '2026-11-17T12:00:01.000Z',
            last_run_status = 'failed', last_run_error = 'RUN-ERROR-TEXT: token=abc'
            WHERE task_id = 'task-b'`;
          yield* health.tick;
          const degraded = postsSince(zm, from);
          assert.lengthOf(degraded, 1);
          assert.include(degraded[0]!.body, {
            install,
            state: "degraded",
            failure_streak: 1,
            last_run_status: "failed",
            last_run_at: "2026-11-17T12:00:01.000Z",
          });
          from = zm.state.health.length;
          yield* failedRun("task-b", "2026-11-17T12:00:02.000Z");
          yield* health.tick;
          assert.lengthOf(postsSince(zm, from), 0);

          // The home's own write (an apply outside the projection) posts on the next check.
          yield* wrapped.setEnabled({ id: ScheduledTaskId.make("task-a"), enabled: false });
          yield* health.tick;
          const paused = postsSince(zm, from);
          assert.lengthOf(paused, 1);
          assert.include(paused[0]!.body, {
            state: "paused",
            applied_rev: zm.byTask("task-a")!.rev,
          });
          from = zm.state.health.length;

          // A record that can't be applied here: one post, unapplied, with why (not a run's text).
          const recordB = zm.byTask("task-b")!;
          zm.approve(idB, { fields: { ...recordB.fields, on: { schedule: "not a schedule" } } });
          yield* active!.projection.look;
          const refused = postsSince(zm, from);
          assert.lengthOf(refused, 1);
          assert.equal(refused[0]!.body.state, "unapplied");
          assert.isAbove(refused[0]!.body.apply_error?.length ?? 0, 0);
          assert.isAtMost(new TextEncoder().encode(refused[0]!.body.apply_error).length, 300);
          // A look that changes nothing posts nothing (the refusal is not retried at this rev).
          from = zm.state.health.length;
          yield* active!.projection.look;
          yield* health.tick;
          assert.lengthOf(postsSince(zm, from), 0);

          for (const post of zm.state.health) assert.equal(post.body.install, install);
          const all = JSON.stringify(zm.state.health);
          assert.notInclude(all, "RUN-ERROR-TEXT");
          assert.notInclude(all, "RUN-OUTPUT-TEXT");
          assert.notInclude(all, "Run job");
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("health: one heartbeat per 15 minutes, and a rebuilt webhook's new URL is told", () =>
  Effect.gen(function* () {
    yield* seedTwo;
    const zm = makeFakeZm();
    const sent = yield* Ref.make<ReadonlyArray<string>>([]);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { inner, wrapped, active } = yield* importedHome(zm, makeDisk(), sent);
        yield* teamed("task-hook");
        const hook = yield* wrapped.upsert({
          id: ScheduledTaskId.make("task-hook"),
          ...form({
            title: "open hook",
            schedule: { type: "webhook", signature: null },
          }),
        });
        yield* teamed("task-signed");
        const signed = yield* wrapped.upsert({
          id: ScheduledTaskId.make("task-signed"),
          ...form({
            title: "signed hook",
            schedule: {
              type: "webhook",
              signature: { header: "X-Sig", encoding: "hex", prefix: "", secret: "s3cr3t-value" },
            },
          }),
        });
        const recordHook = zm.byTask(hook.task.id)!.id;
        const recordSigned = zm.byTask(signed.task.id)!.id;
        const from = zm.state.health.length;
        yield* Effect.forkScoped(active!.health.loop);
        yield* TestClock.adjust("1 second");
        assert.lengthOf(postsSince(zm, from), 4);
        const bySecret = new Map(postsSince(zm, from).map((post) => [post.id, post.body.secret]));
        assert.equal(bySecret.get(recordHook), "none");
        assert.equal(bySecret.get(recordSigned), "set");
        assert.notInclude(JSON.stringify(zm.state.health), "s3cr3t-value");
        yield* TestClock.adjust("14 minutes");
        assert.lengthOf(postsSince(zm, from), 4);
        yield* TestClock.adjust("1 minute");
        assert.lengthOf(postsSince(zm, from), 8);
        const beatA = postsSince(zm, from).findLast((post) => post.id === zm.byTask("task-a")!.id);
        assert.include(beatA!.body, { state: "healthy", next_run_at: "2026-11-17T13:00:00.000Z" });

        // The unsigned hook's row is lost and rebuilt with a new token: hook_changed, at once.
        const before = (yield* taskOf(inner, hook.task.id))!.webhook!.path;
        yield* inner.delete({ id: hook.task.id });
        const mark = zm.state.health.length;
        yield* active!.projection.look;
        assert.notEqual((yield* taskOf(inner, hook.task.id))!.webhook!.path, before);
        const told = postsSince(zm, mark).filter((post) => post.id === recordHook);
        assert.lengthOf(told, 1);
        assert.isTrue(told[0]!.body.hook_changed);
        yield* TestClock.adjust("15 minutes");
        assert.lengthOf(postsSince(zm, mark), 1 + 4);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("health: a tombstone's last post before its link goes; a 409 stops the install", () =>
  Effect.gen(function* () {
    yield* seedTwo;
    const zm = makeFakeZm();
    const sent = yield* Ref.make<ReadonlyArray<string>>([]);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { inner, hooks, active, claim } = yield* importedHome(zm, makeDisk(), sent);
        const health = active!.health;
        const install = (yield* claim.install).id;
        yield* health.tick;
        const idA = zm.byTask("task-a")!.id;
        zm.approve(idA, { deleted: NOW });
        let from = zm.state.health.length;
        yield* active!.projection.look;
        assert.isNull(yield* linkOf("task-a"));
        const last = postsSince(zm, from);
        assert.lengthOf(last, 1);
        assert.equal(last[0]!.id, idA);
        assert.include(last[0]!.body, { install, applied_rev: zm.state.records.get(idA)!.rev });
        // Gone from the checks after.
        from = zm.state.health.length;
        yield* TestClock.adjust("15 minutes");
        yield* health.tick;
        assert.deepEqual(
          postsSince(zm, from).map((post) => post.id),
          [zm.byTask("task-b")!.id],
        );

        // Another install took the home: zm answers 409, the install claims again and stops.
        zm.state.holder = "install-other";
        const due = (yield* taskOf(inner, "task-b"))!;
        assert.isNull(yield* hooks.beforeRun(due, "manual"));
        from = zm.state.health.length;
        yield* TestClock.adjust("15 minutes");
        yield* health.tick;
        assert.equal(zm.state.healthRefused, 1);
        assert.isNotNull(yield* hooks.beforeRun(due, "manual"));
        assert.isFalse(yield* claim.mayWrite(PROJECT));
        assert.isNotNull((yield* health.state).claimLostAt);
        // Stopped: no more posts, not even a heartbeat.
        yield* TestClock.adjust("15 minutes");
        yield* health.tick;
        assert.equal(zm.state.healthRefused, 1);
        assert.lengthOf(postsSince(zm, from), 0);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "settings: a value changed in zm reaches the script as --settings-json and stays on its run row",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedTwo;
      const zm = makeFakeZm();
      const sent = yield* Ref.make<ReadonlyArray<string>>([]);
      const acquired: Array<ReadonlyArray<string>> = [];
      const targets: ZmRunTargetsShape = {
        ...noTargets,
        acquire: (input) =>
          Effect.sync(() => {
            acquired.push(input.args);
            return { handle: `run:box/r${acquired.length}`, state: "running" };
          }),
      };
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { inner, definitions, active, local } = yield* importedHome(zm, makeDisk(), sent, {
            targets,
          });
          const read = readAutomationFile(
            "---\nname: growth unit\non: {manual: true}\naction: run\nrun: {script: grow, args: [--fast]}\n" +
              "settings:\n  max_posts: {type: number, value: 3}\n  channel: {type: enum, value: x, options: [x, linkedin]}\n" +
              "target: run:box\nconcurrency: allow\nproject: project:test\nruntime-mode: full-access\nteam: proj-home\n---\n",
            { existing: null, localZone: "UTC", nowMs: Date.parse(NOW), cloudNames: [] },
          );
          assert.isTrue(read.ok, read.ok ? "" : read.error);
          if (!read.ok) return;
          const saved = yield* definitions!.putFile({
            existing: null,
            fields: read.input,
            meta: read.meta,
          });
          // zm holds them at the record's top level, never inside `fields`.
          const record = zm.byTask(saved.id)!;
          assert.deepEqual(record.settings, {
            max_posts: { type: "number", value: 3 },
            channel: { type: "enum", value: "x", options: ["x", "linkedin"] },
          });
          assert.notProperty(record.fields, "settings");

          const rows = sql<{ settings: string | null }>`
            SELECT settings FROM zm_automation_runs WHERE task_id = ${saved.id} ORDER BY started_at`;
          yield* local!.runNow(saved.id);
          assert.deepEqual(acquired.at(-1), [
            "--fast",
            '--settings-json={"channel":"x","max_posts":3}',
          ]);

          // An owner changes one value in zm; the home applies it, and the next run gets it.
          zm.approve(record.id, {
            settings: { ...record.settings, max_posts: { type: "number", value: 5 } },
          });
          yield* active!.projection.look;
          yield* TestClock.adjust("1 second");
          yield* local!.runNow(saved.id);
          assert.deepEqual(acquired.at(-1), [
            "--fast",
            '--settings-json={"channel":"x","max_posts":5}',
          ]);
          // Each row keeps what its run was handed.
          assert.deepEqual(
            (yield* rows).map((row) => row.settings),
            ['{"channel":"x","max_posts":3}', '{"channel":"x","max_posts":5}'],
          );

          // A save here sends only the changed setting, as a merge patch, and removes one.
          const task = (yield* taskOf(inner, saved.id))!;
          const { meta } = yield* AutomationStore.readMeta(saved.id);
          const edited = readAutomationFile(
            writeAutomationFile(task, meta).replace(
              "  channel: {type: enum, value: x, options: [x, linkedin]}\n",
              "",
            ),
            { existing: task, localZone: "UTC", nowMs: Date.parse(NOW), cloudNames: [] },
          );
          assert.isTrue(edited.ok, edited.ok ? "" : edited.error);
          if (!edited.ok) return;
          yield* definitions!.putFile({ existing: task, fields: edited.input, meta: edited.meta });
          assert.deepEqual(zm.byTask(saved.id)!.settings, {
            max_posts: { type: "number", value: 5 },
          });
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

/** A person's file save that sets (or clears) a job's `team`. */
const saveTeam = Effect.fn("test.saveTeam")(function* (
  parts: ReturnType<typeof pieces>,
  taskId: string,
  team: string | null,
) {
  const task = (yield* taskOf(parts.inner, taskId))!;
  const meta = (yield* AutomationStore.readMeta(taskId)).meta;
  const read = readAutomationFile(writeAutomationFile(task, { ...meta, team }), {
    existing: task,
    localZone: "UTC",
    nowMs: Date.parse(NOW),
    cloudNames: [],
  });
  if (!read.ok) return assert.fail(read.error);
  return yield* parts.definitions!.putFile({ existing: task, fields: read.input, meta: read.meta });
});

/** The projects a job has a live (not deleted) record in. */
const liveIn = (zm: FakeZm, taskId: string) =>
  [...zm.state.records.values()]
    .filter((record) => record.task_id === taskId && record.deleted == null)
    .map((record) => record.project);

const NEXT = "2026-11-17T13:00:00.000Z";

it.effect(
  "a job with no team is kept here: zm never hears of it; a team off the list says why",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* TestClock.setTime(Date.parse(NOW));
      yield* insertTask(sql, "task-a", "job a", NEXT);
      yield* insertTask(sql, "task-local", "local job", NEXT, null);
      yield* insertTask(sql, "task-off", "off-list job", NEXT, "proj-off");
      const zm = makeFakeZm();
      const sent = yield* Ref.make<ReadonlyArray<string>>([]);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(
            harness(claimLayer(ZM, claimIo(makeDisk(), zm)), zm, sent),
          );
          const parts = pieces(context);
          yield* parts.active!.projection.look;
          assert.deepEqual(liveIn(zm, "task-a"), [PROJECT]);
          assert.isUndefined(zm.byTask("task-local"));
          assert.isUndefined(zm.byTask("task-off"));
          const state = yield* recordState().pipe(Effect.provide(context));
          assert.deepEqual(state.kept, [
            { taskId: "task-off", reason: keptHere(ZM, { team: "proj-off" })! },
          ]);
          // A local job is no row that needs a person.
          assert.deepEqual(state.unlinked, []);

          // With zm down the local job is written, paused, described and fired as in z3 mode.
          zm.state.up = false;
          const writes = zm.state.writes;
          yield* parts.wrapped.upsert({
            ...form({ title: "local, edited" }),
            id: ScheduledTaskId.make("task-local"),
          });
          yield* parts.wrapped.setEnabled({
            id: ScheduledTaskId.make("task-local"),
            enabled: false,
          });
          yield* parts.definitions!.describe("task-local", "kept here");
          assert.include((yield* taskOf(parts.inner, "task-local"))!, {
            title: "local, edited",
            enabled: false,
          });
          assert.equal(
            (yield* AutomationStore.readMeta("task-local")).meta.description,
            "kept here",
          );
          const off = (yield* taskOf(parts.inner, "task-off"))!;
          assert.isNull(yield* parts.hooks.beforeRun(off, "scheduled"));
          // A new job from the form is kept here too.
          const made = yield* parts.wrapped.upsert(form({ title: "made offline" }));
          assert.isDefined(yield* taskOf(parts.inner, made.task.id));
          yield* parts.wrapped.delete({ id: ScheduledTaskId.make("task-local") });
          assert.isUndefined(yield* taskOf(parts.inner, "task-local"));
          assert.equal(zm.state.writes, writes);
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a team publishes, moves and unpublishes a job; the task and its next run stay put", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* TestClock.setTime(Date.parse(NOW));
    yield* insertTask(sql, "task-a", "job a", NEXT, null);
    const zm = makeFakeZm();
    const sent = yield* Ref.make<ReadonlyArray<string>>([]);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const parts = pieces(
          yield* Layer.build(harness(claimLayer(TWO, claimIo(makeDisk(), zm)), zm, sent)),
        );
        const look = parts.active!.projection.look;
        const standing = Effect.gen(function* () {
          return {
            next: (yield* taskOf(parts.inner, "task-a"))?.nextRunAt ?? null,
            linkedIn: (yield* linkOf("task-a"))?.zmProject ?? null,
            live: liveIn(zm, "task-a"),
          };
        });
        yield* look;
        assert.deepEqual(yield* standing, { next: NEXT, linkedIn: null, live: [] });

        yield* saveTeam(parts, "task-a", PROJECT);
        yield* look;
        assert.deepEqual(yield* standing, { next: NEXT, linkedIn: PROJECT, live: [PROJECT] });

        // A move: the first project's record is tombstoned, the next one's made, in one look.
        yield* saveTeam(parts, "task-a", OTHER);
        yield* look;
        assert.deepEqual(yield* standing, { next: NEXT, linkedIn: OTHER, live: [OTHER] });

        yield* saveTeam(parts, "task-a", null);
        yield* look;
        assert.deepEqual(yield* standing, { next: NEXT, linkedIn: null, live: [] });
        assert.lengthOf(zm.state.records, 2);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("an unpublish killed between its tombstone and its link drop finishes on restart", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* TestClock.setTime(Date.parse(NOW));
    yield* insertTask(sql, "task-a", "job a", NEXT);
    const zm = makeFakeZm();
    const disk = makeDisk();
    const sent = yield* Ref.make<ReadonlyArray<string>>([]);
    yield* Effect.scoped(importedHome(zm, disk, sent));
    // The team was taken off, the unpublish held and zm took its tombstone; then Z3 died.
    yield* teamed("task-a", null);
    const link = (yield* linkOf("task-a"))!;
    yield* RecordLinks.writeLink({ ...link, pending: { unpublish: true } });
    yield* zm.records.remove(link.recordId, "install-1").pipe(Effect.orDie);

    yield* Effect.scoped(
      Effect.gen(function* () {
        const parts = pieces(
          yield* Layer.build(harness(claimLayer(ZM, claimIo(disk, zm)), zm, sent)),
        );
        yield* parts.active!.projection.look;
        assert.isNull(yield* linkOf("task-a"));
        assert.equal((yield* taskOf(parts.inner, "task-a"))?.nextRunAt, NEXT);
        assert.deepEqual(liveIn(zm, "task-a"), []);

        // Killed after the hold, before zm heard: the restart tombstones it.
        yield* insertTask(sql, "task-b", "job b", NEXT);
        yield* parts.active!.projection.look;
        yield* teamed("task-b", null);
        yield* RecordLinks.writeLink({
          ...(yield* linkOf("task-b"))!,
          pending: { unpublish: true },
        });
        // Held while zm was down, then the team named the project again: nothing is taken back.
        yield* insertTask(sql, "task-c", "job c", NEXT);
        yield* parts.active!.projection.look;
        yield* RecordLinks.writeLink({
          ...(yield* linkOf("task-c"))!,
          // A thread's move held beside it still goes.
          pending: { unpublish: true, project: "project:moved" },
        });
      }),
    );
    yield* Effect.scoped(
      Effect.gen(function* () {
        const parts = pieces(
          yield* Layer.build(harness(claimLayer(ZM, claimIo(disk, zm)), zm, sent)),
        );
        yield* parts.active!.projection.look;
        assert.isNull(yield* linkOf("task-b"));
        assert.isDefined(yield* taskOf(parts.inner, "task-b"));
        assert.deepEqual(liveIn(zm, "task-b"), []);
        assert.deepInclude(yield* linkOf("task-c"), { pending: null, zmProject: PROJECT });
        assert.deepEqual(liveIn(zm, "task-c"), [PROJECT]);
        assert.equal(zm.byTask("task-c")!.fields.project, "project:moved");
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "jobs linked before `team` existed, or built from a record made elsewhere, stay published",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* TestClock.setTime(Date.parse(NOW));
      yield* insertTask(sql, "task-a", "job a", NEXT);
      const zm = makeFakeZm();
      const disk = makeDisk();
      const sent = yield* Ref.make<ReadonlyArray<string>>([]);
      yield* Effect.scoped(importedHome(zm, disk, sent));
      // The database as an install from before `team` left it: linked, and no job names a team.
      yield* teamed("task-a", null);
      yield* sql`DELETE FROM zm_automation_marks`;
      const made = {
        ...zm.byTask("task-a")!,
        id: "rec-elsewhere",
        task_id: "task-made",
        name: "made in zm",
      };
      zm.state.records.set(made.id, made);

      yield* Effect.scoped(
        Effect.gen(function* () {
          const parts = pieces(
            yield* Layer.build(harness(claimLayer(ZM, claimIo(disk, zm)), zm, sent)),
          );
          yield* parts.active!.projection.look;
          yield* parts.active!.projection.look;
          assert.equal((yield* AutomationStore.readMeta("task-a")).meta.team, PROJECT);
          assert.equal((yield* AutomationStore.readMeta("task-made")).meta.team, PROJECT);
          assert.deepEqual(liveIn(zm, "task-a"), [PROJECT]);
          assert.deepEqual(liveIn(zm, "task-made"), [PROJECT]);
          assert.isDefined(yield* taskOf(parts.inner, "task-made"));
          // A person's choice after the upgrade still takes it back.
          yield* saveTeam(parts, "task-a", null);
          yield* parts.active!.projection.look;
          assert.deepEqual(liveIn(zm, "task-a"), []);
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a projects file that can't be read is no empty list", () =>
  Effect.gen(function* () {
    const failing = (tag: "NotFound" | "PermissionDenied") =>
      readProjectsFile("/state/zm-automation-projects.json").pipe(
        Effect.provide(
          FileSystem.layerNoop({
            readFileString: (path) =>
              Effect.fail(
                PlatformError.systemError({
                  _tag: tag,
                  module: "FileSystem",
                  method: "readFileString",
                  pathOrDescriptor: path,
                }),
              ),
          }),
        ),
      );
    assert.isUndefined(yield* failing("NotFound"));
    assert.equal(yield* failing("PermissionDenied"), "unreadable");
  }),
);

it.effect("zm mode with an empty list: no claim, no record, every job fires", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* TestClock.setTime(Date.parse(NOW));
    yield* insertTask(sql, "task-a", "job a", NEXT, null);
    yield* insertTask(sql, "task-b", "job b", NEXT);
    const zm = makeFakeZm();
    const sent = yield* Ref.make<ReadonlyArray<string>>([]);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const parts = pieces(
          yield* Layer.build(
            harness(claimLayer({ ...ZM, projects: [] }, claimIo(makeDisk(), zm)), zm, sent),
          ),
        );
        yield* parts.active!.projection.look;
        assert.equal(zm.state.claims, 0);
        assert.equal(zm.state.records.size, 0);
        for (const id of ["task-a", "task-b"]) {
          assert.isNull(
            yield* parts.hooks.beforeRun((yield* taskOf(parts.inner, id))!, "scheduled"),
          );
        }
        assert.isFalse(yield* parts.claim.mayWriteDoor);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "rollback and back keeps each job in its project; a delisted project's jobs come home",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* TestClock.setTime(Date.parse(NOW));
      yield* insertTask(sql, "task-a", "job a", NEXT);
      yield* insertTask(sql, "task-b", "job b", NEXT, OTHER);
      const zm = makeFakeZm();
      const disk = makeDisk();
      const sent = yield* Ref.make<ReadonlyArray<string>>([]);
      const build = (settings: StoreSettings) =>
        Layer.build(harness(claimLayer(settings, claimIo(disk, zm)), zm, sent));
      const placed = Effect.gen(function* () {
        return {
          a: [(yield* linkOf("task-a"))?.zmProject ?? null, ...liveIn(zm, "task-a")],
          b: [(yield* linkOf("task-b"))?.zmProject ?? null, ...liveIn(zm, "task-b")],
        };
      });
      yield* Effect.scoped(
        build(TWO).pipe(Effect.tap((context) => pieces(context).active!.projection.look)),
      );
      assert.deepEqual(yield* placed, { a: [PROJECT, PROJECT], b: [OTHER, OTHER] });

      yield* Effect.scoped(build({ ...Z3, projects: [PROJECT, OTHER] }));
      assert.isTrue((yield* linkOf("task-b"))!.stale);
      const creates = zm.state.creates;
      yield* Effect.scoped(
        build(TWO).pipe(Effect.tap((context) => pieces(context).active!.projection.look)),
      );
      assert.deepEqual(yield* placed, { a: [PROJECT, PROJECT], b: [OTHER, OTHER] });
      assert.isFalse((yield* linkOf("task-b"))!.stale);
      assert.equal(zm.state.creates, creates);

      // OTHER leaves the list: its job is unpublished and stays here, with the reason.
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* build(ZM);
          const parts = pieces(context);
          yield* parts.active!.projection.look;
          assert.deepEqual(yield* placed, { a: [PROJECT, PROJECT], b: [null] });
          assert.equal((yield* taskOf(parts.inner, "task-b"))?.nextRunAt, NEXT);
          assert.deepInclude((yield* recordState().pipe(Effect.provide(context))).kept, {
            taskId: "task-b",
            reason: keptHere(ZM, { team: OTHER })!,
          });
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "the list applies live: an added project publishes, a removed one comes home, a refused one stops only its jobs",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* TestClock.setTime(Date.parse(NOW));
      yield* insertTask(sql, "task-a", "job a", NEXT);
      yield* insertTask(sql, "task-b", "job b", NEXT, OTHER);
      const zm = makeFakeZm();
      const sent = yield* Ref.make<ReadonlyArray<string>>([]);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const parts = pieces(
            yield* Layer.build(harness(claimLayer(ZM, claimIo(makeDisk(), zm)), zm, sent)),
          );
          const { projection } = parts.active!;
          const gate = (id: string) =>
            taskOf(parts.inner, id).pipe(
              Effect.flatMap((task) => parts.hooks.beforeRun(task!, "scheduled")),
            );
          yield* projection.look;
          assert.deepEqual(liveIn(zm, "task-b"), []);

          assert.isTrue(yield* parts.claim.setProjects([PROJECT, OTHER]));
          // Claimed by the setter itself: it fires before any look.
          assert.isNull(yield* gate("task-b"));
          yield* projection.look;
          assert.deepEqual(liveIn(zm, "task-b"), [OTHER]);
          assert.isNull(yield* gate("task-b"));

          yield* parts.claim.setProjects([PROJECT]);
          yield* projection.look;
          assert.deepEqual(liveIn(zm, "task-b"), []);
          assert.isNull(yield* linkOf("task-b"));
          assert.isNull(yield* gate("task-b"));
          assert.deepEqual(liveIn(zm, "task-a"), [PROJECT]);

          zm.state.holders.set(OTHER, "install-elsewhere");
          yield* parts.claim.setProjects([PROJECT, OTHER]);
          assert.include(yield* gate("task-b"), "zm refused");
          yield* projection.look;
          assert.deepEqual(liveIn(zm, "task-b"), []);
          assert.include(yield* gate("task-b"), "zm refused");
          assert.isNull(yield* gate("task-a"));
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
