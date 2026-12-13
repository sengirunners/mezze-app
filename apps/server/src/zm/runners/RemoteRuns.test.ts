// oxlint-disable effecttsgo/node-builtin-import -- a fake crabbox executable and a real git checkout.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as ServerConfig from "../../config.ts";
import * as RemoteRuns from "./RemoteRuns.ts";

/**
 * Records each call's argv. Files in the test folder switch behaviors: `brokered`, `warmup-fail`,
 * `dead-lease`, and `hang` (writes to the `started` FIFO, never finishes); stopping `cbx_stuck`
 * fails. Otherwise `run` runs the argv after `--` from the checkout's top.
 */
const fakeCrabbox = (dir: string) => `#!/usr/bin/env node
const fs = require("node:fs");
const cp = require("node:child_process");
const at = (name) => ${JSON.stringify(dir)} + "/" + name;
const argv = process.argv.slice(2);
const flag = (name) => argv[argv.indexOf(name) + 1];
fs.appendFileSync(at("calls"), JSON.stringify(argv) + "\\n");
if (argv[0] === "warmup") {
  const n = fs.readFileSync(at("calls"), "utf8").split('["warmup"').length - 1;
  const id = "cbx_00000000000" + n;
  const slug = flag("--slug");
  if (fs.existsSync(at("brokered")) || fs.existsSync(at("warmup-fail"))) {
    console.log("leased " + id + " slug=" + slug + " server=s1 via coordinator");
  }
  if (fs.existsSync(at("warmup-fail"))) process.exit(1);
  console.log("leased " + id + " slug=" + slug + " provider=fake server=s1 idle_timeout=15m");
  console.log("warmup complete total=1s");
  console.error(JSON.stringify({ provider: "fake", leaseId: id, slug, totalMs: 1000, exitCode: 0 }));
} else if (argv[0] === "run") {
  if (fs.existsSync(at("hang"))) {
    fs.writeFileSync(at("started"), "started\\n");
    setInterval(() => {}, 1 << 30);
  } else if (fs.existsSync(at("dead-lease"))) {
    console.error("lease " + flag("--id") + " expired");
    process.exit(4);
  } else {
    const command = argv.slice(argv.indexOf("--") + 1);
    const top = cp.execFileSync("git", ["rev-parse", "--show-toplevel"]).toString().trim();
    const exitCode = cp.spawnSync(command[0], command.slice(1), { cwd: top, stdio: "inherit" }).status;
    console.error(JSON.stringify({ provider: "fake", leaseId: flag("--id"), exitCode, ...(exitCode ? { errorKind: "command-exit" } : {}) }));
    process.exit(exitCode);
  }
} else if (argv[0] === "stop" && flag("--id") === "cbx_stuck") {
  process.exit(1);
}
`;

const layerFor = (dir: string) =>
  ServerConfig.layerTest(dir, { prefix: "z3-remote-runs-test-" }).pipe(
    Layer.provideMerge(NodeServices.layer),
  );

const setup = () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-remote-runs-"));
  const repo = NodePath.join(dir, "repo");
  NodeFS.mkdirSync(NodePath.join(repo, "sub"), { recursive: true });
  NodeChildProcess.execFileSync("git", ["init", "-q"], { cwd: repo });
  NodeFS.writeFileSync(NodePath.join(repo, "sub", "file.txt"), "in sub\n");
  const crabbox = NodePath.join(dir, "crabbox");
  NodeFS.writeFileSync(crabbox, fakeCrabbox(dir), { mode: 0o755 });
  const calls = () =>
    NodeFS.readFileSync(NodePath.join(dir, "calls"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Array<string>);
  const touch = (name: string) => NodeFS.writeFileSync(NodePath.join(dir, name), "");
  const untouch = (name: string) => NodeFS.rmSync(NodePath.join(dir, name));
  const cleanup = Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true }));
  return { dir, repo, crabbox, calls, touch, untouch, cleanup };
};

const ledgerRefs = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const text = NodeFS.readFileSync(NodePath.join(config.stateDir, RemoteRuns.LEDGER_FILE), "utf8");
  return (JSON.parse(text) as Array<{ ref: string }>).map(({ ref }) => ref);
});

const stop = (id: string) => ["stop", "--provider", "fake", "--id", id];

it.live("remote_run warms a crabbox lease, reuses it, and stops it", () => {
  const { repo, crabbox, calls, touch, untouch, cleanup } = setup();
  const base = { cwd: NodePath.join(repo, "sub"), maxMinutes: 5 };

  return Effect.gen(function* () {
    const lastLease = yield* Effect.gen(function* () {
      const runs = yield* RemoteRuns.make({ crabbox });

      // Quotes, a newline and flag-looking words: one argument to crabbox, run only remotely.
      const hostile = `cat file.txt; printf '%s|' "--provider x" 'a b'\necho "$0"; exit 3`;
      const first = yield* runs.run({
        ...base,
        provider: "hetzner",
        machineClass: "beast",
        keepWarm: true,
        command: hostile,
      });
      expect(first).toMatchObject({
        exitCode: 3,
        provider: "fake",
        leaseId: "cbx_000000000001",
        reusedLease: false,
        leaseEnded: false,
      });
      expect(first.output).toBe("in sub\n--provider x|a b|remote_run\n");
      expect(NodeFS.readFileSync(first.logPath, "utf8")).toMatch(
        /^in sub\n--provider x\|a b\|remote_run\n\{"provider":"fake".*\}\n$/,
      );
      const [warmup, run] = calls();
      expect(warmup).toEqual([
        "warmup",
        "--provider",
        "hetzner",
        "--class",
        "beast",
        "--slug",
        expect.stringMatching(/^z3-[0-9a-f]{8}-[0-9a-z]+$/),
        "--keep",
        "--idle-timeout",
        "15m",
        "--timing-json",
      ]);
      expect(first.slug).toBe(warmup?.[6]);
      expect(run).toEqual([
        "run",
        "--id",
        "cbx_000000000001",
        "--provider",
        "fake",
        "--timing-json",
        "--",
        "sh",
        "-c",
        'cd -- "./$1" && eval "$2"',
        "remote_run",
        "sub/",
        hostile,
      ]);
      // The ledger holds the lease by id, no longer by the warmup's slug.
      expect(yield* ledgerRefs).toEqual(["cbx_000000000001"]);

      const second = yield* runs.run({
        ...base,
        provider: "hetzner",
        machineClass: "beast",
        keepWarm: false,
        command: "true",
      });
      expect(second).toMatchObject({
        exitCode: 0,
        leaseId: "cbx_000000000001",
        reusedLease: true,
        leaseEnded: true,
      });
      expect(calls().filter(([verb]) => verb === "warmup")).toHaveLength(1);
      expect(calls().at(-1)).toEqual(stop("cbx_000000000001"));
      expect(yield* ledgerRefs).toEqual([]);

      // A reused lease crabbox already expired is crabbox's failure, not the command's exit 4.
      yield* runs.run({ ...base, keepWarm: true, command: "true" });
      touch("dead-lease");
      const dead = yield* runs.run({ ...base, keepWarm: true, command: "true" }).pipe(Effect.flip);
      expect(dead.message).toMatch(/^crabbox run failed \(exit 4\), not the command;/);
      expect(dead.message).toContain("lease cbx_000000000002 expired");
      expect(calls().at(-1)).toEqual(stop("cbx_000000000002"));
      untouch("dead-lease");

      const third = yield* runs.run({ ...base, keepWarm: true, command: "true" });
      expect(third).toMatchObject({ leaseId: "cbx_000000000003", reusedLease: false });
      expect(calls().at(-1)?.[0]).toBe("run");
      return third.leaseId;
    }).pipe(Effect.scoped);

    // Closing the service stops the lease it kept warm.
    expect(calls().at(-1)).toEqual(stop(lastLease));
    expect(yield* ledgerRefs).toEqual([]);
  }).pipe(Effect.provide(layerFor(repo)), Effect.ensuring(cleanup));
});

it.live("remote_run reads a brokered warmup's lease from its timing record", () => {
  const { repo, crabbox, calls, touch, untouch, cleanup } = setup();
  return Effect.gen(function* () {
    const runs = yield* RemoteRuns.make({ crabbox });

    touch("brokered");
    const brokered = yield* runs.run({
      cwd: repo,
      command: "true",
      maxMinutes: 5,
      keepWarm: false,
    });
    expect(brokered).toMatchObject({ provider: "fake", leaseId: "cbx_000000000001", exitCode: 0 });
    untouch("brokered");

    // Leased, then failed with no record: the lease is stopped by id, with no provider known.
    touch("warmup-fail");
    const failed = yield* runs
      .run({ cwd: repo, command: "true", maxMinutes: 5, keepWarm: true })
      .pipe(Effect.flip);
    expect(failed.message).toMatch(/^crabbox warmup failed \(exit 1\)/);
    expect(calls().at(-1)).toEqual(["stop", "--id", "cbx_000000000002"]);
    expect(yield* ledgerRefs).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layerFor(repo)), Effect.ensuring(cleanup));
});

it.effect("remote_run stops the lease when the command runs past maxMinutes", () => {
  const { dir, repo, crabbox, calls, touch, cleanup } = setup();
  NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "started")]);
  return Effect.gen(function* () {
    const runs = yield* RemoteRuns.make({ crabbox });
    touch("hang");
    const fiber = yield* runs
      .run({ cwd: repo, command: "true", maxMinutes: 1, keepWarm: true })
      .pipe(Effect.flip, Effect.forkChild);
    // Opening the FIFO waits for the fake's write, so the run is in flight before time moves.
    yield* Effect.promise(() => NodeFS.promises.readFile(NodePath.join(dir, "started")));
    yield* TestClock.adjust("1 minute");
    const error = yield* Fiber.join(fiber);
    expect(error.message).toMatch(/^The command ran past 1 minutes;/);
    expect(calls().at(-1)).toEqual(stop("cbx_000000000001"));
  }).pipe(Effect.scoped, Effect.provide(layerFor(repo)), Effect.ensuring(cleanup));
});

it.effect("remote_run stops leases a crash left in the ledger, keeping the ones it cannot", () => {
  const { repo, crabbox, calls, cleanup } = setup();
  return Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    NodeFS.mkdirSync(config.stateDir, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(config.stateDir, RemoteRuns.LEDGER_FILE),
      JSON.stringify([
        { ref: "cbx_old", provider: "fake", at: 0 },
        { ref: "z3-abcdef12-pending", at: 0 },
        { ref: "cbx_stuck", provider: "fake", at: 0 },
      ]),
    );
    const runs = yield* RemoteRuns.make({ crabbox });
    yield* runs.recovered;
    expect(
      calls()
        .map((call) => call.join(" "))
        .toSorted(),
    ).toEqual([
      "stop --id z3-abcdef12-pending",
      "stop --provider fake --id cbx_old",
      "stop --provider fake --id cbx_stuck",
    ]);
    expect(yield* ledgerRefs).toEqual(["cbx_stuck"]);
  }).pipe(Effect.scoped, Effect.provide(layerFor(repo)), Effect.ensuring(cleanup));
});

it.live("remote_run says how to install crabbox when it is missing", () => {
  const { dir, repo, cleanup } = setup();
  return Effect.gen(function* () {
    const runs = yield* RemoteRuns.make({ crabbox: NodePath.join(dir, "no-crabbox") });
    const error = yield* runs
      .run({ cwd: repo, command: "true", maxMinutes: 1, keepWarm: true })
      .pipe(Effect.flip);
    expect(error.message).toBe(RemoteRuns.INSTALL_HINT);
  }).pipe(Effect.scoped, Effect.provide(layerFor(repo)), Effect.ensuring(cleanup));
});
