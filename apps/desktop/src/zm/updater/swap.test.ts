// oxlint-disable effecttsgo/node-builtin-import -- Runs the updater's scripts against fake apps in a temp directory.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { build } from "vite-plus/pack";
import { describe, expect, it } from "vite-plus/test";

import { encodeCompiledIdentity, pinnedIdentitySettings } from "@t3tools/zm-brand/identity";
import { identityDefine } from "@t3tools/zm-brand/build";

import { settleDeadSwap } from "./recover.ts";
import { SWAP_SCRIPT, VERIFY_SCRIPT } from "./scripts.ts";

// A pid no process has: the swap waits for it to exit first.
const GONE_PID = "2147483646";
const APP = "Installed App.app";

function fixture() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-swap-"));
  const dir = NodePath.join(root, "updater");
  const target = NodePath.join(root, "Applications", APP);
  const makeApp = (path: string, commit: string, starts: boolean) => {
    NodeFS.mkdirSync(NodePath.join(path, "Contents", "MacOS"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(path, "Contents", "commit"), commit);
    if (starts) NodeFS.writeFileSync(NodePath.join(path, "Contents", "starts"), "");
  };
  // Stands in for `open`: an app that starts reports its commit, as Z3 does at boot, and every
  // launch notes the swap result it could read then.
  const opener = NodePath.join(root, "open.sh");
  NodeFS.writeFileSync(
    opener,
    `#!/bin/sh\necho "$1" >> "${root}/opened"\n[ -n "\${SIGNAL_ON_OPEN:-}" ] && [ ! -f "${root}/signalled" ] && : > "${root}/signalled" && kill -TERM $PPID\n[ -n "\${WATCH_PID:-}" ] && { kill -0 "$WATCH_PID" 2>/dev/null && echo alive >> "${root}/watched" || echo gone >> "${root}/watched"; }\nif [ -n "\${HELPER_ON_OPEN:-}" ] && [ -f "$1/Contents/MacOS/Z3 Helper" ]; then /usr/bin/perl -e 'exec {"/bin/sleep"} $ARGV[0], "100"' "$1/Contents/MacOS/Z3 Helper" >/dev/null 2>&1 </dev/null & echo $! >> "${root}/helpers"; fi\ncat "${dir}/swap-result" >> "${root}/seen" 2>/dev/null || echo none >> "${root}/seen"\n[ -f "$1/Contents/starts" ] && cp "$1/Contents/commit" "${dir}/launched"\nexit 0\n`,
    { mode: 0o755 },
  );
  const script = NodePath.join(root, "swap.sh");
  NodeFS.writeFileSync(script, SWAP_SCRIPT);
  NodeFS.mkdirSync(dir, { recursive: true });
  // Stand in for `mv` and `rm`: fail the one move named by FAIL_MV ("from|to"), or the removal of
  // FAIL_RM.
  const bin = NodePath.join(root, "bin");
  NodeFS.mkdirSync(bin);
  NodeFS.writeFileSync(
    NodePath.join(bin, "mv"),
    `#!/bin/sh
[ "$1|$2" = "\${FAIL_MV:-}" ] && exit 1
if [ "$1|$2" = "\${SIGNAL_AFTER_MV:-}" ]; then /bin/mv "$@"; kill -TERM $PPID; exit 0; fi
exec /bin/mv "$@"
`,
    { mode: 0o755 },
  );
  NodeFS.writeFileSync(
    NodePath.join(bin, "rm"),
    `#!/bin/sh
[ -n "\${FAIL_RM:-}" ] && [ "$2" = "$FAIL_RM" ] && exit 1
[ -n "\${SLOW_RM:-}" ] && [ "$2" = "$SLOW_RM" ] && sleep 0.3
exec /bin/rm "$@"
`,
    { mode: 0o755 },
  );
  // Stands in for the perl that exchanges the two folders: EXCHANGE=off (the default, so the
  // tests below that count renames keep running the two-rename fallback) fails as a volume that
  // cannot exchange would, "real" does the exchange, and "kill-after" or "kill-before" also
  // SIGKILLs the swap (its parent) just after or before it, as a power loss would.
  const perl = NodePath.join(bin, "z3-perl");
  NodeFS.writeFileSync(
    perl,
    `#!/bin/sh
case "\${EXCHANGE:-off}" in
  off) exit 1 ;;
  kill-before) kill -KILL $PPID; exit 0 ;;
esac
/usr/bin/perl "$@" || exit 1
[ "\${EXCHANGE:-off}" = kill-after ] && kill -KILL $PPID
exit 0
`,
    { mode: 0o755 },
  );
  const swapEnv = (failMove?: readonly [string, string], failRemove = "", extra = {}) => ({
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    Z3_UPDATER_OPEN: opener,
    Z3_UPDATER_PERL: perl,
    FAIL_MV: failMove ? failMove.join("|") : "",
    FAIL_RM: failRemove,
    ...extra,
  });
  // Stands in for `sleep`: the one-second wait of a swap that found the lock held ends the holder.
  NodeFS.writeFileSync(
    NodePath.join(bin, "sleep"),
    `#!/bin/sh
[ "$1" = 1 ] && [ -n "\${KILL_HOLDER:-}" ] && kill "$KILL_HOLDER"
exec /bin/sleep "$@"
`,
    { mode: 0o755 },
  );
  const run = (
    commit: string,
    failMove?: readonly [string, string],
    failRemove = "",
    extra: Record<string, string> = {},
    wait = "1",
  ) => runResult(commit, failMove, failRemove, extra, wait).status;
  const runResult = (
    commit: string,
    failMove?: readonly [string, string],
    failRemove = "",
    extra: Record<string, string> = {},
    wait = "1",
  ) =>
    NodeChildProcess.spawnSync("/bin/sh", [script, dir, target, GONE_PID, commit, wait], {
      env: swapEnv(failMove, failRemove, extra),
    });
  // `lag` seconds after it is started, as swaps started by separate Restarts are.
  const runAsync = (
    commit: string,
    lag = "0",
    extra: Record<string, string> = {},
    pid = GONE_PID,
  ) =>
    new Promise<number | null>((resolve) => {
      NodeChildProcess.spawn(
        "/bin/sh",
        [
          "-c",
          'sleep "$1"; shift; exec /bin/sh "$@"',
          "sh",
          lag,
          script,
          dir,
          target,
          pid,
          commit,
          "1",
        ],
        { env: swapEnv(undefined, "", extra), stdio: "ignore" },
      ).once("exit", resolve);
    });
  const read = (path: string) => NodeFS.readFileSync(path, "utf8").trim();
  return {
    root,
    dir,
    target,
    makeApp,
    run,
    runResult,
    runAsync,
    commitOf: (app: string) => read(NodePath.join(app, "Contents", "commit")),
    result: () => read(NodePath.join(dir, "swap-result")),
    opened: () => read(NodePath.join(root, "opened")).split("\n"),
    seen: () => read(NodePath.join(root, "seen")).split("\n"),
    staged: (name: string) => NodePath.join(dir, "staged", name),
    cleanup: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
}

describe("swap script", () => {
  it("installs the staged build and keeps the old one as the backup", () => {
    const f = fixture();
    try {
      f.makeApp(f.target, "old", true);
      f.makeApp(NodePath.join(f.dir, "staged", APP), "new", true);
      expect(f.run("new")).toBe(0);
      expect(f.commitOf(f.target)).toBe("new");
      expect(f.commitOf(NodePath.join(f.dir, "previous", APP))).toBe("old");
      expect(NodeFS.existsSync(NodePath.join(f.dir, "staged"))).toBe(false);
      expect(f.result()).toBe("installed new");
      expect(NodeFS.existsSync(NodePath.join(f.dir, "exchanging"))).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  it("rolls back to the old app when the new one never reports a launch", () => {
    const f = fixture();
    try {
      f.makeApp(f.target, "old", true);
      f.makeApp(NodePath.join(f.dir, "staged", APP), "new", false);
      expect(f.run("new")).toBe(2);
      expect(f.commitOf(f.target)).toBe("old");
      expect(f.commitOf(NodePath.join(f.dir, "failed", APP))).toBe("new");
      expect(f.result()).toBe("rolled back new");
      expect(f.opened()).toEqual([f.target, f.target]);
      expect(f.seen().at(-1)).toBe("rolled back new");
    } finally {
      f.cleanup();
    }
  });

  it("moves the one staged app into the installed path whatever it is called", () => {
    const f = fixture();
    try {
      f.makeApp(f.target, "old", true);
      f.makeApp(f.staged("Built Under Another Name.app"), "new", true);
      expect(f.run("new")).toBe(0);
      expect(f.commitOf(f.target)).toBe("new");
      expect(f.commitOf(NodePath.join(f.dir, "previous", APP))).toBe("old");
      expect(NodeFS.readdirSync(NodePath.dirname(f.target))).toEqual([APP]);
      expect(f.result()).toBe("installed new");
    } finally {
      f.cleanup();
    }
  });

  it.each([
    ["no app", [], "refused new: the staged build has no app"],
    ["two apps", ["One.app", "Two.app"], "refused new: the staged build has 2 apps"],
  ])("refuses a staged build with %s and keeps the current app", (_name, apps, result) => {
    const f = fixture();
    try {
      f.makeApp(f.target, "old", true);
      NodeFS.mkdirSync(NodePath.join(f.dir, "staged"), { recursive: true });
      for (const app of apps) f.makeApp(f.staged(app), "new", true);
      expect(f.run("new")).toBe(1);
      expect(f.commitOf(f.target)).toBe("old");
      expect(f.result()).toBe(result);
      expect(f.opened()).toEqual([f.target]);
      expect(NodeFS.existsSync(NodePath.join(f.dir, "staged"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(f.dir, "previous"))).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  it.each([
    ["current app aside", (target: string) => [target, `${target}.outgoing`] as const],
    ["new app in", (target: string) => [`${target}.incoming`, target] as const],
  ])("keeps the current app and the staged build when it cannot move the %s", (what, move) => {
    const f = fixture();
    try {
      f.makeApp(f.target, "old", true);
      f.makeApp(f.staged("Built.app"), "new", true);
      NodeFS.writeFileSync(NodePath.join(f.dir, "staged", "commit"), "new\n");
      expect(f.run("new", move(f.target))).toBe(1);
      expect(f.commitOf(f.target)).toBe("old");
      expect(f.commitOf(f.staged("Built.app"))).toBe("new");
      expect(f.result()).toBe(`failed new: could not move the ${what}`);
      expect(f.opened()).toEqual([f.target]);
      expect(NodeFS.readdirSync(NodePath.dirname(f.target))).toEqual([APP]);
    } finally {
      f.cleanup();
    }
  });

  it("says where the previous app is when it cannot be put back after a failed start", () => {
    const f = fixture();
    try {
      f.makeApp(f.target, "old", true);
      f.makeApp(f.staged(APP), "new", false);
      const outgoing = `${f.target}.outgoing`;
      expect(f.run("new", [outgoing, f.target])).toBe(1);
      expect(f.commitOf(outgoing)).toBe("old");
      expect(f.commitOf(f.target)).toBe("new");
      expect(f.result()).toBe(
        `failed new: it did not start, and the previous app could not be put back; it is at ${outgoing}`,
      );
    } finally {
      f.cleanup();
    }
  });

  it("stops before moving anything when a leftover beside the app cannot be removed", () => {
    const f = fixture();
    try {
      f.makeApp(f.target, "old", true);
      f.makeApp(f.staged("Built.app"), "new", true);
      const leftover = `${f.target}.outgoing`;
      NodeFS.mkdirSync(leftover);
      expect(f.run("new", undefined, leftover)).toBe(1);
      expect(f.result()).toBe(`failed new: could not clear ${leftover}`);
      expect(f.commitOf(f.target)).toBe("old");
      expect(f.commitOf(f.staged("Built.app"))).toBe("new");
      expect(NodeFS.readdirSync(leftover)).toEqual([]);
      expect(f.opened()).toEqual([f.target]);
    } finally {
      f.cleanup();
    }
  });

  it("refuses a second swap while one is running, then reopens the app if that swap died", async () => {
    const f = fixture();
    // A swap that holds the lock: a live process named swap.sh, waiting.
    const holderScript = NodePath.join(f.root, "held", "swap.sh");
    NodeFS.mkdirSync(NodePath.dirname(holderScript));
    NodeFS.writeFileSync(holderScript, "read line\n");
    const holder = NodeChildProcess.spawn("/bin/sh", [holderScript], {
      stdio: ["pipe", "ignore", "ignore"],
    });
    try {
      f.makeApp(f.target, "old", true);
      f.makeApp(f.staged(APP), "new", true);
      NodeFS.symlinkSync(String(holder.pid), NodePath.join(f.dir, "swap.lock"));
      expect(await f.runAsync("new", "0", { KILL_HOLDER: String(holder.pid) })).toBe(3);
      expect(f.commitOf(f.target)).toBe("old");
      expect(f.commitOf(f.staged(APP))).toBe("new");
      expect(NodeFS.existsSync(NodePath.join(f.dir, "swap-result"))).toBe(false);
      // The app quit for this swap too: it comes back when the swap that held the lock is gone.
      expect(f.opened()).toEqual([f.target]);
      expect(NodeFS.readFileSync(NodePath.join(f.dir, "swap.log"), "utf8")).toContain(
        `another swap (${holder.pid}) is running`,
      );
      expect(f.run("new")).toBe(0);
      expect(f.commitOf(f.target)).toBe("new");
      expect(NodeFS.existsSync(NodePath.join(f.dir, "swap.lock"))).toBe(false);
    } finally {
      holder.kill();
      f.cleanup();
    }
  });

  it("lets exactly one of several swaps take over a lock whose holder is gone", async () => {
    const f = fixture();
    try {
      f.makeApp(f.target, "old", true);
      // The new app never reports healthy, so the swap that wins holds the lock for the whole wait.
      f.makeApp(f.staged(APP), "new", false);
      NodeFS.symlinkSync(GONE_PID, NodePath.join(f.dir, "swap.lock"));
      const slowLockRemoval = { SLOW_RM: NodePath.join(f.dir, "swap.lock") };
      const statuses = await Promise.all(
        ["0", "0.15", "0.3", "0.45"].map((lag) => f.runAsync("new", lag, slowLockRemoval)),
      );
      expect(statuses.toSorted()).toEqual([2, 3, 3, 3]);
      expect(f.commitOf(f.target)).toBe("old");
      expect(f.commitOf(NodePath.join(f.dir, "failed", APP))).toBe("new");
      expect(NodeFS.existsSync(NodePath.join(f.dir, "swap.lock"))).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  it("replaces a lock folder left by an older swap script", () => {
    const f = fixture();
    try {
      f.makeApp(f.target, "old", true);
      f.makeApp(f.staged(APP), "new", true);
      NodeFS.mkdirSync(NodePath.join(f.dir, "swap.lock"));
      NodeFS.writeFileSync(NodePath.join(f.dir, "swap.lock", "pid"), `${GONE_PID}\n`);
      expect(f.run("new")).toBe(0);
      expect(f.commitOf(f.target)).toBe("new");
      expect(NodeFS.existsSync(NodePath.join(f.dir, "swap.lock"))).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  it("stops the new app that never reported healthy, and nothing that was running before it", () => {
    const f = fixture();
    const alive = (pid: number | undefined) =>
      !/^(Z|$)/.test(
        NodeChildProcess.spawnSync("ps", ["-o", "stat=", "-p", String(pid)], {
          encoding: "utf8",
        }).stdout.trim(),
      );
    const argv0 = (app: string) => NodePath.join(app, "Contents", "MacOS", "Z3 Helper");
    f.makeApp(f.target, "old", true);
    // A command line tool started from the installed app before the update (a t3 server).
    const earlier = NodeChildProcess.spawn("/bin/sleep", ["100"], {
      argv0: argv0(f.target),
      stdio: "ignore",
    });
    // Another app whose path only begins like the installed one.
    const bystander = NodeChildProcess.spawn("/bin/sleep", ["100"], {
      argv0: argv0(`${f.target} Copy.app`),
      stdio: "ignore",
    });
    try {
      f.makeApp(NodePath.join(f.dir, "staged", APP), "new", false);
      // The new app's helper, started by the open that launches it.
      NodeFS.writeFileSync(argv0(NodePath.join(f.dir, "staged", APP)), "");
      expect(f.run("new", undefined, "", { HELPER_ON_OPEN: "1" })).toBe(2);
      expect(f.commitOf(f.target)).toBe("old");
      const helpers = NodeFS.readFileSync(NodePath.join(f.root, "helpers"), "utf8")
        .trim()
        .split("\n");
      expect(helpers).toHaveLength(1);
      expect(alive(Number(helpers[0]))).toBe(false);
      expect(alive(earlier.pid)).toBe(true);
      expect(alive(bystander.pid)).toBe(true);
    } finally {
      earlier.kill("SIGKILL");
      bystander.kill("SIGKILL");
      f.cleanup();
    }
  });

  it("waits for its own Z3 to quit before it reopens the app", async () => {
    const f = fixture();
    const quitting = NodeChildProcess.spawn("/bin/sleep", ["2"], { stdio: "ignore" });
    // A live holder, ended by the swap's first wait.
    // (A script named swap.sh: `exec -a` is not in every /bin/sh.)
    const holderScript = NodePath.join(f.root, "held", "swap.sh");
    NodeFS.mkdirSync(NodePath.dirname(holderScript));
    NodeFS.writeFileSync(holderScript, "read line\n");
    const holder = NodeChildProcess.spawn("/bin/sh", [holderScript], {
      stdio: ["pipe", "ignore", "ignore"],
    });
    try {
      f.makeApp(f.target, "old", true);
      f.makeApp(f.staged(APP), "new", true);
      NodeFS.symlinkSync(String(holder.pid), NodePath.join(f.dir, "swap.lock"));
      const status = await f.runAsync(
        "new",
        "0",
        { KILL_HOLDER: String(holder.pid), WATCH_PID: String(quitting.pid) },
        String(quitting.pid),
      );
      expect(status).toBe(3);
      expect(NodeFS.readFileSync(NodePath.join(f.root, "watched"), "utf8").trim()).toBe("gone");
    } finally {
      quitting.kill("SIGKILL");
      holder.kill("SIGKILL");
      f.cleanup();
    }
  });

  it("keeps the new app at the installed path when a stop during rollback cannot put the previous one back", () => {
    const f = fixture();
    try {
      f.makeApp(f.target, "old", true);
      f.makeApp(f.staged(APP), "new", false);
      const status = f.run(
        "new",
        [`${f.target}.outgoing`, f.target],
        "",
        { SIGNAL_ON_OPEN: "1" },
        "30",
      );
      expect(status).toBe(1);
      expect(f.opened()).toEqual([f.target]);
      expect(f.commitOf(f.target)).toBe("new");
      expect(NodeFS.readdirSync(NodePath.dirname(f.target)).toSorted()).toEqual([
        APP,
        `${APP}.outgoing`,
      ]);
    } finally {
      f.cleanup();
    }
  });

  it("keeps out of the way of an older swap script that holds its lock folder", () => {
    const f = fixture();
    const holderScript = NodePath.join(f.root, "held", "swap.sh");
    NodeFS.mkdirSync(NodePath.dirname(holderScript));
    NodeFS.writeFileSync(holderScript, "read line\n");
    const holder = NodeChildProcess.spawn("/bin/sh", [holderScript], {
      stdio: ["pipe", "ignore", "ignore"],
    });
    try {
      f.makeApp(f.target, "old", true);
      f.makeApp(f.staged(APP), "new", true);
      NodeFS.mkdirSync(NodePath.join(f.dir, "swap.lock"));
      NodeFS.writeFileSync(NodePath.join(f.dir, "swap.lock", "pid"), `${holder.pid}\n`);
      expect(f.run("new", undefined, "", { KILL_HOLDER: String(holder.pid) })).toBe(3);
      expect(f.commitOf(f.staged(APP))).toBe("new");
      expect(f.commitOf(f.target)).toBe("old");
    } finally {
      holder.kill();
      f.cleanup();
    }
  });

  it("puts the previous app back when it is stopped between the two renames", () => {
    const f = fixture();
    try {
      f.makeApp(f.target, "old", true);
      f.makeApp(f.staged(APP), "new", true);
      expect(
        f.run("new", undefined, "", { SIGNAL_AFTER_MV: `${f.target}|${f.target}.outgoing` }),
      ).not.toBe(0);
      expect(f.commitOf(f.target)).toBe("old");
      expect(NodeFS.readdirSync(NodePath.dirname(f.target))).toEqual([APP]);
      expect(NodeFS.existsSync(NodePath.join(f.dir, "swap.lock"))).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  // The exchange is a macOS system call; the updater only runs there.
  describe.skipIf(NodeOS.type() !== "Darwin")(
    "when the volume can exchange the two apps in one step",
    () => {
      const exchanging = { EXCHANGE: "real" };

      it("installs the staged build and keeps the old one as the backup", () => {
        const f = fixture();
        try {
          f.makeApp(f.target, "old", true);
          f.makeApp(f.staged(APP), "new", true);
          expect(f.run("new", undefined, "", exchanging)).toBe(0);
          expect(f.commitOf(f.target)).toBe("new");
          expect(f.commitOf(NodePath.join(f.dir, "previous", APP))).toBe("old");
          expect(NodeFS.readdirSync(NodePath.dirname(f.target))).toEqual([APP]);
          expect(f.result()).toBe("installed new");
          expect(NodeFS.existsSync(NodePath.join(f.dir, "exchanging"))).toBe(false);
        } finally {
          f.cleanup();
        }
      });

      it("puts the previous app back when the new one never starts", () => {
        const f = fixture();
        try {
          f.makeApp(f.target, "old", true);
          f.makeApp(f.staged(APP), "new", false);
          expect(f.run("new", undefined, "", exchanging)).toBe(2);
          expect(f.commitOf(f.target)).toBe("old");
          expect(f.commitOf(NodePath.join(f.dir, "failed", APP))).toBe("new");
          expect(f.result()).toBe("rolled back new");
        } finally {
          f.cleanup();
        }
      });

      it("leaves an app at the installed path when it is killed right after the exchange", () => {
        const f = fixture();
        try {
          f.makeApp(f.target, "old", true);
          f.makeApp(f.staged(APP), "new", true);
          const killed = f.runResult("new", undefined, "", { EXCHANGE: "kill-after" });
          expect(killed.signal).toBe("SIGKILL");
          // The kill landed between the two steps that used to be two renames: the new app is in
          // place and the previous one sits beside it, until the new app files it as `.outgoing`.
          expect(f.commitOf(f.target)).toBe("new");
          expect(f.commitOf(`${f.target}.incoming`)).toBe("old");
          const settle = () =>
            settleDeadSwap({ dir: f.dir, target: f.target, commit: "new", swapIsRunning: false });
          expect(settle()).toBe("waiting");
          expect(f.commitOf(`${f.target}.outgoing`)).toBe("old");
          expect(NodeFS.existsSync(`${f.target}.incoming`)).toBe(false);
          // A second start with the new app still unproven puts the previous one back.
          expect(settle()).toBe("rolled back");
          expect(f.commitOf(f.target)).toBe("old");
          f.makeApp(f.staged(APP), "newer", true);
          expect(f.run("newer", undefined, "", exchanging)).toBe(0);
          expect(f.commitOf(f.target)).toBe("newer");
          expect(NodeFS.readdirSync(NodePath.dirname(f.target))).toEqual([APP]);
        } finally {
          f.cleanup();
        }
      });

      it("leaves the previous app at the installed path when it is killed before the exchange", () => {
        const f = fixture();
        try {
          f.makeApp(f.target, "old", true);
          f.makeApp(f.staged(APP), "new", true);
          const killed = f.runResult("new", undefined, "", { EXCHANGE: "kill-before" });
          expect(killed.signal).toBe("SIGKILL");
          expect(f.commitOf(f.target)).toBe("old");
          expect(f.commitOf(`${f.target}.incoming`)).toBe("new");
          // The running app is the old one, so the exchange never happened and nothing is moved.
          expect(
            settleDeadSwap({ dir: f.dir, target: f.target, commit: "old", swapIsRunning: false }),
          ).toBe("none");
          expect(f.commitOf(f.target)).toBe("old");
          expect(f.commitOf(`${f.target}.incoming`)).toBe("new");
          expect(NodeFS.existsSync(NodePath.join(f.dir, "exchanging"))).toBe(false);
        } finally {
          f.cleanup();
        }
      });

      it("exchanges back and keeps the previous app when it cannot set it aside", () => {
        const f = fixture();
        try {
          f.makeApp(f.target, "old", true);
          f.makeApp(f.staged("Built.app"), "new", true);
          expect(
            f.run("new", [`${f.target}.incoming`, `${f.target}.outgoing`], "", exchanging),
          ).toBe(1);
          expect(f.commitOf(f.target)).toBe("old");
          expect(f.commitOf(f.staged("Built.app"))).toBe("new");
          expect(f.result()).toBe("failed new: could not move the current app aside");
          expect(NodeFS.readdirSync(NodePath.dirname(f.target))).toEqual([APP]);
        } finally {
          f.cleanup();
        }
      });
    },
  );

  it("rolls back, rather than leaving an unproven app, when it is stopped waiting for the new one", () => {
    const f = fixture();
    try {
      f.makeApp(f.target, "old", true);
      f.makeApp(f.staged(APP), "new", false);
      expect(f.run("new", undefined, "", { SIGNAL_ON_OPEN: "1" }, "30")).not.toBe(0);
      expect(f.commitOf(f.target)).toBe("old");
      expect(f.commitOf(NodePath.join(f.dir, "failed", APP))).toBe("new");
      expect(f.result()).toMatch(/^rolled back new/);
      expect(NodeFS.existsSync(NodePath.join(f.dir, "swap.lock"))).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  it("relaunches the current app untouched when nothing is staged", () => {
    const f = fixture();
    try {
      f.makeApp(f.target, "old", true);
      expect(f.run("new")).toBe(1);
      expect(f.commitOf(f.target)).toBe("old");
      expect(f.result()).toBe("failed new: no staged build");
      expect(f.opened()).toEqual([f.target]);
    } finally {
      f.cleanup();
    }
  });
});

describe("verify script", () => {
  const IDENTITY = {
    appId: "org.example.verify",
    productName: "Verify App",
    baseName: "Verify",
    urlScheme: "verify-app",
    packageName: "verify-app",
    homeDirName: ".verify-app",
    appDataSubdirectory: "Verify App",
    cliName: "verify",
  };

  // The asar layout Electron reads: a size pickle, a header pickle holding JSON, then the files.
  const writeAsar = (path: string, files: Record<string, string>) => {
    type Node = { files: Record<string, Node | { size: number; offset: string }> };
    const header: Node = { files: {} };
    const bodies: Array<Buffer> = [];
    let offset = 0;
    for (const [name, content] of Object.entries(files)) {
      const body = Buffer.from(content);
      const parts = name.split("/");
      let node = header;
      for (const part of parts.slice(0, -1)) {
        node.files[part] ??= { files: {} };
        node = node.files[part] as Node;
      }
      node.files[parts.at(-1)!] = { size: body.length, offset: String(offset) };
      bodies.push(body);
      offset += body.length;
    }
    const json = Buffer.from(JSON.stringify(header));
    const headerPickle = Buffer.alloc(8 + Math.ceil(json.length / 4) * 4);
    headerPickle.writeUInt32LE(headerPickle.length - 4, 0);
    headerPickle.writeUInt32LE(json.length, 4);
    json.copy(headerPickle, 8);
    const sizePickle = Buffer.alloc(8);
    sizePickle.writeUInt32LE(4, 0);
    sizePickle.writeUInt32LE(headerPickle.length, 4);
    NodeFS.writeFileSync(path, Buffer.concat([sizePickle, headerPickle, ...bodies]));
  };

  // The define in any quote a bundler or minifier prints, among stray quotes and templates, all on
  // one line as minified code is.
  const bundled = (
    identity: typeof IDENTITY,
    quote: "double" | "single" | "backtick" = "double",
  ) => {
    const encoded = encodeCompiledIdentity(identity);
    const literal = {
      double: identityDefine(pinnedIdentitySettings(identity)).__Z3_BRAND_IDENTITY__,
      single: `'${encoded}'`,
      backtick: `\`${encoded}\``,
    }[quote];
    return [
      'const a = `x ${y} "z`;',
      "const b = 'it\\'s \"odd';",
      `const id = readCompiledIdentity(${literal});`,
      "const c = `tail ' \"`; // `",
    ].join(" ");
  };

  function verify(input: {
    name?: string;
    bundleId?: string;
    main?: typeof IDENTITY | null;
    server?: typeof IDENTITY | null;
    quote?: "single" | "backtick" | undefined;
    mainCode?: string;
    serverCode?: string;
  }) {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-verify-"));
    try {
      const app = NodePath.join(root, input.name ?? "Verify App.app");
      NodeFS.mkdirSync(NodePath.join(app, "Contents", "Resources"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(app, "Contents", "Info.plist"),
        `<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>${input.bundleId ?? IDENTITY.appId}</string><key>CFBundleURLTypes</key><array><dict><key>CFBundleURLSchemes</key><array><string>verify-app</string></array></dict></array></dict></plist>`,
      );
      const main = input.main === undefined ? IDENTITY : input.main;
      const server = input.server === undefined ? IDENTITY : input.server;
      writeAsar(NodePath.join(app, "Contents", "Resources", "app.asar"), {
        "package.json": "{}",
        "apps/desktop/dist-electron/main.cjs":
          input.mainCode ?? `"use strict";\n${main ? bundled(main, input.quote) : ""}`,
        "apps/server/dist/bin.mjs": "import './chunk.mjs';\n",
        "apps/server/dist/chunk.mjs":
          input.serverCode ?? (server ? bundled(server) : "export {};\n"),
      });
      const identityFile = NodePath.join(root, "identity.json");
      NodeFS.writeFileSync(identityFile, JSON.stringify(IDENTITY));
      const script = NodePath.join(root, "verify-build.cjs");
      NodeFS.writeFileSync(script, VERIFY_SCRIPT);
      const result = NodeChildProcess.spawnSync(process.execPath, [script, app, identityFile], {
        encoding: "utf8",
      });
      return { status: result.status, output: result.stdout + result.stderr };
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  }

  it.each([undefined, "single", "backtick"] as const)(
    "passes an app that carries the identity everywhere (%s quotes)",
    (quote) => {
      expect(verify({ quote })).toEqual({ status: 0, output: "" });
    },
  );

  // The check must accept what the build's own bundler writes, or every update would be refused.
  it.each([false, true])(
    "passes a bundle the real bundler wrote with the identity defined in it (minified: %s)",
    async (minify) => {
      const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-bundle-"));
      try {
        const entry = NodePath.join(root, "entry.ts");
        const brand = NodePath.resolve(
          import.meta.dirname,
          "../../../../../packages/zm-brand/src/index.ts",
        );
        NodeFS.writeFileSync(
          entry,
          `import { compiledIdentity } from ${JSON.stringify(brand)};\nconsole.log(compiledIdentity);\n`,
        );
        const bundle = async (format: "cjs" | "esm", extension: string) => {
          await build({
            config: false,
            logLevel: "silent",
            entry: [entry],
            format,
            outDir: NodePath.join(root, format),
            dts: false,
            minify,
            define: identityDefine(pinnedIdentitySettings(IDENTITY)),
            outExtensions: () => ({ js: extension }),
          });
          return NodeFS.readFileSync(NodePath.join(root, format, `entry${extension}`), "utf8");
        };
        const [mainCode, serverCode] = [await bundle("cjs", ".cjs"), await bundle("esm", ".mjs")];
        expect(verify({ mainCode, serverCode })).toEqual({ status: 0, output: "" });
      } finally {
        NodeFS.rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it.each([
    ["another .app name", { name: "Other.app" }, /named Other\.app, not Verify App\.app/],
    ["another bundle id", { bundleId: "org.example.other" }, /bundle id is org\.example\.other/],
    [
      "another home folder in the main bundle",
      { main: { ...IDENTITY, homeDirName: ".other" } },
      /main bundle has homeDirName ".other", not ".verify-app"/,
    ],
    [
      "another keychain name in the server bundle",
      { server: { ...IDENTITY, baseName: "Other" } },
      /server bundle has baseName "Other"/,
    ],
    ["no identity in the main bundle", { main: null }, /main bundle carries no compiled identity/],
  ])("refuses an app with %s", (_name, input, message) => {
    const result = verify(input);
    expect(result.status).toBe(1);
    expect(result.output).toMatch(message);
  });
});
