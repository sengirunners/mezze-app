// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- a dev tool driving a dev server, outside Effect.
// The dev stack the shots scripts (zm-shots.ts for the web, zm-native-shots.ts for the phone) run
// against: `vp run dev`'s stack on a throwaway T3 home, with the free replay agent and no zm.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const repoRoot = NodePath.resolve(import.meta.dirname, "../../..");

// The replay agent is the default and every real provider is off. Generated text (titles) falls
// back to Codex, so Codex is a command that only fails (as scripts/scenarios/start-app.ts does).
const settings = (noModel: string) => ({
  defaultModelSelection: { instanceId: "devReplay", model: "showcase" },
  providerInstances: Object.fromEntries(
    ["codex", "claudeAgent", "cursor", "grok", "muse", "pi", "opencode", "antigravity"].map(
      (driver) => [
        driver,
        {
          driver,
          enabled: false,
          ...(driver === "codex" ? { config: { binaryPath: noModel } } : {}),
        },
      ],
    ),
  ),
});

export function prepareHome(root: string) {
  NodeFS.rmSync(root, { recursive: true, force: true });
  const home = NodePath.join(root, "home");
  NodeFS.mkdirSync(NodePath.join(home, "userdata"), { recursive: true });
  const bin = NodePath.join(root, "bin");
  NodeFS.mkdirSync(bin);
  const noModel = NodePath.join(bin, "no-model");
  NodeFS.writeFileSync(noModel, "#!/bin/sh\necho 'zm-shots runs no model' >&2\nexit 1\n");
  NodeFS.chmodSync(noModel, 0o755);
  NodeFS.writeFileSync(
    NodePath.join(home, "userdata/settings.json"),
    JSON.stringify(settings(noModel)),
  );
  // The server's own zm calls (door sync, question mirror) find no zm and no ~/.zm.
  NodeFS.mkdirSync(NodePath.join(root, "zm-home"));
  const zm = NodePath.join(bin, "zm");
  NodeFS.writeFileSync(zm, "#!/bin/sh\necho 'zm-shots: no zm here' >&2\nexit 1\n");
  NodeFS.chmodSync(zm, 0o755);
  const workspace = NodePath.join(root, "workspace/demo");
  NodeFS.mkdirSync(workspace, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(workspace, "README.md"), "# Demo\n");
  const git = (...gitArgs: string[]) =>
    NodeChildProcess.execFileSync("git", gitArgs, { cwd: workspace, stdio: "ignore" });
  git("init", "--quiet", "--initial-branch=main");
  git("add", "--all");
  git("-c", "user.name=Shots", "-c", "user.email=shots@example.invalid", "commit", "-qm", "init");
  return { home, workspace, zm, zmHome: NodePath.join(root, "zm-home") };
}

/** Process groups under `root` (ours, and vp's: dev-runner gives vp its own), walked by parent pid. */
function groupsUnder(root: number): Set<number> {
  const rows = NodeChildProcess.execFileSync("ps", ["-A", "-o", "pid=,ppid=,pgid="], {
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number) as [number, number, number]);
  const pids = new Set([root]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [pid, ppid] of rows) {
      if (pids.has(ppid) && !pids.has(pid)) {
        pids.add(pid);
        grew = true;
      }
    }
  }
  return new Set(rows.filter(([pid]) => pids.has(pid)).map(([, , pgid]) => pgid));
}

const signalGroup = (group: number, signal: NodeJS.Signals) => {
  try {
    process.kill(-group, signal);
  } catch {
    // Already gone.
  }
};

/** Starts the dev stack in its own process group; `stop` ends it and every group it made. */
export function startDev(env: NodeJS.ProcessEnv, home: string, log: string) {
  const child = NodeChildProcess.spawn(
    process.execPath,
    ["scripts/dev-runner.ts", "dev", "--home-dir", home, "--no-seed"],
    { cwd: repoRoot, env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  const out = NodeFS.createWriteStream(log);
  let seen = "";
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const ready = new Promise<{ webPort: string; pairing: string }>((resolve, reject) => {
    const onData = (chunk: Buffer) => {
      out.write(chunk);
      seen += chunk.toString();
      const webPort = /webPort=(\d+)\s/.exec(seen)?.[1];
      const pairing = /pairingUrl:\s*(\S+)\s/.exec(seen)?.[1];
      if (webPort && pairing) resolve({ webPort, pairing });
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("exit", (code) =>
      reject(new Error(`The dev stack exited with ${code}; see ${log}`)),
    );
    timeout = setTimeout(
      () => reject(new Error(`The dev stack was not ready in 3 minutes; see ${log}`)),
      180_000,
    );
  }).finally(() => {
    clearTimeout(timeout);
    // Recorded while dev-runner is alive: if it dies first, vp's group is orphaned but still known.
    if (child.pid !== undefined && child.exitCode === null) {
      for (const group of groupsUnder(child.pid)) known.add(group);
    }
  });
  const known = new Set<number>();
  let stopping: Promise<void> | undefined;
  const stop = () =>
    (stopping ??= (async () => {
      const pid = child.pid;
      if (pid === undefined) return;
      if (child.exitCode !== null || child.signalCode !== null) {
        for (const group of known) signalGroup(group, "SIGKILL");
        return;
      }
      const groups = new Set([...known, ...groupsUnder(pid)]);
      const exited = new Promise((resolve) => child.once("exit", resolve));
      // dev-runner stops vp's group itself on SIGTERM; SIGKILL is for whatever outlives that.
      signalGroup(pid, "SIGTERM");
      const timer = setTimeout(() => {
        for (const group of groups) signalGroup(group, "SIGKILL");
      }, 20_000);
      await exited;
      clearTimeout(timer);
      for (const group of groups) signalGroup(group, "SIGKILL");
    })());
  return { ready, stop };
}

/** The items whose `name` is in the comma list, or all of them. */
export const pick = <T extends { readonly name: string }>(all: ReadonlyArray<T>, list?: string) => {
  if (list === undefined) return all;
  const names = list.split(",").map((name) => name.trim());
  const unknown = names.filter((name) => !all.some((item) => item.name === name));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown: ${unknown.join(", ")}. Known: ${all.map((item) => item.name).join(", ")}`,
    );
  }
  return all.filter((item) => names.includes(item.name));
};

/** Nothing ambient may point the stack or the CLI at another home, port or zm. */
export const stackEnv = (zm: string, zmHome: string): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(T3CODE_|ZM_|VITE_)/.test(name)),
  ),
  ZM_BIN: zm,
  ZM_HOME: zmHome,
  T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0",
});
