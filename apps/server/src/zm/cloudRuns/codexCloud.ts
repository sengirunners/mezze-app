/**
 * The Codex cloud adapter: `codex cloud` (marked experimental in its own help) on a ChatGPT login.
 * `exec` submits a task to one of the account's environments and prints its link; `list --json`
 * and `status` report its state and how big its change is; `diff` prints the change. The result is
 * that diff, not a pull request. Codex documents no way for a script to message or stop a task.
 */
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpClient } from "effect/http";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as CodexEnvironmentList from "./codexEnvironmentList.ts";
import * as CodexLogins from "./codexLogins.ts";
import {
  CloudRunError,
  type CloudRunAdapter,
  type DiffSize,
  type Launched,
  type LiveReading,
  type LiveState,
  type RunPlace,
} from "./contract.ts";

/** `exec` creates the task over HTTP and prints its link; it does not wait for the task. */
const SUBMIT_TIMEOUT = Duration.minutes(2);
const READ_TIMEOUT = Duration.minutes(1);
/** The most of a diff kept; a bigger one is cut, and its page shows the whole. */
const DIFF_CHARS = 1_000_000;
const TAIL_CHARS = 1_500;
/** What `list --json` returns at most (its own limit is 1-20). */
const LIST_LIMIT = "20";

/** `exec` prints the new task's link, ending in its id (`util::task_url` in codex-rs). */
const TASK_URL = /https:\/\/\S+?\/tasks\/([A-Za-z0-9][A-Za-z0-9_-]*)/;
/** `status`'s first line: `[PENDING]`, `[READY]`, `[APPLIED]` or `[ERROR]`, then the title. */
const STATUS_TAG = /^\s*\[([A-Z]+)\]/m;
/** `status`'s third line: `+5/-2 • 3 files`, or `no diff`. */
const SUMMARY_LINE = /^\s*\+(\d+)\/-(\d+)\s*•\s*(\d+)\s+files?\s*$/m;
const NO_DIFF = /^\s*no diff\s*$/m;
const ESCAPES = /\u001b\[[0-?]*[ -/]*[@-~]/g;

/** Codex's task states (`TaskStatus`, kebab-case in JSON); applied means applied locally, so ready. */
const STATES: Readonly<Record<string, LiveState>> = {
  pending: "running",
  ready: "ready",
  applied: "ready",
  error: "failed",
};
const stateOf = (status: string): LiveState | undefined => STATES[status.toLowerCase()];

/** What `codex cloud list --json` prints; only the fields read here. */
const TaskList = Schema.fromJsonString(
  Schema.Struct({
    tasks: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        status: Schema.String,
        environment_id: Schema.optional(Schema.NullOr(Schema.String)),
        environment_label: Schema.optional(Schema.NullOr(Schema.String)),
        summary: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              files_changed: Schema.Number,
              lines_added: Schema.Number,
              lines_removed: Schema.Number,
            }),
          ),
        ),
      }),
    ),
  }),
);
const decodeTaskList = Schema.decodeUnknownOption(TaskList);

const plain = (text: string) => text.replace(ESCAPES, "").trim();

interface Ran {
  readonly stdout: string;
  /** More stdout came than was kept. */
  readonly cut: boolean;
  readonly stderr: string;
  readonly exitCode: number;
}

/** The first `limit` characters of a stream, and whether more came after them. */
const firstText = <E>(bytes: Stream.Stream<Uint8Array, E>, limit: number) =>
  Stream.decodeText(bytes).pipe(
    Stream.runFold(
      () => ({ text: "", cut: false }),
      (kept, chunk) =>
        kept.text.length + chunk.length > limit
          ? { text: (kept.text + chunk).slice(0, limit), cut: true }
          : { text: kept.text + chunk, cut: kept.cut },
    ),
  );

/** The CLI's own words for a failure: what it printed, else how it exited. */
const failureWords = (what: string, ran: Ran) => {
  const said = plain(ran.stderr) || plain(ran.stdout);
  return `${what} exited ${ran.exitCode}${said === "" ? "." : `: ${said.slice(-TAIL_CHARS)}`}`;
};

export const make = Effect.fn("zm.cloudRuns.codexCloud.make")(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const hostEnv = yield* HostProcess.Environment;
  // Optional like the Claude adapter's terminal, so a server without one still builds its RPCs.
  const http = yield* Effect.serviceOption(HttpClient.HttpClient);
  const logins = yield* CodexLogins.make();

  const run = (input: {
    readonly binary: string;
    readonly args: ReadonlyArray<string>;
    readonly cwd: string;
    readonly env: Readonly<Record<string, string>>;
    readonly timeout: Duration.Duration;
    readonly limit?: number;
  }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(input.binary, [...input.args], {
            cwd: input.cwd,
            env: input.env,
            extendEnv: false,
            stdin: "ignore",
            forceKillAfter: "1 second",
          }),
        );
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [
            firstText(handle.stdout, input.limit ?? DIFF_CHARS),
            firstText(handle.stderr, 65_536),
            handle.exitCode,
          ],
          { concurrency: "unbounded" },
        );
        return {
          stdout: stdout.text,
          cut: stdout.cut,
          stderr: stderr.text,
          exitCode,
        } satisfies Ran;
      }),
    ).pipe(
      Effect.mapError((error) =>
        error.reason._tag === "NotFound"
          ? new CloudRunError({ message: `Could not find ${input.binary} on this server.` })
          : new CloudRunError({ message: `Could not run ${input.binary}: ${error.message}` }),
      ),
      Effect.timeoutOrElse({
        duration: input.timeout,
        orElse: () =>
          Effect.fail(
            new CloudRunError({
              message: `${input.binary} did not answer within ${Duration.format(input.timeout)}.`,
            }),
          ),
      }),
    );

  /**
   * One `codex cloud` call as `login`, in a private empty folder: codex writes an error.log into
   * its working directory, which must not land in a person's checkout.
   */
  const codex = Effect.fn("zm.cloudRuns.codexCloud.codex")(function* (
    login: string | null,
    args: ReadonlyArray<string>,
    timeout: Duration.Duration,
  ) {
    const as = yield* logins.resolve(login);
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "z3-codex-cloud-" }).pipe(
          Effect.mapError(
            (error) =>
              new CloudRunError({
                message: `Could not make an empty folder to run codex in: ${error.message}`,
              }),
          ),
        );
        return yield* run({
          binary: as.binary,
          args: ["cloud", ...args],
          cwd,
          env: as.env,
          timeout,
        });
      }),
    );
  });

  const symbolicRef = (cwd: string, ref: string) =>
    run({
      binary: "git",
      args: ["symbolic-ref", "--short", "-q", ref],
      cwd,
      env: Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      ),
      timeout: READ_TIMEOUT,
      limit: 1_024,
    }).pipe(
      Effect.map((ran) => {
        const name = ran.stdout.trim();
        return ran.exitCode === 0 && name !== "" ? name : null;
      }),
      Effect.orElseSucceed(() => null),
    );

  /**
   * The branch checked out at `cwd`, which Codex would otherwise read from its own folder; for a
   * checkout on no branch, the repo's default (origin's HEAD), else none.
   */
  const branchOf = Effect.fn("zm.cloudRuns.codexCloud.branchOf")(function* (cwd: string) {
    const branch = yield* symbolicRef(cwd, "HEAD");
    if (branch !== null) return { branch, checkedOut: true };
    const remoteDefault = yield* symbolicRef(cwd, "refs/remotes/origin/HEAD");
    return {
      branch: remoteDefault?.replace(/^origin\//, "") || null,
      checkedOut: false,
    };
  });

  /** The account's newest tasks; `tasks` is null when the answer cannot be read. */
  const readTasks = (login: string | null, environmentId: string | null) =>
    codex(
      login,
      [
        "list",
        "--json",
        "--limit",
        LIST_LIMIT,
        ...(environmentId === null ? [] : [`--env=${environmentId}`]),
      ],
      READ_TIMEOUT,
    ).pipe(
      Effect.map((ran) => ({
        ran,
        tasks: ran.exitCode === 0 ? Option.getOrNull(decodeTaskList(ran.stdout.trim())) : null,
      })),
    );
  // A list of runs reads each run's state at once; runs of one environment share one call while
  // it is running, rather than one `codex` each. Nothing is kept once it answers.
  const pendingLists = new Map<
    string,
    Effect.Effect<Effect.Success<ReturnType<typeof readTasks>>, CloudRunError>
  >();
  const listTasks = Effect.fn("zm.cloudRuns.codexCloud.listTasks")(function* (
    login: string | null,
    environmentId: string | null,
  ) {
    // Neither holds a newline: a login is a provider id, an environment id is checked for shape.
    const key = `${login ?? ""}\n${environmentId ?? ""}`;
    let shared = pendingLists.get(key);
    if (shared === undefined) {
      shared = yield* Effect.cachedWithTTL(readTasks(login, environmentId), 0);
      pendingLists.set(key, shared);
    }
    return yield* shared;
  });

  const fromStatus = Effect.fn("zm.cloudRuns.codexCloud.fromStatus")(function* (place: RunPlace) {
    // Exits 1 for every state but ready, so the leading tag, not the exit code, is the state.
    const ran = yield* codex(place.login, ["status", place.session.sessionId], READ_TIMEOUT);
    const text = plain(ran.stdout);
    const tag = STATUS_TAG.exec(text)?.[1];
    const state = tag === undefined ? undefined : stateOf(tag);
    if (state === undefined) {
      return yield* new CloudRunError({ message: failureWords("codex cloud status", ran) });
    }
    const summary = SUMMARY_LINE.exec(text);
    const diff: DiffSize | null = summary
      ? { added: Number(summary[1]), removed: Number(summary[2]), files: Number(summary[3]) }
      : NO_DIFF.test(text)
        ? { files: 0, added: 0, removed: 0 }
        : null;
    return { state, diff } satisfies LiveReading;
  });

  const adapter: CloudRunAdapter = {
    product: "Codex cloud",
    result: "diff",
    needsEnvironmentId: true,
    launch: Effect.fn("zm.cloudRuns.codexCloud.launch")(function* (input) {
      if (input.environmentId === null) {
        return yield* new CloudRunError({
          message:
            "Codex cloud has no default environment: add one under Automations > Cloud environments with its id, then run there.",
        });
      }
      const { branch, checkedOut } = yield* branchOf(input.cwd);
      // The brief rides after `--`, so one that starts with a dash is never read as a flag.
      const ran = yield* codex(
        input.login,
        [
          "exec",
          `--env=${input.environmentId}`,
          ...(branch === null ? [] : [`--branch=${branch}`]),
          "--",
          input.brief,
        ],
        SUBMIT_TIMEOUT,
      );
      const link = TASK_URL.exec(plain(ran.stdout));
      if (ran.exitCode !== 0 || link === null) {
        return yield* new CloudRunError({
          message:
            ran.exitCode === 0
              ? `codex cloud exec printed no task link: ${plain(ran.stdout).slice(-TAIL_CHARS) || "(no output)"}`
              : failureWords("codex cloud exec", ran),
        });
      }
      return {
        sessionId: link[1]!,
        sessionUrl: link[0],
        notice: checkedOut
          ? `Codex cloud starts from ${branch} as GitHub has it, so commits not pushed there are not in it.`
          : `This checkout is on no branch, so Codex cloud starts from ${branch ?? "main"} as GitHub has it.`,
      } satisfies Launched;
    }),
    logins: logins.list,
    listEnvironments: Effect.fn("zm.cloudRuns.codexCloud.listEnvironments")(function* (input) {
      if (Option.isNone(http)) {
        return yield* new CloudRunError({
          message: "This server has no HTTP client to ask ChatGPT with.",
        });
      }
      // The auth.json the login's `codex` reads: its CODEX_HOME, else ~/.codex.
      // The same home its `codex cloud` calls run with (codexLogins.ts), so this lists the account
      // runs launch as: the server's own CODEX_HOME, or the instance's.
      const codexHome = (
        input.login === null ? hostEnv : (yield* logins.resolve(input.login)).env
      ).CODEX_HOME?.trim();
      const listed = yield* CodexEnvironmentList.list({
        http: http.value,
        fs,
        authFile: path.join(
          codexHome ? path.resolve(codexHome) : path.join(home, ".codex"),
          "auth.json",
        ),
      });
      return listed.toSorted((a, b) => a.name.localeCompare(b.name));
    }),
    liveState: Effect.fn("zm.cloudRuns.codexCloud.liveState")(function* (place) {
      const { tasks } = yield* listTasks(place.login, place.environmentId).pipe(
        Effect.orElseSucceed(() => ({ tasks: null })),
      );
      const task = tasks?.tasks.find((entry) => entry.id === place.session.sessionId);
      const state = task === undefined ? undefined : stateOf(task.status);
      if (task !== undefined && state !== undefined) {
        const summary = task.summary ?? null;
        return {
          state,
          diff:
            summary === null
              ? null
              : {
                  files: summary.files_changed,
                  added: summary.lines_added,
                  removed: summary.lines_removed,
                },
        } satisfies LiveReading;
      }
      // Older than the newest tasks the list returns, or the list could not be read.
      return yield* fromStatus(place);
    }),
    diff: Effect.fn("zm.cloudRuns.codexCloud.diff")(function* (place) {
      const ran = yield* codex(place.login, ["diff", place.session.sessionId], READ_TIMEOUT);
      if (ran.exitCode !== 0) {
        return yield* new CloudRunError({ message: failureWords("codex cloud diff", ran) });
      }
      return ran.cut
        ? `${ran.stdout}\n… (cut here; the whole change is on the task's page)`
        : ran.stdout;
    }),
    stopByHand: "Codex has no command to stop a cloud task: stop it from its page.",
  };
  return adapter;
});
