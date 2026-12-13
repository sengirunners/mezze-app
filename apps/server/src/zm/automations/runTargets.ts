/**
 * `action: run` starts a pushed script on a zm run target (SPEC 20) through the `zm target` CLI:
 * `acquire` starts it and answers a handle, `status` reads it, `release` ends it early. A service
 * so the hooks and the settle loop share one seam, and tests stand in a fake zm.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- A long request id needs a deterministic digest.
import * as NodeCrypto from "node:crypto";
import { ZmError } from "@t3tools/zm-client/schema";
import { runZm, runZmJson, zmBinary } from "@t3tools/zm-client/server";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { parseRunTarget, runRef, runSpecOf, settingsJsonOf } from "./automationFile.ts";
import type { AutomationMeta } from "./AutomationStore.ts";

const ACQUIRE_TIMEOUT = "6 minutes";

/** zm's RunTargetHandle; only the fields the automations brick reads. */
export const RunTargetHandle = Schema.Struct({
  handle: Schema.String,
  /** ready, running, ended, expired, released, reclaimed or lost. */
  state: Schema.String,
  /** The script's own exit code once ended; 124 when expired. */
  exit: Schema.optional(Schema.NullOr(Schema.Number)),
  log: Schema.optional(Schema.NullOr(Schema.String)),
  /** An ended run's publish file (the script's blocks map, JSON), when the script wrote one. */
  publish: Schema.optional(Schema.NullOr(Schema.Unknown)),
});
export type RunTargetHandle = typeof RunTargetHandle.Type;

const ReleaseAnswer = Schema.Struct({
  handle: Schema.String,
  released: Schema.Boolean,
  exit: Schema.optional(Schema.NullOr(Schema.Number)),
});
export type ReleaseAnswer = typeof ReleaseAnswer.Type;

const AcquireInputSchema = Schema.Struct({
  binding: Schema.String,
  /** The zm project to start the run in; null lets zm resolve it from the server's cwd. */
  project: Schema.NullOr(Schema.String),
  script: Schema.String,
  ref: Schema.String,
  requestId: Schema.String,
  ttlMinutes: Schema.NullOr(Schema.Number),
  args: Schema.Array(Schema.String),
  /** Seconds to wait for zm's answer instead of acquire's long default (settle's retry). */
  waitSeconds: Schema.optional(Schema.Number),
});
export type AcquireInput = typeof AcquireInputSchema.Type;

const decodeAcquire = Schema.decodeUnknownOption(Schema.fromJsonString(AcquireInputSchema));
const encodeAcquire = Schema.encodeSync(Schema.fromJsonString(AcquireInputSchema));

/** What a pending row keeps, so a retry asks for exactly what the first call did. */
export const storeAcquire = (input: AcquireInput): string => encodeAcquire(input);
export const storedAcquire = (json: string | null): AcquireInput | null => {
  if (json === null) return null;
  const decoded = decodeAcquire(json);
  return decoded._tag === "Some" ? decoded.value : null;
};

/** What `zm ask new --json` and `zm ask show --json` print: only the fields read here. */
export const AskAnswer = Schema.Struct({
  id: Schema.String,
  /** open, answered, recorded or withdrawn; zm leaves it out on some answers. */
  status: Schema.optional(Schema.String),
  /** Present once decided; `decision` is the chosen key (`a`, `b`) or `other`. */
  decision: Schema.optional(Schema.NullOr(Schema.Struct({ decision: Schema.String }))),
  created: Schema.optional(Schema.String),
  topic: Schema.optional(Schema.String),
  /** A card filed with `--repeat-key`: zm's count of how often its thing broke while it was open. */
  repeat: Schema.optional(Schema.Struct({ key: Schema.String, last_seen: Schema.String })),
});
export type AskAnswer = typeof AskAnswer.Type;

/** The note card of an approval ask: choice `a` approves, `b` declines. */
export interface ApprovalAsk {
  readonly project: string | null;
  readonly title: string;
  readonly question: string;
  readonly context: string;
  readonly background: string;
}

export const APPROVE_KEY = "a";

/** A note card on a work item (`--work`), for a person to decide what a broken task needs. */
export interface NoteAsk {
  /** null: no owner bead could be filed, so the card stands alone. */
  readonly work: string | null;
  readonly topic: string;
  readonly title: string;
  readonly question: string;
  readonly context: string;
  /** `label | pros | cons`, 2 to 4. */
  readonly choices: ReadonlyArray<string>;
  readonly recommend: string;
  readonly why: string;
  readonly searched: string;
  /**
   * What the card is about that can break again (zm `--repeat-key`): while a card with it is
   * open, zm counts another ask on it instead of filing a second card.
   */
  readonly repeatKey?: string | undefined;
  /** The thing's newest state in one plain line, shown with zm's count. */
  readonly latest?: string | undefined;
  /** The task's checkout, so zm files the ask in its project; null: the server's cwd. */
  readonly cwd?: string | null;
  /** Names the project outright, so a card filed without its item lands where show finds it. */
  readonly project?: string | null;
}

export interface TargetInput {
  readonly handle: string;
  readonly project: string | null;
}

export interface ZmRunTargetsShape {
  readonly acquire: (input: AcquireInput) => Effect.Effect<RunTargetHandle, ZmError>;
  readonly status: (input: TargetInput) => Effect.Effect<RunTargetHandle, ZmError>;
  readonly release: (input: TargetInput) => Effect.Effect<ReleaseAnswer, ZmError>;
  /** `approve: owner`: opens the ask that gates a firing's acquire. */
  readonly askNew: (input: ApprovalAsk) => Effect.Effect<AskAnswer, ZmError>;
  readonly askShow: (input: AskInput) => Effect.Effect<AskAnswer, ZmError>;
  readonly askWithdraw: (input: AskInput) => Effect.Effect<unknown, ZmError>;
  readonly askNote: (input: NoteAsk) => Effect.Effect<AskAnswer, ZmError>;
  /** A record on a work item's history, such as the prompt a repair replaced. */
  readonly workComment: (input: {
    readonly work: string;
    readonly body: string;
  }) => Effect.Effect<unknown, ZmError>;
  /** A work item's status (`open`, `in_review`, `done`, or the tracker's own) and title. */
  readonly workShow: (input: {
    readonly work: string;
    readonly cwd: string | null;
  }) => Effect.Effect<WorkShown, ZmError>;
  /** Moves a work item to `open` or `done` (`zm work status`, not yet on Mezze's stable list). */
  readonly workSetStatus: (input: {
    readonly work: string;
    readonly status: "open" | "done";
    readonly cwd: string | null;
  }) => Effect.Effect<unknown, ZmError>;
  /** Files a bead in the project zm resolves from `cwd` and answers its id. */
  readonly fileWork: (input: FileWorkInput) => Effect.Effect<string, ZmError>;
}

export interface FileWorkInput {
  readonly title: string;
  readonly body: string;
  /** The project's checkout; null lets bd resolve its project from the server's cwd. */
  readonly cwd: string | null;
}

const bdBinary = () => process.env.BD_BIN?.trim() || "bd";

export interface AskInput {
  readonly id: string;
  readonly project: string | null;
  /** Read the ask from this checkout's project when `project` is null. */
  readonly cwd?: string | null;
}

export class ZmRunTargets extends Context.Service<ZmRunTargets, ZmRunTargetsShape>()(
  "t3/zm/automations/runTargets/ZmRunTargets",
) {}

const projectFlag = (project: string | null) => (project === null ? [] : ["-P", project]);

/**
 * A checkout keeps zm's own resolution. Z3_ZM_PROJECT marks a server whose folders are in no zm
 * project (the automations home), so there, and with no folder at all, name one: the bead's
 * prefix, else Z3_ZM_PROJECT.
 */
export const zmProjectFor = (work: string | null, cwd: string | null | undefined) => {
  const fixed = process.env.Z3_ZM_PROJECT?.trim() || null;
  if (cwd != null && fixed === null) return null;
  return (work === null ? undefined : /^([a-z][a-z0-9]*)-[a-z0-9]/.exec(work)?.[1]) ?? fixed;
};

export const acquireArgs = (input: AcquireInput): ReadonlyArray<string> => [
  "target",
  "acquire",
  input.binding,
  "--script",
  input.script,
  "--ref",
  input.ref,
  "--request-id",
  input.requestId,
  ...(input.ttlMinutes === null ? [] : ["--ttl", `${input.ttlMinutes}m`]),
  "--json",
  ...projectFlag(input.project),
  ...(input.args.length === 0 ? [] : ["--", ...input.args]),
];

export const statusArgs = (input: TargetInput): ReadonlyArray<string> => [
  "target",
  "status",
  input.handle,
  "--json",
  ...projectFlag(input.project),
];

export const releaseArgs = (input: TargetInput): ReadonlyArray<string> => [
  "target",
  "release",
  input.handle,
  "--json",
  ...projectFlag(input.project),
];

const TRIGGER_WORDS: Readonly<Record<string, string>> = {
  scheduled: "its schedule",
  manual: "someone pressing Run now",
  webhook: "a webhook",
};

/**
 * The note card for a firing: the detailed one names binding, script and ref; the plain one is
 * for when zm refuses a card with ids or paths in it.
 */
export const approvalCards = (
  taskTitle: string,
  trigger: string,
  input: AcquireInput,
): readonly [ApprovalAsk, ApprovalAsk] => {
  const by = TRIGGER_WORDS[trigger] ?? trigger;
  const title = `Approve a run of ${taskTitle}?`;
  const count = input.args.length;
  const limit =
    input.ttlMinutes === null ? "" : ` It may run for up to ${input.ttlMinutes} minutes.`;
  const context =
    `The automation ${taskTitle} fired from ${by}. It starts a script on a run machine, ` +
    `which spends compute. It passes ${count === 0 ? "no" : count} ${count === 1 ? "argument" : "arguments"}.${limit} ` +
    "It waits for you before it starts anything.";
  return [
    {
      project: input.project,
      title,
      question: `Start ${input.script} at ${input.ref} on ${input.binding} for ${taskTitle}?`,
      context,
      background: "",
    },
    {
      project: input.project,
      title,
      question: `Start the run for ${taskTitle}?`,
      context,
      background: "",
    },
  ];
};

export const askNewArgs = (input: ApprovalAsk): ReadonlyArray<string> => [
  "ask",
  "new",
  input.question,
  "--title",
  input.title,
  "--context",
  input.context,
  ...(input.background === "" ? [] : ["--background", input.background]),
  "--choice",
  "Approve | The run starts now | Compute is spent and the script runs",
  "--choice",
  "Decline | Nothing runs | This firing is skipped",
  "--recommend",
  "b",
  "--why",
  "Declining spends nothing, and the next firing asks again.",
  "--searched",
  "Nothing else covers this firing.",
  "--json",
  ...projectFlag(input.project),
];

export const noteAskArgs = (input: NoteAsk): ReadonlyArray<string> => [
  "ask",
  "new",
  input.question,
  ...(input.work === null ? [] : ["--work", `bd:${input.work}`]),
  "--topic",
  input.topic,
  "--title",
  input.title,
  "--context",
  input.context,
  ...input.choices.flatMap((choice) => ["--choice", choice]),
  "--recommend",
  input.recommend,
  "--why",
  input.why,
  "--searched",
  input.searched,
  ...(input.repeatKey ? ["--repeat-key", input.repeatKey] : []),
  ...(input.repeatKey && input.latest ? ["--latest", input.latest] : []),
  "--json",
  ...projectFlag(input.project === undefined ? zmProjectFor(input.work, input.cwd) : input.project),
];

export const askShowArgs = (input: AskInput): ReadonlyArray<string> => [
  "ask",
  "show",
  input.id,
  "--json",
  ...projectFlag(input.project ?? zmProjectFor(null, input.cwd)),
];

export const askWithdrawArgs = (input: AskInput): ReadonlyArray<string> => [
  "ask",
  "withdraw",
  input.id,
  "--json",
  ...projectFlag(input.project ?? zmProjectFor(null, input.cwd)),
];

/**
 * The acquire a run task's file and meta describe, or null when hand edits left it unreadable.
 * A job with settings hands its script their `{key: value}` map as one last argument,
 * `--settings-json=<json>`; one without gets exactly its `run.args`. Every argument is one argv
 * element of `zm target acquire` (spawned without a shell), so no value is ever parsed as shell.
 */
export const acquireInputOf = (meta: AutomationMeta, requestId: string): AcquireInput | null => {
  const target = parseRunTarget(meta.target);
  const spec = runSpecOf(meta.run);
  if (target === null || spec === null) return null;
  const settings = settingsJsonOf(meta.settings);
  return {
    binding: target.binding,
    project: target.project,
    script: spec.script,
    ref: runRef(spec),
    requestId,
    ttlMinutes: meta.timeoutMinutes,
    args: [...(spec.args ?? []), ...(settings === null ? [] : [`${SETTINGS_FLAG}${settings}`])],
  };
};

/** The one argument an `action: run` script reads its job's settings from. */
export const SETTINGS_FLAG = "--settings-json=";

const isZmError = Schema.is(ZmError);

/** The ZmError a failed exit carries; anything else (a defect) is treated as unclear. */
export const zmErrorOf = (cause: Cause.Cause<unknown>): ZmError => {
  const error = Cause.squash(cause);
  return isZmError(error)
    ? error
    : new ZmError({ reason: "command_failed", message: Cause.pretty(cause) });
};

/**
 * The code in zm's `zm: <code>: <message>` stderr line, which runZm carries in the error's
 * message after `exited N: `.
 */
const codeOf = (error: ZmError): string | null =>
  /exited \d+: zm: ([a-z_]+):/.exec(error.message)?.[1] ?? null;

/** zm answered that the handle is unknown (purged, binding gone): the run is not coming back. */
export const isNotFound = (error: ZmError) => codeOf(error) === "not_found";

/** zm answers that an ask is unknown or not ours to read: it will not answer. */
export const isAskGone = (error: ZmError) => {
  const code = codeOf(error);
  return code === "not_found" || code === "forbidden";
};

const REFUSALS: ReadonlySet<string> = new Set([
  "bad_request",
  "forbidden",
  "conflict",
  "not_implemented",
]);

/**
 * No answer, an unreadable one, or zm saying to try again (`unavailable`, `internal`): zm may
 * have done the work. Refusals (`bad_request`, `forbidden`, `conflict`, `not_implemented`) and a
 * missing binary are clear answers that nothing started; so is `not_found` of an acquire.
 */
export const isUnclear = (error: ZmError) => {
  if (error.message.includes("retry with the same request_id")) return true;
  const code = codeOf(error);
  if (code !== null) return !REFUSALS.has(code) && code !== "not_found";
  if (error.reason === "not_installed" || /Could not run/.test(error.message)) return false;
  return true;
};

const MAX_REQUEST_ID_BYTES = 200;

/**
 * One word per firing, so a retry of the same firing never starts a second run. A task id
 * and start time are already close to one word; anything else is spelled out safely, and an
 * id too long for zm is replaced by its digest.
 */
export const requestIdFor = (taskId: string, startedAtIso: string): string => {
  const id = `z3-${taskId}-${startedAtIso}`.replace(/[^A-Za-z0-9._-]/g, "-");
  if (Buffer.byteLength(id) <= MAX_REQUEST_ID_BYTES) return id;
  const digest = NodeCrypto.createHash("sha256").update(`${taskId}\n${startedAtIso}`).digest("hex");
  return `z3-${digest}`;
};

/** `zm <args> --json` run from `cwd`, so zm resolves that checkout's project. */
const runZmJsonIn = <S extends Schema.Top>(
  args: ReadonlyArray<string>,
  schema: S,
  cwd: string | null | undefined,
) =>
  cwd == null
    ? runZmJson(args, schema)
    : runZm({ bin: zmBinary(), args, cwd }).pipe(
        Effect.flatMap((stdout) =>
          Schema.decodeEffect(Schema.fromJsonString(schema))(stdout).pipe(
            Effect.mapError(
              (cause) =>
                new ZmError({
                  reason: "unexpected_output",
                  message: `zm ${args[0] ?? ""} printed JSON T3 cannot read: ${cause.message}`,
                }),
            ),
          ),
        ),
      );

const WorkShown = Schema.Struct({ status: Schema.String, title: Schema.optional(Schema.String) });
export type WorkShown = typeof WorkShown.Type;

const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const provide = Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner);
  return ZmRunTargets.of({
    acquire: Effect.fn("zm.runTargets.acquire")((input: AcquireInput) =>
      // zm's acquire waits for the driver (up to 120 s, retried once) after a live ls-remote.
      runZmJson(
        acquireArgs(input),
        RunTargetHandle,
        undefined,
        input.waitSeconds === undefined ? ACQUIRE_TIMEOUT : `${input.waitSeconds} seconds`,
      ).pipe(provide),
    ),
    status: Effect.fn("zm.runTargets.status")((input: TargetInput) =>
      runZmJson(statusArgs(input), RunTargetHandle).pipe(provide),
    ),
    release: Effect.fn("zm.runTargets.release")((input: TargetInput) =>
      runZmJson(releaseArgs(input), ReleaseAnswer).pipe(provide),
    ),
    askNew: Effect.fn("zm.runTargets.askNew")((input: ApprovalAsk) =>
      runZmJson(askNewArgs(input), AskAnswer).pipe(provide),
    ),
    askShow: Effect.fn("zm.runTargets.askShow")((input: AskInput) =>
      runZmJsonIn(askShowArgs(input), AskAnswer, input.cwd).pipe(provide),
    ),
    askWithdraw: Effect.fn("zm.runTargets.askWithdraw")((input: AskInput) =>
      runZmJsonIn(askWithdrawArgs(input), Schema.Unknown, input.cwd).pipe(provide),
    ),
    askNote: Effect.fn("zm.runTargets.askNote")((input: NoteAsk) =>
      runZmJsonIn(noteAskArgs(input), AskAnswer, input.cwd).pipe(provide),
    ),
    workComment: Effect.fn("zm.runTargets.workComment")(
      (input: { readonly work: string; readonly body: string }) =>
        runZmJson(
          [
            "work",
            "comment",
            `bd:${input.work}`,
            input.body,
            "--json",
            ...projectFlag(zmProjectFor(input.work, null)),
          ],
          Schema.Unknown,
        ).pipe(provide),
    ),
    workShow: Effect.fn("zm.runTargets.workShow")(
      (input: { readonly work: string; readonly cwd: string | null }) =>
        runZmJsonIn(
          [
            "work",
            "show",
            `bd:${input.work}`,
            "--json",
            ...projectFlag(zmProjectFor(input.work, input.cwd)),
          ],
          WorkShown,
          input.cwd,
        ).pipe(provide),
    ),
    workSetStatus: Effect.fn("zm.runTargets.workSetStatus")(
      (input: {
        readonly work: string;
        readonly status: "open" | "done";
        readonly cwd: string | null;
      }) =>
        runZmJsonIn(
          [
            "work",
            "status",
            `bd:${input.work}`,
            input.status,
            "--json",
            ...projectFlag(zmProjectFor(input.work, input.cwd)),
          ],
          Schema.Unknown,
          input.cwd,
        ).pipe(provide),
    ),
    fileWork: Effect.fn("zm.runTargets.fileWork")(function* (input: FileWorkInput) {
      const id = (yield* runZm({
        bin: bdBinary(),
        args: [
          ...((project) => (project === null ? [] : ["--project", project]))(
            zmProjectFor(null, input.cwd),
          ),
          "create",
          input.title,
          "-t",
          "bug",
          "--description",
          "-",
          "--silent",
        ],
        stdin: input.body,
        ...(input.cwd === null ? {} : { cwd: input.cwd }),
      }).pipe(provide)).trim();
      if (!/^[a-z][a-z0-9]*-[a-z0-9]+(\.[a-z0-9]+)*$/.test(id)) {
        return yield* new ZmError({
          reason: "unexpected_output",
          message: "bd create did not print the new item's id.",
        });
      }
      return id;
    }),
  });
});

const notHere = () =>
  Effect.fail(
    new ZmError({ reason: "command_failed", message: "Run targets are not reachable from here." }),
  );

/** For surfaces that only read and write files: nothing there starts or settles a run. */
export const unavailable = ZmRunTargets.of({
  acquire: notHere,
  status: notHere,
  release: notHere,
  askNew: notHere,
  askShow: notHere,
  askWithdraw: notHere,
  askNote: notHere,
  workComment: notHere,
  workShow: notHere,
  workSetStatus: notHere,
  fileWork: notHere,
});

export const layer = Layer.effect(ZmRunTargets, make);
