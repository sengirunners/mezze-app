import * as Schema from "effect/Schema";

// Z3 automations (zm-eakh.16): run history, health and the file form of a T3 scheduled task.
// Task ids stay plain strings: this package cannot import @t3tools/contracts, which imports it.

/** SPEC 20's run states, as Open-Inspect uses them. */
export const AutomationRunStatus = Schema.Literals([
  "running",
  "succeeded",
  "failed",
  "expired",
  "skipped",
  "lost",
]);
export type AutomationRunStatus = typeof AutomationRunStatus.Type;

export const AutomationRunTrigger = Schema.Literals([
  "scheduled",
  "manual",
  "webhook",
  "report",
  "unknown",
]);
export type AutomationRunTrigger = typeof AutomationRunTrigger.Type;

/** A judge's reading of an agent run's final reply; `held` when no judge answered. */
export const AutomationRunOutcome = Schema.Literals(["acted", "noop", "held"]);
export type AutomationRunOutcome = typeof AutomationRunOutcome.Type;

export const AutomationRun = Schema.Struct({
  id: Schema.String,
  taskId: Schema.String,
  trigger: AutomationRunTrigger,
  status: AutomationRunStatus,
  startedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(Schema.String),
  /** One line: the agent's last words, or what a reporting job posted. */
  result: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  /** The task's createdBy when the run fired; null on rows from before it was kept. */
  createdBy: Schema.NullOr(Schema.String),
  /** The model an agent run ran on. Older servers omit it. */
  engine: Schema.optional(Schema.NullOr(Schema.String)),
  /** Engines the run left, in order, and why: the file's `engine-fallback` at work. */
  fellBackFrom: Schema.optional(
    Schema.Array(Schema.Struct({ engine: Schema.String, reason: Schema.String })),
  ),
  /** Whether the run did anything; null until judged, and on runs that start no agent. Older servers omit it. */
  outcome: Schema.optional(Schema.NullOr(AutomationRunOutcome)),
  /** The `{key: value}` settings an `action: run` script was handed; absent when it had none. */
  settings: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
});
export type AutomationRun = typeof AutomationRun.Type;

export const AutomationHealth = Schema.Literals(["healthy", "degraded", "paused"]);
export type AutomationHealth = typeof AutomationHealth.Type;

export const AutomationAction = Schema.Literals(["agent", "run", "report"]);
export type AutomationAction = typeof AutomationAction.Type;

/** Failures in a row that pause a task (Open-Inspect's rule). */
export const AUTO_PAUSE_AFTER_FAILURES = 3;
/** Agent runs in a row that found nothing before Z3 asks the owner about the job. */
export const NOOP_STREAK_NOTIFY = 10;
/** The list shows a quiet "found nothing" note from this many in a row. */
export const NOOP_STREAK_SHOW = 3;
/** Runs a list row shows as ticks. */
export const RECENT_RUN_COUNT = 8;

/** A job's periodic summary of its runs (the file's `digest: {every: ...}`). */
export const AutomationDigest = Schema.Struct({
  at: Schema.String,
  runs: Schema.Int,
  failures: Schema.Int,
  /** Runs that found nothing to do. */
  noOps: Schema.Int,
  /** One or two sentences: what the runs changed. */
  changed: Schema.String,
  /** One to three: prompt edits, cadence, new research. */
  suggestions: Schema.Array(Schema.String),
});
export type AutomationDigest = typeof AutomationDigest.Type;

/** A desk's name in a file and in zm, at most 48 characters as zm takes it: `sengi-marketing`. */
export const DESK_SLUG = /^[a-z0-9][a-z0-9-]{0,47}$/;

/** A zm project by its slug, as a file's `scope` and `team` name one: `harbor`. */
export const ZM_PROJECT_SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** What the list needs from a task's file fields. The file itself carries the rest. */
export const AutomationSummary = Schema.Struct({
  taskId: Schema.String,
  title: Schema.String,
  description: Schema.NullOr(Schema.String),
  labels: Schema.Array(Schema.String),
  family: Schema.NullOr(Schema.String),
  /** The file's `desk`: the one desk the job is grouped under. Older servers omit it. */
  desk: Schema.optional(Schema.NullOr(Schema.String)),
  /** `off` keeps the job's runs and findings off its desk. Older servers omit it: on. */
  share: Schema.optional(Schema.Literals(["on", "off"])),
  /** The file's `team`: the zm project that reads the job. Older servers omit it. */
  team: Schema.optional(Schema.NullOr(Schema.String)),
  action: AutomationAction,
  /** The schedule as a person wrote it, such as `daily around 05:00 America/Los_Angeles`. */
  scheduleText: Schema.NullOr(Schema.String),
  target: Schema.NullOr(Schema.String),
  owner: Schema.NullOr(Schema.String),
  health: AutomationHealth,
  failureStreak: Schema.Int,
  /** Judged agent runs in a row that found nothing. Older servers omit it. */
  noopStreak: Schema.optional(Schema.Int),
  /** Set when health paused the task, not a person. */
  autoPausedAt: Schema.NullOr(Schema.String),
  /** While failing: when this run of failures began, so a client alerts once per incident. */
  incidentAt: Schema.NullOr(Schema.String),
  /** The newest digest, when the file asks for them. */
  digest: Schema.NullOr(AutomationDigest),
  /** The thread of the fix agent working on the task now (zm-eakh.16.35). Older servers omit it. */
  fixThreadId: Schema.optional(Schema.NullOr(Schema.String)),
  /** The open Decisions ask that stands for a person meanwhile. Older servers omit it. */
  askId: Schema.optional(Schema.NullOr(Schema.String)),
  /** The `signal` bead this job's red reports to, while it is open (zm-eakh.16.36). */
  reportingTo: Schema.optional(Schema.NullOr(Schema.String)),
  /** A live bead someone works on that holds the job's failure. */
  heldBy: Schema.optional(Schema.NullOr(Schema.String)),
  /** Newest first, at most RECENT_RUN_COUNT. */
  runs: Schema.Array(AutomationRun),
});
export type AutomationSummary = typeof AutomationSummary.Type;

export const ZmAutomationList = Schema.Struct({
  automations: Schema.Array(AutomationSummary),
  /** The server's zone, which a schedule time without one is read in. Older servers omit it. */
  timeZone: Schema.optional(Schema.String),
});
export type ZmAutomationList = typeof ZmAutomationList.Type;

export const ZmCloudDiffSize = Schema.Struct({
  files: Schema.Number,
  added: Schema.Number,
  removed: Schema.Number,
});
export type ZmCloudDiffSize = typeof ZmCloudDiffSize.Type;

/** A run handed to a cloud sandbox (the server's cloud runs ledger), newest first, with its state. */
export const ZmCloudRun = Schema.Struct({
  runId: Schema.String,
  /** claude-cloud, codex-cloud or cursor-cloud. */
  target: Schema.String,
  /** The cloud environment it ran in, null for the target's default one. Older servers omit it. */
  environment: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        name: Schema.String,
        /** The environment's label, or its name once it is removed. */
        label: Schema.String,
      }),
    ),
  ),
  sessionUrl: Schema.String,
  repo: Schema.String,
  launchedAt: Schema.Number,
  /**
   * running, waiting-on-prompt, ready, failed, cancelled, pr-opened, done, or unknown when unread.
   * ready: a target whose result is a diff (Codex cloud) finished with one.
   */
  state: Schema.String,
  /** What the state rests on when the target cannot report it, or why it could not be read. */
  note: Schema.NullOr(Schema.String),
  pullRequest: Schema.NullOr(
    Schema.Struct({ url: Schema.String, state: Schema.String, summary: Schema.String }),
  ),
  /** How big the run's change is, for a target whose result is a diff. Older servers omit it. */
  diff: Schema.optional(Schema.NullOr(ZmCloudDiffSize)),
});
export type ZmCloudRun = typeof ZmCloudRun.Type;

export const ZmCloudRunList = Schema.Struct({ runs: Schema.Array(ZmCloudRun) });

/**
 * The newest ten runs; with `repo` (owner/name) the newest ten of that repo, so a busy server's
 * other repos do not crowd out a composer's own. An older server ignores `repo`.
 */
export const ZmCloudRunsInput = Schema.Struct({ repo: Schema.optional(Schema.String) });
export type ZmCloudRunsInput = typeof ZmCloudRunsInput.Type;

/** One run's state by id, wherever it falls in the list (the composer's status line). */
export const ZmCloudRunStatusInput = Schema.Struct({ runId: Schema.String });
export type ZmCloudRunStatusInput = typeof ZmCloudRunStatusInput.Type;
export type ZmCloudRunList = typeof ZmCloudRunList.Type;

/** A named place cloud runs go (docs/zm/cloud-runs.md); `name` is what files and agents write. */
export const ZmCloudEnvironment = Schema.Struct({
  name: Schema.String,
  label: Schema.String,
  /** The target that launches it, such as claude-cloud. */
  adapter: Schema.String,
  /** The login (a provider instance id) that starts its runs; null is the server's own. */
  login: Schema.NullOr(Schema.String),
  /** The vendor's id for it; null is the login's default environment. */
  environmentId: Schema.NullOr(Schema.String),
});
export type ZmCloudEnvironment = typeof ZmCloudEnvironment.Type;

/**
 * An environment as the list shows it, with the account it was added under compared with the one
 * its login is signed in to now. Absent for an environment added before accounts were recorded,
 * or whose target cannot name an account; older servers omit it.
 */
export const ZmCloudEnvironmentListed = Schema.Struct({
  ...ZmCloudEnvironment.fields,
  account: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        /** A short label a person recognises, such as the account's email. */
        label: Schema.String,
        /** The account signed in now; null when the check could not run. */
        now: Schema.NullOr(Schema.String),
        /** Null when the check could not run: nothing is known either way. */
        matches: Schema.NullOr(Schema.Boolean),
      }),
    ),
  ),
});
export type ZmCloudEnvironmentListed = typeof ZmCloudEnvironmentListed.Type;

export const ZmCloudEnvironmentList = Schema.Struct({
  environments: Schema.Array(ZmCloudEnvironmentListed),
  /** The targets an environment can use, with the logins besides the server's own. */
  adapters: Schema.Array(
    Schema.Struct({
      target: Schema.String,
      /** The product it runs on, such as Codex cloud. Older servers omit it. */
      product: Schema.optional(Schema.String),
      logins: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
      /** Whether the server can read which environment a login picked (Capture). */
      captures: Schema.Boolean,
      /** Whether the server can list a login's environments by name (Discover). */
      discovers: Schema.optional(Schema.Boolean),
      /** The target has no default environment, so an environment needs the vendor's id. */
      needsEnvironmentId: Schema.optional(Schema.Boolean),
    }),
  ),
});
export type ZmCloudEnvironmentList = typeof ZmCloudEnvironmentList.Type;

/**
 * What a person reads when an environment belongs to another Claude account than the one signed
 * in now: both by label, then the two ways out. The server refuses a launch with these words.
 */
export const cloudAccountMismatchWords = (input: {
  readonly environment: string;
  readonly recorded: string;
  readonly now: string;
}) =>
  `${input.environment} belongs to another Claude account (${input.recorded}) than the one Claude Code is signed in to now (${input.now}). Sign Claude Code in to ${input.recorded}, or add an environment for ${input.now} under Automations > Cloud environments.`;

export const ZmCloudEnvironmentRelabelInput = Schema.Struct({
  name: Schema.String,
  label: Schema.String,
});
export type ZmCloudEnvironmentRelabelInput = typeof ZmCloudEnvironmentRelabelInput.Type;

export const ZmCloudEnvironmentCaptureInput = Schema.Struct({
  adapter: Schema.String,
  login: Schema.NullOr(Schema.String),
});
export type ZmCloudEnvironmentCaptureInput = typeof ZmCloudEnvironmentCaptureInput.Type;

/** What a login's `/remote-env` picker offers, for choosing one by name. */
export const ZmCloudEnvironmentDiscovered = Schema.Struct({
  environments: Schema.Array(Schema.Struct({ name: Schema.String, environmentId: Schema.String })),
});
export type ZmCloudEnvironmentDiscovered = typeof ZmCloudEnvironmentDiscovered.Type;

export const ZmCloudEnvironmentCaptured = Schema.Struct({ environmentId: Schema.String });

/**
 * What each login on the server can reach, from the server's last listing of it (Compute). Saved
 * environments are in ZmCloudEnvironmentList; these are what the vendor lists for the account.
 */
export const ZmCloudReach = Schema.Struct({
  logins: Schema.Array(
    Schema.Struct({
      /** claude-cloud or codex-cloud. */
      target: Schema.String,
      /** The provider instance id; null is the server's own login. */
      login: Schema.NullOr(Schema.String),
      label: Schema.String,
      /** When the last listing finished (epoch ms); null before the first. */
      checkedAt: Schema.NullOr(Schema.Number),
      checking: Schema.Boolean,
      /** Why the last listing failed; `environments` are then empty, since none is known. */
      error: Schema.NullOr(Schema.String),
      environments: Schema.Array(
        Schema.Struct({ name: Schema.String, environmentId: Schema.String }),
      ),
    }),
  ),
});
export type ZmCloudReach = typeof ZmCloudReach.Type;

export const ZmCloudEnvironmentRemoveInput = Schema.Struct({ name: Schema.String });
export type ZmCloudEnvironmentRemoveInput = typeof ZmCloudEnvironmentRemoveInput.Type;

/** Starts a cloud run from a project's checkout. */
export const ZmCloudRunLaunchInput = Schema.Struct({
  projectId: Schema.String,
  prompt: Schema.String.check(Schema.isMinLength(1)),
  /** A built-in target or a cloud environment's name. */
  environment: Schema.String,
});
export type ZmCloudRunLaunchInput = typeof ZmCloudRunLaunchInput.Type;

export const ZmCloudRunLaunched = Schema.Struct({
  runId: Schema.String,
  sessionUrl: Schema.String,
  /** What the target said about the launch, such as which commit it starts from. */
  notice: Schema.NullOr(Schema.String),
});
export type ZmCloudRunLaunched = typeof ZmCloudRunLaunched.Type;

/** One more message to a run's session; the reply is read on the session's page. */
export const ZmCloudRunSendInput = Schema.Struct({
  runId: Schema.String,
  message: Schema.String.check(Schema.isMinLength(1)),
});
export type ZmCloudRunSendInput = typeof ZmCloudRunSendInput.Type;

export const ZmCloudRunSent = Schema.Struct({
  runId: Schema.String,
  sessionUrl: Schema.String,
  /** Says the message was queued and where its reply is read. */
  note: Schema.String,
});
export type ZmCloudRunSent = typeof ZmCloudRunSent.Type;

/** The run's change, read on demand (Show the diff), for a target whose result is a diff. */
export const ZmCloudRunDiffInput = Schema.Struct({ runId: Schema.String });
export type ZmCloudRunDiffInput = typeof ZmCloudRunDiffInput.Type;

export const ZmCloudRunDiff = Schema.Struct({
  runId: Schema.String,
  sessionUrl: Schema.String,
  /** A unified diff, cut with a note when it is very long. */
  diff: Schema.String,
});
export type ZmCloudRunDiff = typeof ZmCloudRunDiff.Type;

const CLOUD_RUN_STATES: Readonly<Record<string, string>> = {
  running: "Running",
  "waiting-on-prompt": "Waiting on a prompt",
  ready: "Ready",
  failed: "Failed",
  cancelled: "Cancelled",
  "pr-opened": "Pull request open",
  done: "Done",
  unknown: "Could not read",
};

/** States after which a run changes no more, so a reader can stop asking. */
export const isSettledCloudRunState = (state: string) =>
  state === "done" || state === "ready" || state === "failed" || state === "cancelled";

/** A cloud run's state as a person reads it; a state a newer server adds shows as it is. */
export const cloudRunStateLabel = (state: string) => CLOUD_RUN_STATES[state] ?? state;

/**
 * A failed message to a cloud session in plain words. The server answers in Claude Code's own
 * words (a session that is archived or gone, say); the cases a person can act on are named and
 * anything else is shown as said.
 */
export function cloudRunSendFailureWords(message: string, interrupted = false): string {
  if (interrupted) {
    return "The connection dropped before the server answered, so the message may have gone. Check the session on claude.ai before sending it again.";
  }
  if (/not logged in|run \/login|invalid api key|please log ?in/i.test(message)) {
    return "Claude Code isn't signed in on this server. Sign in to Claude Code there, then send again.";
  }
  return message;
}

const CLOUD_PRODUCTS: Readonly<Record<string, string>> = {
  "claude-cloud": "Claude cloud",
  "codex-cloud": "Codex cloud",
  "cursor-cloud": "Cursor cloud",
};

/** What precedes the vendor CLI's screen, quoted in a failed environment listing's message. */
export const CLOUD_SCREEN_MARKER = "The screen's last lines:\n";

/** The pattern a cloud environment's name must match (the server refuses any other). */
export const CLOUD_ENVIRONMENT_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** What a name may be, in words. */
export const CLOUD_ENVIRONMENT_NAME_RULE =
  "A name is up to 40 lowercase letters, digits and dashes, starting with a letter or digit.";

/** A name (the slug a file or agent writes) made from a picked environment's own name. */
export const cloudEnvironmentSlug = (label: string) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");

/** A failed listing as the form shows it: a message on its own, or the screen to fold away. */
export const cloudListingFailure = (message: string) => {
  const at = message.indexOf(CLOUD_SCREEN_MARKER);
  if (at === -1) return { reason: message.trim(), screen: null };
  const screen = message
    .slice(at + CLOUD_SCREEN_MARKER.length)
    .split("\n")
    // Rule lines (runs of box-drawing characters) carry nothing and run off a panel.
    .filter((line) => !/^[\s\u2500-\u259f]*$/u.test(line) || line.trim() === "")
    .join("\n")
    .trim();
  return { reason: message.slice(0, at).trim(), screen: screen === "" ? null : screen };
};

/** The product a target runs on, as words on screen name it. */
export const cloudProductLabel = (target: string) => CLOUD_PRODUCTS[target] ?? target;

/** How big a run's change is, in words: "+12 −3 in 2 files", or "No changes". */
export const cloudDiffSizeLabel = (diff: ZmCloudDiffSize) =>
  diff.files === 0 && diff.added === 0 && diff.removed === 0
    ? "No changes"
    : `+${diff.added} −${diff.removed} in ${diff.files} ${diff.files === 1 ? "file" : "files"}`;

export const ZmAutomationRunsInput = Schema.Struct({
  taskId: Schema.String,
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
});
export type ZmAutomationRunsInput = typeof ZmAutomationRunsInput.Type;

export const ZmAutomationRuns = Schema.Struct({
  runs: Schema.Array(AutomationRun),
});
export type ZmAutomationRuns = typeof ZmAutomationRuns.Type;

export const ZmAutomationFileInput = Schema.Struct({ taskId: Schema.String });
export type ZmAutomationFileInput = typeof ZmAutomationFileInput.Type;

/** The task as a Markdown file with YAML frontmatter (gh aw field names). */
export const ZmAutomationFile = Schema.Struct({ taskId: Schema.String, text: Schema.String });
export type ZmAutomationFile = typeof ZmAutomationFile.Type;

export const ZmAutomationFilePutInput = Schema.Struct({
  /** Omit to create a task. */
  taskId: Schema.optional(Schema.String),
  text: Schema.String,
  /**
   * The webhook signing secret for the file's `on.webhook.signature` (a preset's included). It is
   * stored with the task, never in the file. Omit to keep the stored one.
   */
  secret: Schema.optional(Schema.String),
});
export type ZmAutomationFilePutInput = typeof ZmAutomationFilePutInput.Type;

/** A job's place in the publish plan: this machine, a zm project's records, or held back. */
export const AutomationPublishState = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("local") }),
  /** Names a listed project and has no record yet: the next pass publishes it. */
  Schema.Struct({ kind: Schema.Literal("publishing"), project: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("published"), project: Schema.String }),
  /** Has a record but its `team` is cleared or unlisted: the next pass takes it off `project`. */
  Schema.Struct({ kind: Schema.Literal("unpublishing"), project: Schema.String }),
  /** Has a record in `from` but its `team` names listed `to`: the next pass moves it. */
  Schema.Struct({ kind: Schema.Literal("moving"), from: Schema.String, to: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("kept"), reason: Schema.String }),
]);
export type AutomationPublishState = typeof AutomationPublishState.Type;

export const AutomationPublishItem = Schema.Struct({
  taskId: Schema.String,
  title: Schema.String,
  /** A turned-off or finished job is listed and never suggested. */
  status: Schema.Literals(["active", "disabled", "finished"]),
  state: AutomationPublishState,
  /** The file's `team`. */
  team: Schema.NullOr(Schema.String),
  /** The zm project the job's own project folder belongs to, if any. */
  suggested: Schema.NullOr(Schema.String),
  /** The file's `share`: whether a reader also sees each run's one-line result. An older server leaves it out. */
  share: Schema.optional(Schema.Literals(["on", "off"])),
  why: Schema.String,
  /** What a reader of the target project sees whatever `share` says, one plain line each; empty with no target. */
  exposed: Schema.Array(Schema.String),
});
export type AutomationPublishItem = typeof AutomationPublishItem.Type;

export const AutomationPublishReaders = Schema.Struct({
  project: Schema.String,
  /** The project's owners and admins; null when zm could not say. */
  names: Schema.NullOr(Schema.Array(Schema.String)),
});

export const ZmAutomationPublishPlanInput = Schema.Struct({
  taskIds: Schema.optional(Schema.Array(Schema.String)),
});
export type ZmAutomationPublishPlanInput = typeof ZmAutomationPublishPlanInput.Type;

export const ZmAutomationPublishPlan = Schema.Struct({
  items: Schema.Array(AutomationPublishItem),
  readers: Schema.Array(AutomationPublishReaders),
  /** The projects this server publishes into now, and the brick's file's list (null: no file). */
  runningProjects: Schema.Array(Schema.String),
  fileProjects: Schema.NullOr(Schema.Array(Schema.String)),
  /** The file exists but cannot be read, so the server keeps the store in Z3. */
  fileUnreadable: Schema.Boolean,
  /** `Z3_AUTOMATION_PROJECTS` is set, so it wins over the file. */
  envWins: Schema.Boolean,
  /** The store mode saved for the next start (null: none saved), and whether `Z3_AUTOMATION_STORE` wins over it. */
  storeFile: Schema.optional(Schema.NullOr(Schema.Literals(["zm", "z3"]))),
  storeEnvWins: Schema.optional(Schema.Boolean),
});
export type ZmAutomationPublishPlan = typeof ZmAutomationPublishPlan.Type;

/** `team: null` takes the jobs back to this machine. `share` is set with it when given, else kept. */
export const ZmAutomationTeamSetInput = Schema.Struct({
  taskIds: Schema.Array(Schema.String).check(Schema.isMinLength(1)),
  team: Schema.NullOr(Schema.String),
  share: Schema.optional(Schema.Literals(["on", "off"])),
});
export type ZmAutomationTeamSetInput = typeof ZmAutomationTeamSetInput.Type;

export const ZmAutomationTeamSetResult = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      taskId: Schema.String,
      ok: Schema.Boolean,
      /** Why this job was not changed. */
      error: Schema.optional(Schema.String),
    }),
  ),
});
export type ZmAutomationTeamSetResult = typeof ZmAutomationTeamSetResult.Type;

export const ZmAutomationProjectsSetInput = Schema.Struct({
  add: Schema.optional(Schema.Array(Schema.String)),
  remove: Schema.optional(Schema.Array(Schema.String)),
});
export type ZmAutomationProjectsSetInput = typeof ZmAutomationProjectsSetInput.Type;

export const ZmAutomationProjectsSetResult = Schema.Struct({
  /** The list now in the file, which a server that claims homes applies at once. */
  projects: Schema.Array(Schema.String),
  runningProjects: Schema.Array(Schema.String),
  /** The list changed but this server claims no home (`z3`, nothing listed at start): a restart applies it. */
  restartNeeded: Schema.Boolean,
  /** Set when the new list is empty, which takes every published job off zm. */
  warning: Schema.optional(Schema.String),
});
export type ZmAutomationProjectsSetResult = typeof ZmAutomationProjectsSetResult.Type;

export const AutomationStoreMode = Schema.Literals(["zm", "z3"]);
export type AutomationStoreMode = typeof AutomationStoreMode.Type;

export const ZmAutomationStoreSetInput = Schema.Struct({ mode: AutomationStoreMode });
export type ZmAutomationStoreSetInput = typeof ZmAutomationStoreSetInput.Type;

export const ZmAutomationStoreSetResult = Schema.Struct({
  /** The mode now saved in the brick's file. */
  mode: AutomationStoreMode,
  /** The mode this server runs in until it restarts. */
  runningMode: AutomationStoreMode,
  /** `Z3_AUTOMATION_STORE` is set, so it wins over the file at start. */
  envWins: Schema.Boolean,
  /** Always true: the running server never changes its mode, and a person restarts it. */
  restartNeeded: Schema.Boolean,
});
export type ZmAutomationStoreSetResult = typeof ZmAutomationStoreSetResult.Type;

/** The task's one-line summary in plain words (the file's `description`); null clears it. */
export const ZmAutomationDescribeInput = Schema.Struct({
  taskId: Schema.String,
  description: Schema.NullOr(Schema.String),
});
export type ZmAutomationDescribeInput = typeof ZmAutomationDescribeInput.Type;
