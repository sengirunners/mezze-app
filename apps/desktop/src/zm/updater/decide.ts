import {
  type BrandIdentity,
  pinnedIdentitySettings,
  resolveIdentity,
} from "@t3tools/zm-brand/identity";

/** Builds embed a 12-character commit; the source clone knows the full one. */
export const shortCommit = (commit: string) => commit.trim().slice(0, 12).toLowerCase();

const sameCommit = (a: string | null, b: string | null) =>
  a !== null && b !== null && a.length >= 7 && b.length >= 7 && shortCommit(a) === shortCommit(b);

/** A commit whose update failed to build or install, how often, and why the last time. */
export interface UpdateFailure {
  readonly commit: string;
  readonly attempts: number;
  readonly lastAt: number;
  readonly reason: string;
}

/** Automatic checks try a failing commit this often in all, waiting longer after each failure. */
export const MAX_ATTEMPTS = 3;
const FIRST_RETRY_AFTER_MS = 6 * 60 * 60 * 1000;

/** How long an automatic check waits after the `attempts`th failure of a commit. */
export const retryDelay = (attempts: number) =>
  FIRST_RETRY_AFTER_MS * 2 ** Math.max(0, attempts - 1);

export type UpdateDecision = "up-to-date" | "ready" | "build" | "wait" | "stopped";

/**
 * What a check does with fork main's head. `remoteIsAncestorOfCurrent` covers a build made from a
 * branch ahead of main: main has nothing newer for it. A commit that failed is retried with
 * backoff up to MAX_ATTEMPTS times by automatic checks; a check the user asks for always tries.
 */
export function decideUpdate(input: {
  readonly current: string | null;
  readonly remote: string;
  readonly staged: string | null;
  readonly failure: UpdateFailure | null;
  readonly remoteIsAncestorOfCurrent: boolean;
  readonly manual: boolean;
  readonly now: number;
}): UpdateDecision {
  if (sameCommit(input.current, input.remote) || input.remoteIsAncestorOfCurrent) {
    return "up-to-date";
  }
  if (sameCommit(input.staged, input.remote)) return "ready";
  const failure = input.failure;
  if (!input.manual && failure !== null && sameCommit(failure.commit, input.remote)) {
    if (failure.attempts >= MAX_ATTEMPTS) return "stopped";
    if (input.now - failure.lastAt < retryDelay(failure.attempts)) return "wait";
  }
  return "build";
}

/** The record after `commit` failed again (or for the first time). */
export function recordFailure(
  previous: UpdateFailure | null,
  failure: { readonly commit: string; readonly reason: string; readonly now: number },
): UpdateFailure {
  return {
    commit: shortCommit(failure.commit),
    attempts:
      previous !== null && sameCommit(previous.commit, failure.commit) ? previous.attempts + 1 : 1,
    lastAt: failure.now,
    reason: failure.reason,
  };
}

/** `<pid> <process start time>`: a pid alone could be another process after a reboot. */
export const buildPidRecord = (pid: number, startedAt: string) => `${pid} ${startedAt}`;

/**
 * Whether the build recorded in build.pid still runs. `startOf` gives the start time of a pid, or
 * null when no process has it. A bare pid, from an updater before the start time was kept, counts
 * only while a build or fetch script runs under it.
 */
export function isRecordedBuildRunning(
  record: string | null,
  startOf: (pid: number) => string | null,
  commandOf: (pid: number) => string | null,
): boolean {
  const match = record === null ? null : /^(\d+)(?: (.+))?$/.exec(record.trim());
  if (match === null) return false;
  const pid = Number(match[1]);
  const started = startOf(pid);
  if (started === null) return false;
  if (match[2] !== undefined) return started === match[2];
  const command = commandOf(pid) ?? "";
  return command.includes("build.sh") || command.includes("fetch.sh");
}

/** The `.app` bundle holding the running executable, or null outside one. */
export function bundleOfExecutable(exePath: string): string | null {
  const match = /^(.+?\.app)\/Contents\/MacOS\/[^/]+$/.exec(exePath);
  return match?.[1] ?? null;
}

/** Where a missing updater clone comes from. Throws, naming the setting, when nothing says. */
export function cloneSource(repository: string | undefined, configPath: string): string {
  if (repository !== undefined) return repository;
  throw new Error(
    `This app has no copy of its source to update from, and ${configPath} names no "repository". Set it to the git URL of the app's source.`,
  );
}

/** A zm lease the build holds, so it waits for other heavy builds on this machine. */
export interface BuildLease {
  readonly key: string;
  readonly project?: string | undefined;
}

/** `<home>/updater/config.json`: this machine's own, never written by the app. */
interface UpdaterConfig {
  readonly repository?: string;
  readonly buildLease?: BuildLease;
}

const nonEmpty = (value: unknown) => typeof value === "string" && value.trim() !== "";

/** Reads config.json (`null`: no file). Throws, naming the problem, rather than ignore a mistake. */
export function parseConfig(text: string | null, path: string): UpdaterConfig {
  if (text === null) return {};
  const fail = (problem: string): never => {
    throw new Error(`${path} ${problem}; fix or remove it.`);
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail("is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return fail("is not a JSON object");
  }
  const { repository, buildLease, ...rest } = parsed as Record<string, unknown>;
  const unknown = Object.keys(rest);
  if (unknown.length > 0)
    fail(`has unknown keys ${unknown.join(", ")} (known: repository, buildLease)`);
  if (repository !== undefined && !nonEmpty(repository))
    fail(`has a "repository" that is not a URL`);
  const source = nonEmpty(repository) ? { repository: String(repository).trim() } : {};
  if (buildLease === undefined) return source;
  if (typeof buildLease !== "object" || buildLease === null || Array.isArray(buildLease)) {
    return fail(`has a "buildLease" that is not { "key": ..., "project": ... }`);
  }
  const { key, project, ...leaseRest } = buildLease as Record<string, unknown>;
  if (!nonEmpty(key) || Object.keys(leaseRest).length > 0) {
    return fail(`has a "buildLease" that is not { "key": ..., "project": ... }`);
  }
  if (project !== undefined && !nonEmpty(project)) fail(`has an empty "buildLease.project"`);
  return {
    ...source,
    buildLease: {
      key: String(key).trim(),
      ...(nonEmpty(project) && { project: String(project).trim() }),
    },
  };
}

/**
 * The settings of a build this updater makes: the running app's own identity, so the update is
 * the same app (name, bundle id, keychain item, folders, command) whatever the source's defaults
 * are now. Throws, so nothing is built, when the app carries no usable identity.
 */
export function updateBuildEnv(input: {
  readonly identity: BrandIdentity | null;
  readonly lease: BuildLease | null;
}): Record<string, string> {
  if (input.identity === null) {
    throw new Error(
      "This app does not record the identity it was built with, so an update could not keep its name, data and saved connections. Nothing was built.",
    );
  }
  const settings = pinnedIdentitySettings(input.identity);
  resolveIdentity(settings, null);
  return {
    ...settings,
    ...(input.lease && { Z3_UPDATER_BUILD_LEASE: input.lease.key }),
    ...(input.lease?.project && { Z3_UPDATER_BUILD_LEASE_PROJECT: input.lease.project }),
  };
}

const shellWord = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;

/** `build-env.sh`, which build.sh sources after the login shell's own startup files. */
export const renderBuildEnv = (env: Record<string, string>) =>
  Object.entries(env)
    .map(([key, value]) => `export ${key}=${shellWord(value)}\n`)
    .join("");
