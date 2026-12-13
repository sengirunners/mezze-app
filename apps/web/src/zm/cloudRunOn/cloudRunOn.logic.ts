import type { EnvironmentId } from "@t3tools/contracts";
import {
  cloudDiffSizeLabel,
  cloudProductLabel,
  cloudRunStateLabel,
  isSettledCloudRunState,
  type ZmCloudEnvironmentList,
  type ZmCloudRun,
} from "@t3tools/zm-client/automations";

/** The targets the composer can start a run on, in the order their Run on groups show. */
const RUN_ON_TARGETS = ["claude-cloud", "codex-cloud"] as const;
const isRunOnTarget = (target: string) =>
  (RUN_ON_TARGETS as ReadonlyArray<string>).includes(target);

/** One row of the Run on menu's cloud groups, one group per product. */
export interface CloudRunOption {
  /** The environment's name: what the launch RPC takes. */
  readonly name: string;
  readonly label: string;
  /** The target that runs it, such as codex-cloud. */
  readonly target: string;
}

const CLOUD_PREFIX = "zm-cloud:";
/** The group's last row; a name never has a colon, so it cannot collide with one. */
export const ADD_CLOUD_ENVIRONMENT_VALUE = "zm-cloud-action:add";

export const cloudRunValue = (name: string) => `${CLOUD_PREFIX}${name}`;

export function parseCloudRunValue(value: string | null | undefined): string | null {
  return value?.startsWith(CLOUD_PREFIX) ? value.slice(CLOUD_PREFIX.length) : null;
}

/**
 * The cloud rows for a server's environment list, Claude cloud's then Codex cloud's. A row names
 * its account only when its product's environments use more than one login, since then the
 * label alone can be ambiguous.
 */
export function cloudRunOptions(list: ZmCloudEnvironmentList | null): CloudRunOption[] {
  if (list === null) return [];
  return RUN_ON_TARGETS.flatMap((target) => {
    const environments = list.environments.filter((environment) => environment.adapter === target);
    const logins = list.adapters.find((adapter) => adapter.target === target)?.logins ?? [];
    const accounts = new Set(environments.map((environment) => environment.login));
    return environments.map((environment) => {
      const account =
        accounts.size > 1
          ? (logins.find((login) => login.id === environment.login)?.label ??
            (environment.login === null ? "this server's login" : environment.login))
          : null;
      const label = account === null ? environment.label : `${environment.label} (${account})`;
      return {
        name: environment.name,
        // Sending still asks the server, which refuses with both accounts named.
        label: environment.account?.matches === false ? `${label} (other Claude account)` : label,
        target,
      };
    });
  });
}

export interface CloudRunComposerContent {
  readonly images: number;
  readonly files: number;
  readonly terminalContexts: number;
  readonly previewAnnotations: number;
  readonly reviewComments: number;
  readonly threadContexts: number;
  readonly environmentContexts: number;
  readonly replying: boolean;
}

/**
 * Why this composer cannot go to a cloud run, in words, or null when it can. The brief is the
 * prompt's text alone: the sandbox cannot read this machine's files, terminals, threads or
 * screenshots, so anything else attached would be dropped.
 */
export function cloudRunRefusal(input: {
  readonly content: CloudRunComposerContent;
  readonly isGitRepo: boolean;
  readonly listed: boolean;
  readonly target: string;
}): { readonly title: string; readonly description: string } | null {
  const product = cloudProductLabel(input.target);
  if (!input.listed) {
    return {
      title: "That cloud environment is gone",
      description: "It was removed from this server. Choose another under Run on.",
    };
  }
  if (!input.isGitRepo) {
    return {
      title: `${product} needs a Git checkout`,
      description:
        "A cloud run starts from this project's repository on GitHub. This project has no Git checkout.",
    };
  }
  const { content } = input;
  const attached = [
    content.images > 0 ? "images" : null,
    content.files > 0 ? "files" : null,
    content.terminalContexts > 0 ? "terminal output" : null,
    content.previewAnnotations > 0 ? "preview notes" : null,
    content.reviewComments > 0 ? "review comments" : null,
    content.threadContexts > 0 ? "other threads" : null,
    content.environmentContexts > 0 ? "machine context" : null,
    content.replying ? "a reply" : null,
  ].filter((entry) => entry !== null);
  if (attached.length === 0) return null;
  return {
    title: `${product} takes text only`,
    description: `The cloud session can't see the ${attached.join(", ")} attached here. Remove them, or put what matters in the text, then send again.`,
  };
}

const CONNECT_GITHUB =
  "Run /web-setup in Claude Code on this server to connect it with your GitHub CLI login, or connect on the web at https://claude.ai/connect-github.";

/** Claude Code's own sentence saying how to connect GitHub, when its output carries one. */
function connectGithubInstruction(message: string): string {
  const said = /Run \/web-setup[^\n]*?connect-github[^\s'"`)]*/i.exec(message)?.[0];
  return said === undefined ? CONNECT_GITHUB : `${said.replace(/[.,;:]+$/, "")}.`;
}

/**
 * A failed launch in plain words. The server answers in its own words or Claude Code's, so
 * the cases a person can act on are named; anything else is shown as the server said it.
 */
export function cloudLaunchFailureWords(message: string): string {
  if (/codex login|not signed in\. please run/i.test(message)) {
    return "Codex isn't signed in to a ChatGPT account on this server. Run codex login there, then send again.";
  }
  if (/environment '[^']*' not found|no cloud environments are available/i.test(message)) {
    return "The ChatGPT account this environment uses has no Codex cloud environment with that id. Check the id under Automations > Cloud environments, then send again.";
  }
  if (/needs a terminal/i.test(message)) {
    return "This server can't open a terminal, and Claude Code needs one to start a cloud session.";
  }
  if (/not been told to trust/i.test(message)) {
    return "Claude Code doesn't trust this project's folder yet. Run claude in that folder once and accept, then send again.";
  }
  if (/No cloud environment named/i.test(message)) {
    return "That cloud environment was removed. Choose another under Run on.";
  }
  if (/not logged in|run \/login|invalid api key|please log ?in/i.test(message)) {
    return "Claude Code isn't signed in on this server. Sign in to Claude Code there, then send again.";
  }
  // Without GitHub access Claude Code uploads the checkout instead, which is capped at 100 MB,
  // so the remedy for both is connecting GitHub to the Claude account.
  const tooBig = /100 ?MB|too (?:large|big) to upload/i.test(message);
  if (/GitHub (?:is ?n['’]?t|is not|not) connected|connect-github|\/web-setup/i.test(message)) {
    const upload = tooBig
      ? ", and this checkout is too big to upload instead (100 MB at most)"
      : "";
    return `GitHub isn't connected to the Claude account on this server${upload}. ${connectGithubInstruction(message)} Then send again.`;
  }
  if (tooBig) {
    return `Claude can't reach this repository on GitHub, and the checkout is too big to upload instead (100 MB at most). ${CONNECT_GITHUB} Then send again.`;
  }
  if (/checkout of a GitHub repo/i.test(message)) {
    return "This project's checkout isn't a GitHub repository, so the run has nowhere to open its pull request.";
  }
  return message;
}

/** A launch made from this composer: starting, started (with its run) or failed. */
export type CloudRunLaunch = {
  readonly key: string;
  /** The server that launched it, which is the one that can read it back. */
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  /** The target that runs it, such as codex-cloud. */
  readonly target: string;
} & (
  | { readonly phase: "starting" }
  | {
      readonly phase: "started";
      readonly runId: string;
      readonly sessionUrl: string;
      /** A run restored from the server's list, which already shows where it ended. */
      readonly known?: ZmCloudRun;
    }
  | {
      readonly phase: "failed";
      readonly reason: string;
      /** The brief, kept when the composer held new text so it could not go back by itself. */
      readonly prompt: string | null;
    }
);

export type StartedCloudRunLaunch = Extract<CloudRunLaunch, { readonly phase: "started" }>;

export interface CloudRunStatusLine {
  readonly title: string;
  readonly sessionUrl: string | null;
  readonly pullRequestUrl: string | null;
  readonly detail: string | null;
  /** The run's change can be read (Show the diff): a finished Codex cloud run that has one. */
  readonly hasDiff: boolean;
}

/**
 * The status line for a launch, from the run's own status once read. A run its server cannot
 * read says so rather than counting as running.
 */
export function cloudRunStatusLine(
  launch: CloudRunLaunch,
  run: ZmCloudRun | undefined,
  readError: string | null = null,
): CloudRunStatusLine {
  const head = `${cloudProductLabel(launch.target)} · ${launch.environmentLabel}`;
  const none = { sessionUrl: null, pullRequestUrl: null, hasDiff: false };
  if (launch.phase === "starting") {
    return { ...none, title: `${head} · Starting`, detail: null };
  }
  if (launch.phase === "failed") {
    return { ...none, title: `${head} · Not started`, detail: launch.reason };
  }
  const state = run?.state ?? (readError === null ? "running" : "unknown");
  // A running task reports no change yet; "No changes" is only said of one that finished.
  const diff = run?.diff != null && (run.diff.files > 0 || state === "ready") ? run.diff : null;
  return {
    title: `${head} · ${cloudRunStateLabel(state)}`,
    sessionUrl: launch.sessionUrl,
    pullRequestUrl: run?.pullRequest?.url ?? null,
    detail: readError ?? (diff === null ? null : cloudDiffSizeLabel(diff)),
    hasDiff: state === "ready" && diff !== null && diff.files > 0,
  };
}

/**
 * A reason Send is off that belongs to a machine's thread (several models with none picked, a
 * permission ceiling, a provider, attachments, a rewind or feedback upload, a worktree). A cloud
 * run starts no thread and hides the controls that would clear these, so it is never held by them.
 */
export const machineOnlySendBlock = (cloudChosen: boolean, reason: string | null): string | null =>
  cloudChosen ? null : reason;

/** A project's repo as the cloud runs ledger names it, owner/name, or null without a GitHub one. */
export function cloudRunRepo(
  identity:
    | {
        readonly provider?: string | undefined;
        readonly owner?: string | undefined;
        readonly name?: string | undefined;
      }
    | null
    | undefined,
): string | null {
  return identity?.provider === "github" && identity.owner && identity.name
    ? `${identity.owner}/${identity.name}`
    : null;
}

const HOUR_MS = 60 * 60_000;
/** Runs older than this are not restored into a composer; Automations > Cloud runs keeps them. */
const RESTORE_WINDOW_MS = 24 * HOUR_MS;

/**
 * The status lines a reload would otherwise lose: this project's recent runs on this server,
 * oldest first, skipping runs the composer already shows or the person hid. The list names a
 * run's repo as owner/name; a project with none has no way to say which runs are its own.
 */
export function restoredCloudRunLaunches(input: {
  readonly runs: ReadonlyArray<ZmCloudRun> | null | undefined;
  readonly repo: string | null;
  readonly environmentId: EnvironmentId;
  readonly now: number;
  readonly shown: ReadonlySet<string>;
}): StartedCloudRunLaunch[] {
  const { repo } = input;
  if (repo === null || input.runs == null) return [];
  const wanted = repo.toLowerCase();
  return input.runs
    .filter(
      (run) =>
        isRunOnTarget(run.target) &&
        run.repo.toLowerCase() === wanted &&
        input.now - run.launchedAt <= RESTORE_WINDOW_MS &&
        !input.shown.has(run.runId),
    )
    .toSorted((a, b) => a.launchedAt - b.launchedAt)
    .map((run) => ({
      key: `run:${run.runId}`,
      environmentId: input.environmentId,
      environmentLabel: run.environment?.label ?? "default environment",
      target: run.target,
      phase: "started" as const,
      runId: run.runId,
      sessionUrl: run.sessionUrl,
      known: run,
    }));
}

/** A restored run that already ended needs no status read of its own. */
export const needsStatusRead = (launch: StartedCloudRunLaunch): boolean =>
  !(launch.known !== undefined && isSettledCloudRunState(launch.known.state));

const FAST_POLL_MS = 60_000;
const SLOW_POLL_MS = 10 * 60_000;

/**
 * How long to wait before asking again. Each read asks GitHub about the run's pull request (or
 * Codex about its task), and
 * a run launched over an hour ago that has not settled (typically a pull request waiting on a
 * person) is not going to change by the minute: ask every ten minutes then, not every minute.
 */
export function cloudRunPollIntervalMs(run: ZmCloudRun | undefined, now: number): number {
  return run !== undefined && !isSettledCloudRunState(run.state) && now - run.launchedAt > HOUR_MS
    ? SLOW_POLL_MS
    : FAST_POLL_MS;
}
