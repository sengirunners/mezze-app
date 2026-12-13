/**
 * Cloud runs (docs/zm/cloud-runs.md): a task handed to a sandbox that is not this machine, read back
 * the same way whatever the target. A target that reports nothing to scripts (Claude cloud) is
 * asked to open one pull request carrying its run id, and that pull request is the result (URL,
 * head SHA, summary); a target that reports its own state and diff (Codex cloud) answers with those.
 */
import { ghBinary, runZmJson } from "@t3tools/zm-client/server";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { ChildProcessSpawner } from "effect/process";

import type { RepositoryIdentity } from "@t3tools/contracts";
import { sourceControlDefinitions } from "../../sourceControl/sourceControlDefinitions.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import { ZmRunTargets } from "../automations/runTargets.ts";
import * as ClaudeCloud from "./claudeCloud.ts";
import * as CodexCloud from "./codexCloud.ts";
import {
  CloudRunError,
  CloudRunTarget,
  type CloudRunAdapter,
  type DiffSize,
  type EnvironmentLister,
  type LiveState,
  type RunPlace,
  type Unsupported,
} from "./contract.ts";
import * as Environments from "./environments.ts";
import * as JsonList from "./jsonList.ts";

const LEDGER_FILE = "zm-cloud-runs.json";
const OWN_LOGIN: Record<CloudRunTarget, string> = {
  "claude-cloud": "this server's Claude login",
  "codex-cloud": "this server's Codex login",
  "cursor-cloud": "this server's Cursor login",
};
const LEDGER_KEEP = 200;
const SUMMARY_CHARS = 4_000;
/** The line a run's pull request carries; status finds the pull request by it. */
export const MARKER = "Z3-Run";

const CloudRun = Schema.Struct({
  runId: Schema.String,
  target: CloudRunTarget,
  /** The cloud environment's name; null for a target's default one (and runs from before them). */
  environment: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  /**
   * The login and vendor environment id it started with, so it is read back as that account
   * even after its environment is removed or renamed. Runs from before this omit both.
   */
  login: Schema.optionalKey(Schema.NullOr(Schema.String)),
  environmentId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  sessionId: Schema.String,
  sessionUrl: Schema.String,
  /** `owner/name` on GitHub, where the run's pull request lands. */
  repo: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  bead: Schema.NullOr(Schema.String),
  launchedAt: Schema.Number,
});
export type CloudRun = typeof CloudRun.Type;

const PullRequests = Schema.Array(
  Schema.Struct({
    url: Schema.String,
    headRefOid: Schema.String,
    state: Schema.String,
    body: Schema.String,
  }),
);

export interface PullRequestResult {
  readonly url: string;
  readonly headSha: string;
  /** OPEN, MERGED or CLOSED. */
  readonly state: string;
  /** The body without its marker line: the run's own account of what it did. */
  readonly summary: string;
}

export interface CloudRunStatus extends CloudRun {
  readonly state: LiveState | "pr-opened" | "done";
  /** Says what the state rests on when the target cannot report it. */
  readonly note: string | null;
  readonly pullRequest: PullRequestResult | null;
  /** How big the run's change is, for a target whose result is a diff. */
  readonly diff: DiffSize | null;
}

/** A row of `recent`: `unknown` when its state could not be read (`note` says why). */
export interface RecentRun extends Omit<CloudRunStatus, "state"> {
  readonly state: CloudRunStatus["state"] | "unknown";
}

export interface LaunchInput {
  /** A built-in target or a cloud environment's name (environments.ts). */
  readonly cloud: string;
  /** A checkout of the repo the run works on. */
  readonly cwd: string;
  readonly prompt: string;
  readonly threadId: string | null;
  /** A work item to record the session link on. */
  readonly bead: string | null;
}

/**
 * Ends every brief, so whichever target ran it, the result can be found and read: a pull request
 * carrying the run id, or, for a target whose result is its own diff, a closing account. A brief
 * never starts with `-`: `claude --cloud [description]` takes its value as optional, so one would
 * be read as a flag.
 */
export const briefFor = (
  prompt: string,
  runId: string,
  result: CloudRunAdapter["result"] = "pull-request",
) =>
  [
    prompt.trim().startsWith("-") ? `Task:\n${prompt.trim()}` : prompt.trim(),
    "",
    ...(result === "pull-request"
      ? [
          `When the work is done, open one pull request for it, with this line in its body: ${MARKER}: ${runId}`,
          "End that body with what you did and anything left undone; it is the result the person who started this run reads.",
        ]
      : [
          "End with what you did and anything left undone; with your change, it is the result the person who started this run reads.",
        ]),
  ].join("\n");

/** Models restyle the line (bold, backticks), so any line naming both counts. */
const isMarker = (line: string, runId: string) => line.includes(MARKER) && line.includes(runId);

/**
 * The repo Claude pushes to and opens the pull request in. The resolver's identity prefers
 * `upstream` for project grouping and reports `origin` apart when they differ, so a fork's
 * run follows `origin`.
 */
const githubPushRepo = (identity: RepositoryIdentity | null): string | null => {
  const origin = identity?.origin;
  if (origin) {
    const path = origin.displayName ?? "";
    const provider = origin.remoteUrl
      ? sourceControlDefinitions.recognizeRemote(origin.remoteUrl)?.kind
      : undefined;
    return provider === "github" && /^[^/]+\/[^/]+$/.test(path) ? path : null;
  }
  return identity?.provider === "github" && identity.owner && identity.name
    ? `${identity.owner}/${identity.name}`
    : null;
};

export const make = Effect.fn("zm.CloudRuns.make")(function* (options?: {
  /** A stand-in gh for tests. */
  readonly gh?: string;
  /** Shorter waits for the environment listing, for tests. */
  readonly listing?: ClaudeCloud.ListingTiming | undefined;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const repositories = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const zm = yield* ZmRunTargets;
  const random = yield* SecureRandom.SecureRandom;
  /** Lowercase letters and digits only, so GitHub's search matches the id as one word. */
  const newRunId = random.uuidV4().pipe(
    Effect.orDie,
    Effect.map((uuid) => `z3run${uuid.replaceAll("-", "").slice(0, 16)}`),
  );
  const gh = options?.gh ?? ghBinary();
  const ledger = yield* JsonList.make(LEDGER_FILE, CloudRun);

  // A decision per provider (AGENTS.md); Grok, OpenCode, Antigravity and Kiro offer no cloud runtime.
  const targets: Record<CloudRunTarget, CloudRunAdapter | Unsupported> = {
    "claude-cloud": yield* ClaudeCloud.make({ listing: options?.listing }),
    "codex-cloud": yield* CodexCloud.make(),
    "cursor-cloud": {
      unsupported: "Cursor's background agents have no adapter yet.",
    },
  };
  /** Each target that can list its logins' environments (Compute). */
  const listers: ReadonlyArray<{
    readonly target: CloudRunTarget;
    readonly lister: EnvironmentLister;
  }> = CloudRunTarget.literals.flatMap((target) => {
    const entry = targets[target];
    return "unsupported" in entry || entry.listEnvironments === undefined
      ? []
      : [
          {
            target,
            lister: {
              logins: entry.logins,
              ownLogin: OWN_LOGIN[target],
              listEnvironments: entry.listEnvironments,
            },
          },
        ];
  });
  const environments = yield* Environments.make((target) => {
    const entry = targets[target];
    return "unsupported" in entry ? null : entry;
  });
  const adapterFor = (target: CloudRunTarget) => {
    const entry = targets[target];
    return "unsupported" in entry
      ? Effect.fail(new CloudRunError({ message: entry.unsupported }))
      : Effect.succeed(entry);
  };

  const readLedger = ledger.read;
  const remember = (run: CloudRun) =>
    ledger.update((runs) => Effect.succeed([...runs, run].slice(-LEDGER_KEEP)));
  const find = Effect.fn("zm.CloudRuns.find")(function* (runId: string) {
    const run = (yield* readLedger).find((entry) => entry.runId === runId);
    if (run === undefined) {
      return yield* new CloudRunError({ message: `No cloud run ${runId} on this server.` });
    }
    return run;
  });

  /**
   * The login and environment a run was started in, which reading or steering it needs: what
   * the run recorded, else (a run from before that) a built-in target's are the server's own and
   * a named environment's are read from it, so one removed since is refused rather than guessed.
   */
  const placeOf = Effect.fn("zm.CloudRuns.placeOf")(function* (run: CloudRun) {
    if (run.login !== undefined) {
      return {
        session: run,
        login: run.login,
        environmentId: run.environmentId ?? null,
      } satisfies RunPlace;
    }
    if (run.environment === null) {
      return { session: run, login: null, environmentId: null } satisfies RunPlace;
    }
    const named = (yield* environments.list).find((entry) => entry.name === run.environment);
    if (named === undefined) {
      return yield* new CloudRunError({
        message: `The cloud environment ${run.environment} was removed, so this server cannot tell which login started the run.`,
      });
    }
    return {
      session: run,
      login: named.login,
      environmentId: named.environmentId,
    } satisfies RunPlace;
  });

  const pullRequestOf = Effect.fn("zm.CloudRuns.pullRequestOf")(function* (run: CloudRun) {
    const found = yield* runZmJson(
      [
        "pr",
        "list",
        "--repo",
        run.repo,
        "--state",
        "all",
        "--search",
        `${run.runId} in:body`,
        "--json",
        "url,headRefOid,state,body",
        "--limit",
        "5",
      ],
      PullRequests,
      gh,
    ).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.mapError(
        (error) =>
          new CloudRunError({
            message: `Could not look for the run's pull request: ${error.message}`,
          }),
      ),
    );
    const pr = found.find((entry) =>
      entry.body.split("\n").some((line) => isMarker(line, run.runId)),
    );
    if (pr === undefined) return null;
    const summary = pr.body
      .replaceAll("\r", "")
      .split("\n")
      .filter((line) => !isMarker(line, run.runId))
      .join("\n")
      .trim()
      .slice(-SUMMARY_CHARS);
    return { url: pr.url, headSha: pr.headRefOid, state: pr.state, summary };
  });

  // Uninterruptible, so a caller that gives up mid-launch never orphans a session it created.
  const launchAndRecord = Effect.fn("zm.CloudRuns.launchAndRecord")(function* (
    adapter: CloudRunAdapter,
    place: Environments.Place,
    input: LaunchInput,
    runId: string,
    repo: string,
  ) {
    const { notice, ...session } = yield* adapter.launch({
      cwd: input.cwd,
      brief: briefFor(input.prompt, runId, adapter.result),
      login: place.environment?.login ?? null,
      environmentId: place.environment?.environmentId ?? null,
    });
    const run: CloudRun = {
      runId,
      target: place.target,
      environment: place.environment?.name ?? null,
      login: place.environment?.login ?? null,
      environmentId: place.environment?.environmentId ?? null,
      ...session,
      repo,
      threadId: input.threadId,
      bead: input.bead,
      launchedAt: yield* Clock.currentTimeMillis,
    };
    // The session already exists, so a failed record is reported, never a failed launch.
    const recorded = yield* remember(run).pipe(
      Effect.as(true),
      Effect.catchCause((cause) =>
        Effect.logError("cloud run not recorded", cause).pipe(Effect.as(false)),
      ),
    );
    const recordedOnBead =
      input.bead === null
        ? false
        : yield* zm
            .workComment({
              work: input.bead,
              body: `Cloud run ${runId} (${input.cloud}) started: ${session.sessionUrl}`,
            })
            .pipe(
              Effect.as(true),
              Effect.catchCause((cause) =>
                Effect.logWarning("cloud run link not recorded on its bead", cause).pipe(
                  Effect.as(false),
                ),
              ),
            );
    return { ...run, notice, recorded, recordedOnBead };
  });

  const statusOf = Effect.fn("zm.CloudRuns.statusOf")(function* (run: CloudRun) {
    const adapter = yield* adapterFor(run.target);
    const live =
      adapter.liveState === undefined ? null : yield* adapter.liveState(yield* placeOf(run));
    // A target whose result is its diff opens no pull request to look for.
    if (adapter.result === "diff" && live !== null) {
      return { ...run, state: live.state, note: null, pullRequest: null, diff: live.diff };
    }
    const pullRequest = yield* pullRequestOf(run);
    const status = (state: CloudRunStatus["state"], note: string | null): CloudRunStatus => ({
      ...run,
      state,
      note,
      pullRequest,
      diff: live?.diff ?? null,
    });
    if (live?.state === "failed" || live?.state === "cancelled") return status(live.state, null);
    if (pullRequest !== null) {
      return status(pullRequest.state === "OPEN" ? "pr-opened" : "done", null);
    }
    if (live !== null) return status(live.state, null);
    return status(
      "running",
      `${adapter.product} reports no state to scripts, so this run counts as running until its pull request opens; it may be waiting on a prompt or have ended without one. Look at ${run.sessionUrl}.`,
    );
  });

  return {
    launch: Effect.fn("zm.CloudRuns.launch")(function* (input: LaunchInput) {
      const place = yield* environments.resolve(input.cloud);
      const adapter = yield* adapterFor(place.target);
      // Before anything starts: another account's environment id is ignored or refused by the
      // vendor with an error that has nothing to do with the account.
      if (place.environment !== null) yield* environments.requireAccount(place.environment);
      const repo = githubPushRepo(yield* repositories.resolve(input.cwd));
      if (repo === null) {
        return yield* new CloudRunError({
          message:
            "A cloud run needs a checkout of a GitHub repo: its result comes back as a pull request there.",
        });
      }
      const runId = yield* newRunId;
      // The adapter's own timeout still interrupts it: race children fork interruptible.
      return yield* Effect.uninterruptible(launchAndRecord(adapter, place, input, runId, repo));
    }),

    environments: environments.list,
    /** Each environment with its recorded account compared to the one signed in now. */
    environmentsChecked: environments.listChecked,
    listers: Effect.succeed(listers),
    environmentAdapters: environments.adapters,
    cloudNames: environments.names,
    addEnvironment: environments.add,
    captureEnvironment: environments.capture,
    discoverEnvironments: environments.discover,
    relabelEnvironment: environments.relabel,
    removeEnvironment: environments.remove,

    status: Effect.fn("zm.CloudRuns.status")(function* (runId: string) {
      return yield* statusOf(yield* find(runId));
    }),

    /**
     * The newest runs first, each with its state; one that cannot be read says why. With `repo`
     * (owner/name), the newest of that repo's runs, so a busy server's other repos do not crowd it out.
     */
    recent: Effect.fn("zm.CloudRuns.recent")(function* (limit: number, repo?: string) {
      const wanted = repo?.toLowerCase();
      const runs = (yield* readLedger)
        .filter((run) => wanted === undefined || run.repo.toLowerCase() === wanted)
        .slice(-limit)
        .toReversed();
      return yield* Effect.forEach(
        runs,
        (run) =>
          statusOf(run).pipe(
            Effect.map((status): RecentRun => status),
            Effect.catch((error): Effect.Effect<RecentRun> =>
              Effect.succeed({
                ...run,
                state: "unknown",
                note: error.message,
                pullRequest: null,
                diff: null,
              }),
            ),
          ),
        { concurrency: 4 },
      );
    }),

    /**
     * Queues one more message to a run's session, as the login the run started with. It does not
     * wait for a reply: that is read on the session's page. The message is never logged or kept.
     */
    send: Effect.fn("zm.CloudRuns.send")(function* (runId: string, message: string) {
      const run = yield* find(runId);
      const adapter = yield* adapterFor(run.target);
      if (adapter.send === undefined) {
        return yield* new CloudRunError({
          message: `${adapter.product} has no way to send a message to a session from a script. Write it on ${run.sessionUrl}.`,
        });
      }
      if (message.trim() === "") {
        return yield* new CloudRunError({ message: "There is no message to send." });
      }
      const place = yield* placeOf(run).pipe(
        Effect.mapError(
          (error) =>
            new CloudRunError({
              message: `${error.message} Write the message on ${run.sessionUrl}.`,
            }),
        ),
      );
      yield* adapter.send({ session: run, message, login: place.login });
      return {
        runId: run.runId,
        sessionUrl: run.sessionUrl,
        note: `Queued for the session. It does not wait for a reply: read it on ${run.sessionUrl}.`,
      };
    }),

    /**
     * The run's change as a unified diff, read from its target when asked, for a target whose
     * result is a diff; a pull request's target says to read that instead. A diff longer than
     * `maxChars` is cut, saying where the whole one is.
     */
    diff: Effect.fn("zm.CloudRuns.diff")(function* (runId: string, maxChars: number) {
      const run = yield* find(runId);
      const adapter = yield* adapterFor(run.target);
      if (adapter.diff === undefined) {
        return yield* new CloudRunError({
          message: `${adapter.product} answers with a pull request, not a diff: read the run's status for it.`,
        });
      }
      const diff = yield* adapter.diff(yield* placeOf(run));
      return {
        runId: run.runId,
        sessionUrl: run.sessionUrl,
        diff:
          diff.length > maxChars
            ? `${diff.slice(0, maxChars)}\n… (cut here; the whole change is on ${run.sessionUrl})`
            : diff,
      };
    }),

    cancel: Effect.fn("zm.CloudRuns.cancel")(function* (runId: string) {
      const run = yield* find(runId);
      const adapter = yield* adapterFor(run.target);
      if (adapter.cancel === undefined) {
        return yield* new CloudRunError({ message: `${adapter.stopByHand} ${run.sessionUrl}` });
      }
      yield* adapter.cancel(run);
    }),
  };
});

export type CloudRunsShape = Effect.Success<ReturnType<typeof make>>;

export class ZmCloudRuns extends Context.Service<ZmCloudRuns, CloudRunsShape>()(
  "t3/zm/cloudRuns/CloudRuns/ZmCloudRuns",
) {}

export const layer = Layer.effect(ZmCloudRuns, make());
