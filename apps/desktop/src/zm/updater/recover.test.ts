// oxlint-disable effecttsgo/node-builtin-import -- runs the recovery against fake apps in a temp directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { isSwapRunning, settleDeadSwap } from "./recover.ts";

function fixture(launched?: string) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-recover-"));
  const dir = NodePath.join(root, "updater");
  const target = NodePath.join(root, "Applications", "Z3 Code.app");
  const app = (path: string, commit: string) => {
    NodeFS.mkdirSync(path, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(path, "commit"), commit);
  };
  app(target, "new");
  app(`${target}.outgoing`, "old");
  NodeFS.mkdirSync(dir, { recursive: true });
  if (launched !== undefined) NodeFS.writeFileSync(NodePath.join(dir, "launched"), `${launched}\n`);
  const commitAt = (path: string) => NodeFS.readFileSync(NodePath.join(path, "commit"), "utf8");
  return {
    root,
    dir,
    target,
    commitAt,
    cleanup: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
}

describe("settleDeadSwap", () => {
  it("keeps the previous app as the backup once the new build has proven itself", () => {
    const f = fixture("new");
    try {
      const settle = () =>
        settleDeadSwap({ dir: f.dir, target: f.target, commit: "new", swapIsRunning: false });
      expect(settle()).toBe("kept");
      expect(f.commitAt(f.target)).toBe("new");
      expect(f.commitAt(NodePath.join(f.dir, "previous", "Z3 Code.app"))).toBe("old");
      expect(NodeFS.existsSync(`${f.target}.outgoing`)).toBe(false);
      expect(NodeFS.readFileSync(NodePath.join(f.dir, "swap-result"), "utf8")).toBe(
        "installed new\n",
      );
      expect(settle()).toBe("none");
    } finally {
      f.cleanup();
    }
  });

  it("puts the previous app back when a second start finds the new build still unproven", () => {
    const f = fixture();
    try {
      const settle = () =>
        settleDeadSwap({ dir: f.dir, target: f.target, commit: "new", swapIsRunning: false });
      expect(settle()).toBe("waiting");
      expect(f.commitAt(f.target)).toBe("new");
      expect(settle()).toBe("rolled back");
      expect(f.commitAt(f.target)).toBe("old");
      expect(f.commitAt(NodePath.join(f.dir, "failed", "Z3 Code.app"))).toBe("new");
      expect(NodeFS.readdirSync(NodePath.dirname(f.target))).toEqual(["Z3 Code.app"]);
      expect(NodeFS.readFileSync(NodePath.join(f.dir, "swap-result"), "utf8")).toBe(
        "rolled back new\n",
      );
    } finally {
      f.cleanup();
    }
  });

  it("leaves everything to a swap that is still running, and to a finished one", () => {
    const f = fixture();
    try {
      expect(
        settleDeadSwap({ dir: f.dir, target: f.target, commit: "new", swapIsRunning: true }),
      ).toBe("none");
      NodeFS.rmSync(`${f.target}.outgoing`, { recursive: true });
      expect(
        settleDeadSwap({ dir: f.dir, target: f.target, commit: "new", swapIsRunning: false }),
      ).toBe("none");
      expect(NodeFS.existsSync(NodePath.join(f.dir, "unproven-boot"))).toBe(false);
    } finally {
      f.cleanup();
    }
  });
});

describe("settleDeadSwap after a kill between the exchange and the move aside", () => {
  const exchanged = (marker: string | null, withIncoming = true) => {
    const f = fixture();
    NodeFS.rmSync(`${f.target}.outgoing`, { recursive: true });
    if (withIncoming) {
      NodeFS.mkdirSync(`${f.target}.incoming`, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(`${f.target}.incoming`, "commit"), "old");
    }
    if (marker !== null) NodeFS.writeFileSync(NodePath.join(f.dir, "exchanging"), `${marker}\n`);
    const settle = (commit = "new") =>
      settleDeadSwap({ dir: f.dir, target: f.target, commit, swapIsRunning: false });
    return { ...f, settle, marked: () => NodeFS.existsSync(NodePath.join(f.dir, "exchanging")) };
  };

  it("files the previous app as the backup when the marker names the running build", () => {
    const f = exchanged("new");
    try {
      expect(f.settle()).toBe("waiting");
      expect(f.commitAt(`${f.target}.outgoing`)).toBe("old");
      expect(NodeFS.existsSync(`${f.target}.incoming`)).toBe(false);
      expect(f.marked()).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  it("only clears the marker when it names another build, since nothing was exchanged", () => {
    const f = exchanged("newer");
    try {
      expect(f.settle()).toBe("none");
      expect(NodeFS.existsSync(`${f.target}.incoming`)).toBe(true);
      expect(NodeFS.existsSync(`${f.target}.outgoing`)).toBe(false);
      expect(f.marked()).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  it("only clears the marker when there is no previous app beside the new one", () => {
    const f = exchanged("new", false);
    try {
      expect(f.settle()).toBe("none");
      expect(f.marked()).toBe(false);
    } finally {
      f.cleanup();
    }
  });
});

describe("isSwapRunning", () => {
  it.each([
    ["a live swap.sh", "/bin/sh /x/updater/swap.sh /x/updater /App 1 abc", true],
    ["another process that reused the pid", "/usr/bin/some-other-tool", false],
    ["a pid no process has", null, false],
  ])("is %s", (_name, command, running) => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-lock-"));
    try {
      NodeFS.symlinkSync("4242", NodePath.join(root, "swap.lock"));
      expect(isSwapRunning(root, () => command)).toBe(running);
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });

  it("reads the pid file in the lock folder an older swap script made", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-lock-"));
    try {
      NodeFS.mkdirSync(NodePath.join(root, "swap.lock"));
      NodeFS.writeFileSync(NodePath.join(root, "swap.lock", "pid"), "4242\n");
      expect(isSwapRunning(root, () => "/bin/sh /x/swap.sh")).toBe(true);
      expect(isSwapRunning(root, () => null)).toBe(false);
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });

  it("is false without a lock", () => {
    expect(isSwapRunning(NodePath.join(NodeOS.tmpdir(), "z3-no-such-dir"), () => "swap.sh")).toBe(
      false,
    );
  });
});
