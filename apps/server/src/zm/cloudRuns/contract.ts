/** What every cloud run target implements (docs/zm/cloud-runs.md). */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** One per place a run can go; each has an adapter or says why it has none (CloudRuns.ts). */
export const CloudRunTarget = Schema.Literals(["claude-cloud", "codex-cloud", "cursor-cloud"]);
export type CloudRunTarget = typeof CloudRunTarget.Type;

/**
 * What a target can report about a run by itself. `ready` is a run that finished with a change
 * to read (its diff), for a target whose result is a diff rather than a pull request.
 */
export const LiveState = Schema.Literals([
  "running",
  "waiting-on-prompt",
  "ready",
  "failed",
  "cancelled",
]);
export type LiveState = typeof LiveState.Type;

export const DiffSize = Schema.Struct({
  files: Schema.Number,
  added: Schema.Number,
  removed: Schema.Number,
});
export type DiffSize = typeof DiffSize.Type;

export class CloudRunError extends Schema.TaggedError<CloudRunError>()("CloudRunError", {
  message: Schema.String,
}) {}

export interface Session {
  readonly sessionId: string;
  readonly sessionUrl: string;
}

export interface Login {
  readonly id: string;
  readonly label: string;
}

/**
 * Which vendor account a login is signed in to: an opaque id to compare by, an opaque id of its
 * organization when the CLI names one (it does not always), and a short label a person
 * recognises. Never a token.
 */
export const Account = Schema.Struct({
  id: Schema.String,
  org: Schema.optionalKey(Schema.String),
  label: Schema.String,
});
export type Account = typeof Account.Type;

export interface ListedEnvironment {
  readonly name: string;
  readonly id: string;
}

/**
 * Reads which cloud environments a target's logins can reach; a launch adapter that lists is one,
 * and a target with no launch adapter yet may still be one (CloudRuns.ts `listers`).
 */
export interface EnvironmentLister {
  readonly logins: Effect.Effect<ReadonlyArray<Login>, CloudRunError>;
  /** What the server's own login is called, for a person reading a list of logins. */
  readonly ownLogin: string;
  readonly listEnvironments: (input: {
    readonly login: string | null;
    readonly cwd: string;
  }) => Effect.Effect<ReadonlyArray<ListedEnvironment>, CloudRunError>;
}

export interface Launched extends Session {
  /** What the target said about the launch, such as which commit it starts from. */
  readonly notice: string | null;
}

/** A run as its target reports it. */
export interface LiveReading {
  readonly state: LiveState;
  /** How big the run's change is so far; null when the target does not say. */
  readonly diff: DiffSize | null;
}

/** Where a run was started: the login and environment it needs to be read back as. */
export interface RunPlace {
  readonly session: Session;
  readonly login: string | null;
  readonly environmentId: string | null;
}

export interface CloudRunAdapter {
  /** The product a person pays for, as words on screen and in messages name it. */
  readonly product: string;
  /**
   * How a run's result comes back: a pull request carrying its run id (found on GitHub), or the
   * target's own diff, read with `diff`.
   */
  readonly result: "pull-request" | "diff";
  /** The target has no default environment, so an environment must name the vendor's id. */
  readonly needsEnvironmentId: boolean;
  /**
   * Starts a run of `brief` seeded from the repo checked out at `cwd`, as `login` (one of
   * `logins`, or the server's own when null), in the cloud environment `environmentId`, or in
   * that login's default one when it is null.
   */
  readonly launch: (input: {
    readonly cwd: string;
    readonly brief: string;
    readonly login: string | null;
    readonly environmentId: string | null;
  }) => Effect.Effect<Launched, CloudRunError>;
  /** The logins besides the server's own that runs can start with (provider instances). */
  readonly logins: Effect.Effect<ReadonlyArray<Login>, CloudRunError>;
  /**
   * The account `login` is signed in to now, from the vendor's CLI; null when it cannot say (no
   * answer, signed out). Absent when the target has no way to read one.
   */
  readonly account?: (login: string | null) => Effect.Effect<Account | null>;
  /** The environment id `login` itself picks now, so a person can capture it; absent when unreadable. */
  readonly pickedEnvironment?: (login: string | null) => Effect.Effect<string, CloudRunError>;
  /**
   * The environments `login` has, by name with the vendor's id, read by the vendor's CLI (started
   * in `cwd`, a folder that CLI trusts, when it needs a project); absent when the target cannot
   * say. An empty list means none was found; output that cannot be read is an error.
   */
  readonly listEnvironments?: (input: {
    readonly login: string | null;
    readonly cwd: string;
  }) => Effect.Effect<ReadonlyArray<ListedEnvironment>, CloudRunError>;
  /** Absent when the target gives scripts no way to read a session's state. */
  readonly liveState?: (place: RunPlace) => Effect.Effect<LiveReading, CloudRunError>;
  /** The run's change as a unified diff; absent when the result is a pull request. */
  readonly diff?: (place: RunPlace) => Effect.Effect<string, CloudRunError>;
  /** Absent when the target gives scripts no way to stop a session; `stopByHand` says how. */
  readonly cancel?: (session: Session) => Effect.Effect<void, CloudRunError>;
  /**
   * Queues one more message to a running session as `login` (the one the run started with) and
   * does not wait for a reply; absent when the target gives scripts no way to steer a session.
   * Failure words are the vendor's own.
   */
  readonly send?: (input: {
    readonly session: Session;
    readonly message: string;
    readonly login: string | null;
  }) => Effect.Effect<void, CloudRunError>;
  readonly stopByHand: string;
}

/** A target with no adapter yet, and why. */
export interface Unsupported {
  readonly unsupported: string;
}
