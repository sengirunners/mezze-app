// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- git, a login-shell build and a detached swap for one local app, outside any Effect runtime.
// Interim Z3 updater until builds are Developer ID signed (bd zm-4xd5): its own clone of fork
// main, a local build of each new head with this app's own identity, and a swap on restart that
// rolls back a build that never draws its window. Nothing installs without the user pressing Restart.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Electron from "electron";
import { compiledIdentity, Z3 } from "@t3tools/zm-brand";

import { type Z3UpdaterPhase, type Z3UpdaterState, Z3_UPDATER_STATE_CHANNEL } from "./channels.ts";
import {
  buildPidRecord,
  bundleOfExecutable,
  cloneSource,
  decideUpdate,
  isRecordedBuildRunning,
  MAX_ATTEMPTS,
  parseConfig,
  recordFailure,
  renderBuildEnv,
  retryDelay,
  shortCommit,
  updateBuildEnv,
  type UpdateFailure,
} from "./decide.ts";
import { markZ3Restart } from "../restore/marker.ts";
import {
  githubSlug,
  NIGHTLY_MANIFEST,
  type NightlyManifest,
  nightlyTags,
  runningIsCurrent,
  sameIdentity,
} from "./release.ts";
import { isSwapRunning, settleDeadSwap } from "./recover.ts";
import { BUILD_SCRIPT, FETCH_SCRIPT, SWAP_SCRIPT, VERIFY_SCRIPT } from "./scripts.ts";
import { NIGHTLY_SIGNATURE, pickSignedNightly } from "./signature.ts";

/** The branch a source build builds, by its full name: never a tag or a branch that only looks like it. */
const MAIN_REF = "refs/remotes/origin/main";
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const FIRST_CHECK_AFTER_MS = 2 * 60 * 1000;

interface Settings {
  readonly auto: boolean;
  readonly lastCheckAt: number | null;
}

const updaterDir = () =>
  NodePath.join(
    process.env.T3CODE_HOME ?? NodePath.join(NodeOS.homedir(), Z3.homeDirName),
    "updater",
  );
const file = (name: string) => NodePath.join(updaterDir(), name);

const readText = (path: string): string | null => {
  try {
    return NodeFS.readFileSync(path, "utf8").trim();
  } catch {
    return null;
  }
};

const readJson = (name: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(NodeFS.readFileSync(file(name), "utf8"));
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const readSettings = (): Settings => {
  const parsed = readJson("settings.json");
  return {
    auto: parsed?.auto !== false,
    lastCheckAt: typeof parsed?.lastCheckAt === "number" ? parsed.lastCheckAt : null,
  };
};

/** `repository` is where a missing clone comes from; `buildLease` a zm lease each build holds. */
const readConfig = () => parseConfig(readText(file("config.json")), file("config.json"));

const readFailure = (): UpdateFailure | null => {
  const parsed = readJson("failure.json");
  return typeof parsed?.commit === "string" &&
    typeof parsed.attempts === "number" &&
    typeof parsed.lastAt === "number"
    ? {
        commit: parsed.commit,
        attempts: parsed.attempts,
        lastAt: parsed.lastAt,
        reason: typeof parsed.reason === "string" ? parsed.reason : "unknown",
      }
    : null;
};

const noteFailure = (commit: string, reason: string) => {
  NodeFS.mkdirSync(updaterDir(), { recursive: true });
  const next = recordFailure(readFailure(), { commit, reason, now: Date.now() });
  NodeFS.writeFileSync(file("failure.json"), JSON.stringify(next));
};

const writeSettings = (settings: Settings) => {
  NodeFS.mkdirSync(updaterDir(), { recursive: true });
  NodeFS.writeFileSync(file("settings.json"), JSON.stringify(settings));
};

/** The commit this app was built from, as the build recorded it (the full hash, from a current build). */
const readEmbeddedCommitAsBuilt = (): string | null => {
  try {
    const raw = NodeFS.readFileSync(
      NodePath.join(Electron.app.getAppPath(), "package.json"),
      "utf8",
    );
    const commit = (JSON.parse(raw) as { t3codeCommitHash?: unknown }).t3codeCommitHash;
    return typeof commit === "string" && /^[0-9a-f]{7,40}$/i.test(commit)
      ? commit.toLowerCase()
      : null;
  } catch {
    return null;
  }
};

const readEmbeddedCommit = (): string | null => {
  const commit = readEmbeddedCommitAsBuilt();
  return commit === null ? null : shortCommit(commit);
};

/** The repository the build records for nightly releases (`Z3_UPDATE_REPOSITORY`), if any. */
const readEmbeddedRepository = (): string | null => {
  try {
    const raw = NodeFS.readFileSync(
      NodePath.join(Electron.app.getAppPath(), "package.json"),
      "utf8",
    );
    return githubSlug(
      `https://github.com/${(JSON.parse(raw) as { z3UpdateRepository?: unknown }).z3UpdateRepository}`,
    );
  } catch {
    return null;
  }
};

const git = (args: ReadonlyArray<string>, cwd?: string) =>
  new Promise<{ ok: boolean; out: string }>((resolve) => {
    NodeChildProcess.execFile(
      "git",
      args,
      { cwd, env: childEnv(), timeout: 5 * 60 * 1000 },
      (error, stdout, stderr) =>
        resolve({ ok: error === null, out: (error === null ? stdout : stderr || stdout).trim() }),
    );
  });

/** `gh` as the person who runs Z3: a login shell finds it and its sign-in, as for a build. */
const gh = (args: ReadonlyArray<string>) =>
  new Promise<{ ok: boolean; out: string }>((resolve) => {
    NodeChildProcess.execFile(
      "/bin/zsh",
      [
        "-l",
        "-c",
        'export PATH="$PATH:$HOME/go/bin:$HOME/.local/bin:/opt/homebrew/bin"; exec gh "$@"',
        "gh",
        ...args,
      ],
      { env: childEnv(), timeout: 2 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) =>
        resolve({ ok: error === null, out: (error === null ? stdout : stderr || stdout).trim() }),
    );
  });

const childEnv = () => {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
};

const lastLine = (path: string) =>
  readText(path)
    ?.split("\n")
    .filter((line) => line.trim() !== "")
    .at(-1) ?? null;

/** The command line of the process with this pid, or null when none has it. */
const processCommand = (pid: number): string | null => {
  try {
    return NodeChildProcess.execFileSync("ps", ["-p", String(pid), "-o", "command="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
};

/** When the process with this pid started, as `ps` prints it, or null when none has the pid. */
const processStart = (pid: number): string | null => {
  try {
    const started = NodeChildProcess.execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      // Its text follows the time zone and language, which must not change between two looks.
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return started === "" ? null : started;
  } catch {
    return null;
  }
};

interface Host {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
}

let host: Host | null = null;
let phase: Z3UpdaterPhase = "idle";
let message: string | null = null;
let checking: Promise<void> | null = null;
let checkingManual = false;
let installingAt = 0;

const supported = () =>
  Electron.app.isPackaged &&
  host?.platform === "darwin" &&
  bundleOfExecutable(Electron.app.getPath("exe")) !== null;

const stagedCommit = () => {
  const commit = readText(file("staged/commit"));
  return commit && NodeFS.existsSync(file("staged")) ? shortCommit(commit) : null;
};

/** `installed|rolled back|refused|failed <commit>[: reason]`, as swap.sh writes it. */
const SWAP_RESULT = /^(installed|rolled back|refused|failed) ([0-9a-f]{7,40})(?:: (.*))?$/;

export function readState(): Z3UpdaterState {
  const settings = readSettings();
  const commit = readEmbeddedCommit();
  const staged = stagedCommit();
  const ready = staged !== null && staged !== commit ? staged : null;
  return {
    supported: supported(),
    auto: settings.auto,
    version: Electron.app.getVersion(),
    commit,
    phase: ready !== null && (phase === "idle" || phase === "up-to-date") ? "ready" : phase,
    lastCheckAt: settings.lastCheckAt,
    readyCommit: ready,
    message,
  };
}

const broadcast = () => {
  const state = readState();
  for (const window of Electron.BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(Z3_UPDATER_STATE_CHANNEL, state);
  }
};

const setPhase = (next: Z3UpdaterPhase, nextMessage: string | null = null) => {
  phase = next;
  message = nextMessage;
  broadcast();
};

const markChecked = () => writeSettings({ ...readSettings(), lastCheckAt: Date.now() });

const ensureClone = async (src: string, repository: string | undefined) => {
  if (NodeFS.existsSync(NodePath.join(src, ".git"))) return;
  NodeFS.rmSync(src, { recursive: true, force: true });
  repository = cloneSource(repository, file("config.json"));
  // No tags, here or in any later fetch: a tag named `main` or `origin/main` would otherwise be
  // read in place of the branch, and anyone who can push to the repository can make one.
  const cloned = await git([
    "clone",
    "--quiet",
    "--no-tags",
    "--filter=blob:none",
    "--",
    repository,
    src,
  ]);
  if (!cloned.ok) {
    throw new Error(
      `Could not clone ${repository}: ${cloned.out}. Check "repository" in ${file("config.json")}.`,
    );
  }
};

/** Runs one of the staging scripts (build.sh, fetch.sh) in a login shell, detached, to its exit. */
const runStaging = (
  name: string,
  text: string,
  args: ReadonlyArray<string>,
  extraEnv: Record<string, string> = {},
) =>
  new Promise<void>((resolve, reject) => {
    const script = file(name);
    NodeFS.writeFileSync(script, text, { mode: 0o755 });
    NodeFS.writeFileSync(file("build-identity.json"), JSON.stringify(compiledIdentity));
    NodeFS.writeFileSync(file("verify-build.cjs"), VERIFY_SCRIPT);
    const log = NodeFS.openSync(file("build.log"), "w");
    const child = NodeChildProcess.spawn("/bin/zsh", ["-l", script, updaterDir(), ...args], {
      env: { ...childEnv(), ...extraEnv },
      stdio: ["ignore", log, log],
      detached: true,
    });
    NodeFS.closeSync(log);
    const started = child.pid === undefined ? null : processStart(child.pid);
    if (child.pid !== undefined && started !== null) {
      NodeFS.writeFileSync(file("build.pid"), buildPidRecord(child.pid, started));
    }
    child.on("error", reject);
    child.on("exit", (code) => {
      NodeFS.rmSync(file("build.pid"), { force: true });
      if (code === 0) resolve();
      else reject(new Error(lastLine(file("build.log")) ?? `The build exited with ${code}.`));
    });
    child.unref();
  });

const hostArch = () => (host?.arch === "arm64" ? "arm64" : "x64");

const startBuild = (src: string, commit: string, buildEnv: Record<string, string>) => {
  NodeFS.writeFileSync(file("build-env.sh"), renderBuildEnv(buildEnv));
  return runStaging("build.sh", BUILD_SCRIPT, [src, commit, hostArch()]);
};

const startFetch = (slug: string, release: NightlyManifest) => {
  const asset = release.assets[hostArch()];
  if (asset === undefined)
    return Promise.reject(new Error("The nightly has no build for this Mac."));
  // This app's own binary runs the identity check (as node), so a Mac without node can update.
  return runStaging(
    "fetch.sh",
    FETCH_SCRIPT,
    [slug, release.tag, asset.name, asset.sha256, release.commit],
    { Z3_UPDATER_NODE: process.execPath },
  );
};

/** One file of a release, as text: `gh` trims nothing, the caller's `gh()` trims the ends. */
const releaseFile = (slug: string, tag: string, name: string) =>
  gh(["release", "download", tag, "-R", slug, "-p", name, "-O", "-"]);

/**
 * The newest nightly release this app may install (zm-z3-nightly.yml), or why there is none. Its
 * manifest must be signed with a pinned key (signature.ts): a release anyone with write access to
 * the repository published is passed over, however new. It must also carry a build for this Mac
 * made with this app's identity: nothing else may replace it.
 */
async function findNightly(
  slug: string,
): Promise<{ readonly release: NightlyManifest } | { readonly why: string }> {
  const listed = await gh(["api", `repos/${slug}/releases?per_page=100`]);
  if (!listed.ok) return { why: `Could not read ${slug}'s releases with gh: ${listed.out}` };
  const tags = nightlyTags(listed.out, [NIGHTLY_MANIFEST, NIGHTLY_SIGNATURE]);
  if (tags.length === 0) return { why: `${slug} has no signed nightly release yet` };
  const picked = await pickSignedNightly(tags, (tag, name) => releaseFile(slug, tag, name));
  if ("why" in picked) return picked;
  const { release } = picked;
  if (release.assets[hostArch()] === undefined) {
    return { why: `${release.tag} has no build for this Mac (${hostArch()})` };
  }
  if (compiledIdentity === null || !sameIdentity(release.identity, compiledIdentity)) {
    return { why: `${release.tag} was built as another app (another name, id or home)` };
  }
  return { release };
}

const failureMessage = (failure: UpdateFailure, stopped: boolean) => {
  const about = `The update to ${failure.commit} failed: ${failure.reason}. The app stays on this version`;
  if (stopped) return `${about} after ${failure.attempts} tries; Check for Updates tries again.`;
  const hours = Math.max(
    1,
    Math.ceil((failure.lastAt + retryDelay(failure.attempts) - Date.now()) / 3_600_000),
  );
  return `${about} and tries again in about ${hours} h, or now from Check for Updates.`;
};

async function runCheck(manual: boolean): Promise<void> {
  NodeFS.mkdirSync(updaterDir(), { recursive: true });
  if (isRecordedBuildRunning(readText(file("build.pid")), processStart, processCommand)) {
    setPhase("building", "A build from before the last restart is still running.");
    return;
  }
  setPhase("checking");
  const config = readConfig();
  const src = file("src");
  const origin = NodeFS.existsSync(NodePath.join(src, ".git"))
    ? (await git(["remote", "get-url", "origin"], src)).out
    : null;
  const slug = githubSlug(config.repository) ?? readEmbeddedRepository() ?? githubSlug(origin);
  // A prebuilt nightly is the default; building main's head here is the fallback when there is
  // none (and a repository to build from).
  const found = slug === null ? null : await findNightly(slug);
  const nightly = found !== null && "release" in found ? found.release : null;
  const current = readEmbeddedCommit();
  let remote: string;
  let ahead: boolean;
  if (nightly !== null && slug !== null) {
    remote = nightly.commit;
    // A nightly already staged stays ready even when GitHub cannot be asked about it again.
    ahead =
      current !== null &&
      stagedCommit() !== shortCommit(remote) &&
      runningIsCurrent(
        // The full hash when the build recorded one: GitHub reads a short one as a branch or tag
        // name first, and anyone who can push could name one after it.
        await gh([
          "api",
          `repos/${slug}/compare/${remote}...${readEmbeddedCommitAsBuilt() ?? current}`,
          "--jq",
          ".status",
        ]),
      );
  } else {
    try {
      await ensureClone(src, config.repository);
    } catch (error) {
      const why = found !== null && "why" in found ? `${found.why}. ` : "";
      throw new Error(`${why}${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }
    const fetched = await git(
      ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/main:${MAIN_REF}`],
      src,
    );
    if (!fetched.ok) throw new Error(`Could not reach GitHub: ${fetched.out}`);
    const head = await git(["rev-parse", "--verify", "--quiet", `${MAIN_REF}^{commit}`], src);
    if (!head.ok || !/^[0-9a-f]{40}$/.test(head.out)) {
      throw new Error("Could not read main's head in the updater's clone.");
    }
    remote = head.out;
    ahead =
      current !== null && (await git(["merge-base", "--is-ancestor", remote, current], src)).ok;
  }
  const failure = readFailure();
  const decision = decideUpdate({
    current,
    remote,
    staged: stagedCommit(),
    failure,
    remoteIsAncestorOfCurrent: ahead,
    manual,
    now: Date.now(),
  });
  markChecked();
  if (decision === "up-to-date") {
    NodeFS.rmSync(file("failure.json"), { force: true });
    // A build staged earlier that is not what this check wants (a nightly since deleted, or older
    // than a build installed by hand) must not stay offered under Restart.
    NodeFS.rmSync(file("staged"), { recursive: true, force: true });
    return setPhase("up-to-date");
  }
  if (decision === "ready") return setPhase("ready");
  if ((decision === "wait" || decision === "stopped") && failure !== null) {
    return setPhase("failed", failureMessage(failure, decision === "stopped"));
  }
  setPhase(
    "building",
    nightly === null ? `Building ${shortCommit(remote)}.` : `Downloading ${nightly.version}.`,
  );
  try {
    if (nightly !== null && slug !== null) {
      await startFetch(slug, nightly);
    } else {
      const buildEnv = updateBuildEnv({
        identity: compiledIdentity,
        lease: config.buildLease ?? null,
      });
      await startBuild(src, remote, buildEnv);
    }
  } catch (error) {
    noteFailure(
      remote,
      `${error instanceof Error ? error.message : String(error)} (${file("build.log")})`,
    );
    throw error;
  }
  setPhase("ready");
}

/** A check the user asks for (the menu, Settings) always tries main's head, even one that failed. */
export function check(manual = true): Promise<void> {
  if (!supported()) return Promise.resolve();
  // An automatic check already running would not retry a failed commit: run this one after it.
  if (checking !== null)
    return manual && !checkingManual ? checking.then(() => check(true)) : checking;
  checkingManual = manual;
  checking = runCheck(manual)
    .catch((error: unknown) =>
      setPhase("failed", error instanceof Error ? error.message : String(error)),
    )
    .finally(() => {
      checking = null;
    });
  return checking;
}

export function setAuto(auto: boolean) {
  writeSettings({ ...readSettings(), auto });
  broadcast();
  if (auto) void check(false);
}

/** Hands the staged build to the swap script and quits; the script relaunches Z3. */
export function restartToUpdate() {
  const target = bundleOfExecutable(Electron.app.getPath("exe"));
  const commit = stagedCommit();
  if (!supported() || target === null || commit === null) return;
  // One swap at a time; a quit that was cancelled lets Restart try again once the swap gave up.
  if (phase === "installing" && Date.now() - installingAt < 150_000) return;
  installingAt = Date.now();
  // A swap result the app has not read yet still counts.
  reportLaunch();
  const script = file("swap.sh");
  NodeFS.writeFileSync(script, SWAP_SCRIPT, { mode: 0o755 });
  NodeFS.rmSync(file("swap-result"), { force: true });
  const child = NodeChildProcess.spawn(
    "/bin/sh",
    [script, updaterDir(), target, String(process.pid), commit],
    { env: childEnv(), stdio: "ignore", detached: true },
  );
  child.unref();
  setPhase("installing");
  markZ3Restart();
  Electron.app.quit();
}

/**
 * Tells a pending swap this build works. Called by the renderer once it has drawn the app shell
 * and kept it up, not at process start: a build whose window crashes on load never writes it, so
 * the swap restores the previous app.
 */
export function markHealthy() {
  if (!supported()) return;
  const commit = readEmbeddedCommit();
  if (commit === null) return;
  NodeFS.mkdirSync(updaterDir(), { recursive: true });
  NodeFS.writeFileSync(file("launched"), `${commit}\n`);
  settleSwap();
}

/** Finishes a swap that died before saying how it went (recover.ts). True when it rolled back. */
function settleSwap(): boolean {
  const target = bundleOfExecutable(Electron.app.getPath("exe"));
  const commit = readEmbeddedCommit();
  if (target === null || commit === null) return false;
  try {
    return (
      settleDeadSwap({
        dir: updaterDir(),
        target,
        commit,
        swapIsRunning: isSwapRunning(updaterDir(), processCommand),
      }) === "rolled back"
    );
  } catch {
    return false;
  }
}

/** Opens the app at `target` once this process has quit, which it does now. */
function relaunchAfterQuit(target: string) {
  NodeChildProcess.spawn(
    "/bin/sh",
    [
      "-c",
      'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; exec open -n "$2"',
      "sh",
      String(process.pid),
      target,
    ],
    { env: childEnv(), stdio: "ignore", detached: true },
  ).unref();
  markZ3Restart();
  Electron.app.quit();
}

/** Reads the last swap's outcome once: a refused or rolled-back commit counts as a failed try. */
function reportLaunch() {
  const result = readText(file("swap-result"));
  if (result === null) return;
  try {
    NodeFS.renameSync(file("swap-result"), file("last-swap-result"));
  } catch {
    return;
  }
  const match = SWAP_RESULT.exec(result);
  if (match === null) {
    // An updater from before per-build identity wrote it.
    if (result.startsWith("rolled back"))
      message = "The last update did not start, so the app went back to this version.";
    else if (result.startsWith("failed"))
      message = `The last update did not install: ${result.replace(/^failed:? /, "")}.`;
    return;
  }
  const [, outcome = "", commit = "", reason] = match;
  if (outcome === "installed") {
    NodeFS.rmSync(file("failure.json"), { force: true });
    return;
  }
  const why =
    outcome === "rolled back"
      ? "it did not start, so the app went back to this version"
      : (reason ?? outcome);
  message = `The last update did not install: ${why}.`;
  if (outcome !== "failed") noteFailure(commit, why);
}

/** When an automatic check should retry the last failure, or null when it should not. */
const retryDueAt = (failure: UpdateFailure | null) =>
  failure === null || failure.attempts >= MAX_ATTEMPTS
    ? null
    : failure.lastAt + retryDelay(failure.attempts);

/** Shows the last swap's outcome and schedules automatic checks. */
export function startUpdater(runtime: Host) {
  host = runtime;
  if (!supported()) return;
  if (settleSwap()) {
    const target = bundleOfExecutable(Electron.app.getPath("exe"));
    if (target !== null) return relaunchAfterQuit(target);
  }
  reportLaunch();
  const failure = readFailure();
  const running = readEmbeddedCommit();
  if (failure !== null && running !== null && shortCommit(failure.commit) === running) {
    // This app is the commit that failed before: it installed after all.
    NodeFS.rmSync(file("failure.json"), { force: true });
  } else if (failure !== null && message === null && stagedCommit() === null) {
    phase = "failed";
    message = failureMessage(failure, failure.attempts >= MAX_ATTEMPTS);
  }
  const tick = () => {
    const { auto, lastCheckAt } = readSettings();
    const now = Date.now();
    const retryAt = retryDueAt(readFailure());
    const retryDue = retryAt !== null && now >= retryAt && (lastCheckAt ?? 0) < retryAt;
    if (auto && (lastCheckAt === null || now - lastCheckAt >= CHECK_EVERY_MS || retryDue)) {
      void check(false);
    }
  };
  setTimeout(tick, FIRST_CHECK_AFTER_MS).unref();
  setInterval(tick, 30 * 60 * 1000).unref();
}
