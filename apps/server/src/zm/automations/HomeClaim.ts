/**
 * One scheduler per automations home, per zm project: one install id kept with its path, machine
 * name and machine id (any change makes a new id), and per project the last claim zm confirmed,
 * on disk. `zm` mode fires a project's jobs only while that project's copy names this install;
 * `z3` mode's refusal clears the copy and never stops firing.
 */
import {
  makeZmAutomationRecords,
  type ZmAutomationConflict,
  type ZmAutomationHome,
  type ZmAutomationNotFound,
} from "@t3tools/zm-client/automationRecords";
import { zmSocketRequest } from "@t3tools/zm-client/approver";
import { ZmError } from "@t3tools/zm-client/schema";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ServerConfig from "../../config.ts";
import {
  type FixedStoreSettings,
  type StoreSettings,
  ZmAutomationStoreSettings,
} from "./StoreMode.ts";
import * as StoreMode from "./StoreMode.ts";

export const ZM_CALL_TIMEOUT = Duration.seconds(5);

export const CANNOT_TELL = "Skipped: cannot tell whether this install holds the automations home.";
export const NOT_HOLDER = "Skipped: this install does not hold the automations home.";
const NOT_CLAIMING =
  "Skipped: this server claims no automations home (no Z3_AUTOMATION_PROJECTS, or a development server).";
const WRITES = Effect.succeed(true);
const OFF = Effect.succeed({ _tag: "off" } as const);
// The answers of an install that claims nothing: constants, so no span on every firing.
const alwaysFires = (_project: string | null) => Effect.succeed(null);
const alwaysWrites = (_project: string) => WRITES;
const claimsNothing = (_project: string) => OFF;
const appliesOnRestart = (_projects: ReadonlyArray<string>) => Effect.succeed(false);
const refusedReason = (why: string) =>
  `Skipped: zm refused this install's claim on the automations home (${why}).`;

const InstallFile = Schema.Struct({
  install: Schema.String,
  path: Schema.String,
  machine: Schema.NullOr(Schema.String),
  fingerprint: Schema.NullOr(Schema.String),
});
export type InstallFile = typeof InstallFile.Type;

const ClaimFile = Schema.Struct({
  install: Schema.String,
  project: Schema.String,
  home: Schema.String,
  store: Schema.Literals(["zm", "z3"]),
  confirmedAt: Schema.String,
});
export type ClaimFile = typeof ClaimFile.Type;

const decodeInstallFile = Schema.decodeUnknownOption(Schema.fromJsonString(InstallFile));
const encodeInstallFile = Schema.encodeSync(Schema.fromJsonString(InstallFile));
const decodeClaimFile = Schema.decodeUnknownOption(Schema.fromJsonString(ClaimFile));
const encodeClaimFile = Schema.encodeSync(Schema.fromJsonString(ClaimFile));

export class ClaimFileError extends Schema.TaggedError<ClaimFileError>()("ClaimFileError", {
  message: Schema.String,
}) {}

/** Disk and zm, apart so tests can lose either. */
export interface HomeClaimIo {
  /** The userdata path the install id is kept with. */
  readonly path: string;
  /** The install file's text, or null when there is none. */
  readonly readInstall: Effect.Effect<string | null, ClaimFileError>;
  readonly writeInstall: (text: string) => Effect.Effect<void, ClaimFileError>;
  /** One project's claim copy. */
  readonly readClaim: (project: string) => Effect.Effect<string | null, ClaimFileError>;
  readonly writeClaim: (project: string, text: string) => Effect.Effect<void, ClaimFileError>;
  readonly clearClaim: (project: string) => Effect.Effect<void, ClaimFileError>;
  /** The OS machine id, or null where none can be read. */
  readonly fingerprint: Effect.Effect<string | null>;
  readonly newId: Effect.Effect<string>;
  /** zm's name for this machine (`GET /v0/health`, local callers). */
  readonly machine: Effect.Effect<string, ZmError>;
  readonly claimHome: (input: {
    readonly project: string;
    readonly home: string;
    readonly install: string;
    readonly store: "zm" | "z3";
    readonly path: string;
  }) => Effect.Effect<ZmAutomationHome, ZmAutomationConflict | ZmAutomationNotFound | ZmError>;
}

export type ClaimOutcome =
  | { readonly _tag: "off" }
  | { readonly _tag: "holds"; readonly home: string }
  | { readonly _tag: "refused"; readonly why: string }
  | { readonly _tag: "unreachable"; readonly why: string };

export interface ProjectClaimStatus {
  readonly project: string;
  readonly holds: boolean;
  /** Why this project's firing and writes are held, or null. */
  readonly reason: string | null;
  readonly refused: string | null;
}

export interface ClaimStatus {
  readonly mode: StoreMode.AutomationStoreMode;
  readonly install: string;
  readonly home: string | null;
  /** Whether it holds every listed project. */
  readonly holds: boolean;
  /** The first listed project's reason for holding back, or null. */
  readonly reason: string | null;
  readonly refused: string | null;
  readonly projects: ReadonlyArray<ProjectClaimStatus>;
}

export interface HomeClaimShape {
  readonly settings: FixedStoreSettings;
  /** The zm projects this install publishes into now, in order. */
  readonly projects: Effect.Effect<ReadonlyArray<string>>;
  /**
   * Makes `projects` the list from now on and claims each added project before it returns; the
   * projection's next look publishes into it and takes a removed one's jobs back. False when
   * this server claims nothing, so only a restart applies it.
   */
  readonly setProjects: (projects: ReadonlyArray<string>) => Effect.Effect<boolean>;
  /**
   * Null to fire a job published into `project` (a null project: a job kept on this machine);
   * else why this firing is skipped. Never fails: anything unreadable skips.
   */
  readonly firingGate: (project: string | null) => Effect.Effect<string | null>;
  /** Whether this install may write a project's records (always in `z3` mode). */
  readonly mayWrite: (project: string) => Effect.Effect<boolean>;
  /** Whether this install may point zm's door at itself: in `zm` mode it holds every project. */
  readonly mayWriteDoor: Effect.Effect<boolean>;
  readonly install: Effect.Effect<{ readonly id: string; readonly home: string | null }>;
  /** Claims (or claims again) one project's home now. */
  readonly claim: (project: string) => Effect.Effect<ClaimOutcome>;
  readonly status: Effect.Effect<ClaimStatus>;
}

export class ZmHomeClaim extends Context.Service<ZmHomeClaim, HomeClaimShape>()(
  "t3/zm/automations/HomeClaim/ZmHomeClaim",
) {}

interface State {
  readonly install: InstallFile;
  /** The projects whose claim zm confirmed since this server started, for this install id. */
  readonly confirmed: ReadonlySet<string>;
  readonly refused: ReadonlyMap<string, string>;
  readonly fingerprintNow: string | null;
}

const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

export const makeWith = Effect.fn("zm.automations.homeClaim.make")(function* (
  settings: StoreSettings,
  io: HomeClaimIo,
) {
  const { projects: startList, ...fixed } = settings;
  // `z3` mode claiming nothing (every install with no project listed) reads and writes nothing.
  if (settings.mode === "z3" && !settings.claims) {
    return ZmHomeClaim.of({
      settings: fixed,
      projects: Effect.succeed(startList),
      setProjects: appliesOnRestart,
      firingGate: alwaysFires,
      mayWrite: alwaysWrites,
      mayWriteDoor: WRITES,
      install: Effect.succeed({ id: "", home: null }),
      claim: claimsNothing,
      status: Effect.succeed({
        mode: "z3",
        install: "",
        home: null,
        holds: false,
        reason: null,
        refused: null,
        projects: [],
      }),
    });
  }
  const fingerprintNow = yield* io.fingerprint;
  const storedText = yield* io.readInstall.pipe(
    Effect.catch((error) =>
      Effect.logWarning("zm automations: install file unreadable; a new install id", {
        reason: error.message,
      }).pipe(Effect.as(null)),
    ),
  );
  const stored = storedText === null ? Option.none() : decodeInstallFile(storedText);
  const mint = (machine: string | null) =>
    io.newId.pipe(
      Effect.map((install): InstallFile => ({
        install,
        path: io.path,
        machine,
        fingerprint: fingerprintNow,
      })),
    );
  // A machine id that can't be read now proves no move: the stored id stays, and the gate then
  // fires only on a claim zm confirms this run.
  const keep =
    Option.isSome(stored) &&
    stored.value.path === io.path &&
    (fingerprintNow === null || stored.value.fingerprint === fingerprintNow);
  const install = keep && Option.isSome(stored) ? stored.value : yield* mint(null);
  if (!keep) yield* Effect.ignore(io.writeInstall(encodeInstallFile(install)));
  const state = yield* Ref.make<State>({
    install,
    confirmed: new Set<string>(),
    refused: new Map<string, string>(),
    fingerprintNow,
  });
  const listed = yield* Ref.make(startList);
  const zmMode = settings.mode === "zm";
  // One claim at a time, so two projects' claims never mint two install ids.
  const claiming = yield* Semaphore.make(1);
  const withRefusal = (
    refused: ReadonlyMap<string, string>,
    project: string,
    why: string | null,
  ) => {
    const next = new Map(refused);
    if (why === null) next.delete(project);
    else next.set(project, why);
    return next;
  };

  const claimNow = Effect.fn("zm.automations.homeClaim.claim")(
    function* (project: string) {
      yield* Effect.annotateCurrentSpan("project", project);
      if (!settings.claims) return { _tag: "off" } as const;
      // Callers claim the listed projects and those links are still in (to take their jobs back).
      const machine = yield* io.machine.pipe(Effect.timeout(ZM_CALL_TIMEOUT), Effect.result);
      if (machine._tag === "Failure") {
        return { _tag: "unreachable", why: String(machine.failure.message) } as const;
      }
      let current = (yield* Ref.get(state)).install;
      if (current.machine !== machine.success) {
        // zm names this machine differently from when the id was made: a copy, so a new install.
        current =
          current.machine === null
            ? { ...current, machine: machine.success }
            : yield* mint(machine.success);
        // Every project's copy names the old id now: none counts until zm confirms it again.
        yield* Ref.update(state, (s) => ({ ...s, install: current, confirmed: new Set<string>() }));
        yield* Effect.ignore(io.writeInstall(encodeInstallFile(current)));
      }
      const answer = yield* io
        .claimHome({
          project,
          home: machine.success,
          install: current.install,
          store: settings.mode,
          path: io.path,
        })
        .pipe(Effect.timeout(ZM_CALL_TIMEOUT), Effect.result);
      if (answer._tag === "Success" && answer.success.install === current.install) {
        yield* io.writeClaim(
          project,
          encodeClaimFile({
            install: current.install,
            project,
            home: machine.success,
            store: settings.mode,
            confirmedAt: yield* nowIso,
          }),
        );
        yield* Ref.update(state, (s) => ({
          ...s,
          confirmed: new Set([...s.confirmed, project]),
          refused: withRefusal(s.refused, project, null),
        }));
        return { _tag: "holds", home: machine.success } as const;
      }
      const refusal =
        answer._tag === "Success"
          ? `install ${answer.success.install} holds it`
          : answer.failure._tag === "ZmAutomationConflict"
            ? answer.failure.message
            : null;
      if (refusal === null) {
        const why = answer._tag === "Failure" ? String(answer.failure.message) : "no answer";
        return { _tag: "unreachable", why } as const;
      }
      // A refusal clears the copy, so no later start fires from it (in either mode).
      yield* Ref.update(state, (s) => {
        const confirmed = new Set(s.confirmed);
        confirmed.delete(project);
        return { ...s, confirmed, refused: withRefusal(s.refused, project, refusal) };
      });
      yield* io.clearClaim(project);
      yield* Effect.logWarning(
        settings.mode === "z3"
          ? "zm automations: zm refused this install's claim on its home; z3 mode keeps firing"
          : "zm automations: zm refused this install's claim on its home; that project's jobs stop",
        { project, why: refusal },
      );
      return { _tag: "refused", why: refusal } as const;
    },
    (effect, project): Effect.Effect<ClaimOutcome> =>
      effect.pipe(
        Effect.catch((error) =>
          Effect.logWarning("zm automations: could not keep the home claim", {
            project,
            reason: error.message,
          }).pipe(Effect.as({ _tag: "unreachable", why: error.message } as const)),
        ),
      ),
  );

  // Read on every firing and every write, so no span of its own.
  const zmGate = Effect.fnUntraced(
    function* (project: string) {
      if (!settings.claims) return NOT_CLAIMING;
      const current = yield* Ref.get(state);
      const refused = current.refused.get(project);
      if (refused !== undefined) return refusedReason(refused);
      const text = yield* io.readClaim(project);
      if (text === null) return NOT_HOLDER;
      const onDisk = decodeClaimFile(text);
      if (Option.isNone(onDisk)) return CANNOT_TELL;
      if (onDisk.value.install !== current.install.install) return NOT_HOLDER;
      if (onDisk.value.project !== project) return NOT_HOLDER;
      // Without a machine id the copy alone cannot show this is the same machine.
      if (!current.confirmed.has(project) && current.fingerprintNow === null) return NOT_HOLDER;
      return null;
    },
    (effect): Effect.Effect<string | null> =>
      effect.pipe(Effect.catchCause(() => Effect.succeed(CANNOT_TELL))),
  );

  const firingGate = (project: string | null) =>
    zmMode && project !== null ? zmGate(project) : Effect.succeed(null);
  const mayWrite = (project: string) =>
    zmMode ? zmGate(project).pipe(Effect.map((reason) => reason === null)) : Effect.succeed(true);
  const mayWriteDoor = zmMode
    ? Ref.get(listed).pipe(
        Effect.flatMap((projects) => Effect.forEach(projects, zmGate)),
        // With nothing listed nothing is published, so nothing needs zm's door.
        Effect.map((reasons) => reasons.length > 0 && reasons.every((reason) => reason === null)),
      )
    : Effect.succeed(true);

  const status = Effect.gen(function* () {
    const current = yield* Ref.get(state);
    const projects = yield* Effect.forEach(yield* Ref.get(listed), (project) =>
      zmGate(project).pipe(
        Effect.map((reason): ProjectClaimStatus => ({
          project,
          holds: reason === null,
          reason: zmMode ? reason : null,
          refused: current.refused.get(project) ?? null,
        })),
      ),
    );
    return {
      mode: settings.mode,
      install: current.install.install,
      home: current.install.machine,
      holds: projects.length > 0 && projects.every((entry) => entry.holds),
      reason: zmMode ? (projects.find((entry) => entry.reason !== null)?.reason ?? null) : null,
      refused: projects.find((entry) => entry.refused !== null)?.refused ?? null,
      projects,
    } satisfies ClaimStatus;
  });

  return ZmHomeClaim.of({
    settings: fixed,
    projects: Ref.get(listed),
    setProjects: Effect.fn("zm.automations.homeClaim.setProjects")(function* (projects) {
      const next = [...new Set(projects)];
      const before = new Set(yield* Ref.getAndSet(listed, next));
      // Claimed now, as at start, so an added project's jobs fire before the next look.
      for (const project of next.filter((name) => !before.has(name))) {
        const outcome = yield* claiming.withPermits(1)(claimNow(project));
        yield* Effect.logInfo("zm automations: home claim on adding a project", {
          mode: settings.mode,
          project,
          outcome: outcome._tag,
        });
      }
      return true;
    }),
    firingGate,
    mayWrite,
    mayWriteDoor,
    install: Ref.get(state).pipe(
      Effect.map((s) => ({ id: s.install.install, home: s.install.machine })),
    ),
    claim: Effect.fn("zm.automations.homeClaim.claimProject")(function* (project: string) {
      return yield* claiming.withPermits(1)(claimNow(project));
    }),
    status,
  });
});

const fileError = (cause: { readonly message: string }) =>
  new ClaimFileError({ message: cause.message });

/** The OS machine id: Linux's machine-id, macOS's platform UUID; neither needs a permission. */
const readFingerprint = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  if ((yield* HostProcess.Platform) === "darwin") {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const text = yield* spawner
      .streamString(ChildProcess.make("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"]))
      .pipe(Stream.mkString);
    return /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(text)?.[1] ?? null;
  }
  for (const file of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
    const text = yield* fileSystem.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
    if (text.trim() !== "") return text.trim();
  }
  return null;
}).pipe(Effect.orElseSucceed(() => null));

const decodeHealth = Schema.decodeUnknownEffect(Schema.Struct({ machine: Schema.String }));

/** zm's name for this machine, from its health route (local callers see `machine`). */
export const zmMachine = Effect.gen(function* () {
  const answer = yield* zmSocketRequest("GET", "/v0/health");
  if (answer.status < 200 || answer.status >= 300) {
    return yield* new ZmError({ reason: "command_failed", message: "zm's health route refused." });
  }
  return yield* decodeHealth(answer.body).pipe(
    Effect.mapError(
      // oxlint-disable-next-line t3code/require-error-cause -- ZmError goes to clients, and the cause would quote zm's raw output.
      () => new ZmError({ reason: "unexpected_output", message: "zm's health names no machine." }),
    ),
  );
}).pipe(Effect.map((health) => health.machine));

type ClaimFiles = Pick<HomeClaimIo, "readClaim" | "writeClaim" | "clearClaim">;

/**
 * The one claim file from before claims were per project stands for its project's until that
 * project's own file is written or cleared, so an upgraded holder fires through a zm outage.
 */
export const withLegacyClaim = (
  files: ClaimFiles,
  legacy: {
    readonly read: Effect.Effect<string | null, ClaimFileError>;
    readonly remove: Effect.Effect<void, ClaimFileError>;
  },
): ClaimFiles => {
  const legacyFor = (project: string) =>
    legacy.read.pipe(
      Effect.map((text) =>
        text !== null && Option.exists(decodeClaimFile(text), (old) => old.project === project)
          ? text
          : null,
      ),
    );
  const dropLegacy = (project: string) =>
    legacyFor(project).pipe(
      Effect.flatMap((text) => (text === null ? Effect.void : legacy.remove)),
    );
  return {
    readClaim: (project) =>
      files.readClaim(project).pipe(
        Effect.filterOrElse(
          (text): text is string => text !== null,
          () => legacyFor(project),
        ),
      ),
    writeClaim: (project, text) =>
      // Its own file is written by then; a cleanup that fails is tried again next time.
      files.writeClaim(project, text).pipe(Effect.andThen(Effect.ignore(dropLegacy(project)))),
    clearClaim: (project) => files.clearClaim(project).pipe(Effect.andThen(dropLegacy(project))),
  };
};

export const layer = Layer.effect(
  ZmHomeClaim,
  Effect.gen(function* () {
    const settings = yield* ZmAutomationStoreSettings;
    const config = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const random = yield* SecureRandom.SecureRandom;
    const installFile = path.join(config.stateDir, "zm-automation-install.json");
    // A slug is a safe file name (ZM_PROJECT_SLUG: no slash, no leading dot).
    const claimFile = (project: string) =>
      path.join(config.stateDir, `zm-automation-claim.${project}.json`);
    const read = (file: string) =>
      fileSystem.exists(file).pipe(
        Effect.flatMap((exists) =>
          exists ? fileSystem.readFileString(file) : Effect.succeed(null),
        ),
        Effect.mapError(fileError),
      );
    // Temp file then rename, so a crash never leaves half a claim.
    const write = (file: string) => (text: string) =>
      fileSystem
        .makeDirectory(path.dirname(file), { recursive: true })
        .pipe(
          Effect.andThen(fileSystem.writeFileString(`${file}.tmp`, text)),
          Effect.andThen(fileSystem.rename(`${file}.tmp`, file)),
          Effect.mapError(fileError),
        );
    const legacyClaimFile = path.join(config.stateDir, "zm-automation-claim.json");
    const claimFiles = withLegacyClaim(
      {
        readClaim: (project) => read(claimFile(project)),
        writeClaim: (project, text) => write(claimFile(project))(text),
        clearClaim: (project) =>
          fileSystem.remove(claimFile(project), { force: true }).pipe(Effect.mapError(fileError)),
      },
      {
        read: read(legacyClaimFile),
        remove: fileSystem
          .remove(legacyClaimFile, { force: true })
          .pipe(Effect.mapError(fileError)),
      },
    );
    const records = makeZmAutomationRecords();
    const claim = yield* makeWith(settings, {
      path: config.stateDir,
      readInstall: read(installFile),
      writeInstall: write(installFile),
      ...claimFiles,
      fingerprint: readFingerprint.pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      ),
      newId: random.uuidV4().pipe(Effect.orDie),
      machine: zmMachine,
      claimHome: records.claimHome,
    });
    for (const project of settings.claims ? settings.projects : []) {
      const first = yield* claim.claim(project);
      yield* Effect.logInfo("zm automations: home claim at start", {
        mode: settings.mode,
        project,
        outcome: first._tag,
      });
    }
    return claim;
  }),
).pipe(Layer.provide(StoreMode.layer));
