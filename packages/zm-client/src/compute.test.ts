import { describe, expect, it } from "vite-plus/test";

import { it as effectIt } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

import { type FleetInput, boxes, endedSessionsBehindPolls, fleet, readBoxes } from "./compute.ts";
import { ZmError } from "./schema.ts";

type Session = FleetInput["sessions"][number];

const NOW = Date.parse("2026-11-04T12:00:00Z");

const session = (address: string, overrides: Partial<Session> = {}): Session => ({
  address,
  id: address.split("/")[1]!,
  machine: address.split("/")[0]!,
  agent: "claude",
  state: "idle",
  managed: false,
  ...overrides,
});

const input = (overrides: Partial<FleetInput>): FleetInput => ({
  status: { machine: "mac", version: "main-1eacf23e722f", ok: true },
  peers: [],
  sessions: [],
  inflight: [],
  projects: [],
  admitted: true,
  me: "ivo",
  now: NOW,
  ...overrides,
});

describe("fleet", () => {
  it("orders machines needing you, then offline, then drifted or full, then the busiest", () => {
    const { machines } = fleet(
      input({
        admitted: false,
        peers: [
          { machine: "dev-01", online: true, version: "main-1eacf23" },
          { machine: "dev-02", online: true, version: "main-0000000" },
          { machine: "dev-03", online: false, last_seen: "2026-11-04T09:00:00Z" },
          { machine: "dev-04", online: true, version: "main-1eacf23" },
          { machine: "dev-05", online: true },
        ],
        sessions: [
          session("dev-04/a", { state: "running" }),
          session("dev-04/b", { state: "running" }),
          session("dev-01/a", { state: "running" }),
          session("dev-05/a", { state: "needs_human" }),
          // Bea's Mac reaches us only through a team project's sessions.
          session("bea-mac/a", {
            state: "idle",
            seen: "2026-11-04T11:59:00Z",
            who: { kind: "human", name: "bea" },
          }),
          session("old-mac/a", { seen: "2026-11-04T08:00:00Z" }),
        ],
      }),
    );
    expect(machines.map((entry) => [entry.machine, entry.online, entry.drift, entry.full])).toEqual(
      [
        ["dev-05", true, false, false],
        ["old-mac", false, false, false],
        ["dev-03", false, false, false],
        ["mac", true, false, true],
        ["dev-02", true, true, false],
        ["dev-04", true, false, false],
        ["dev-01", true, false, false],
        ["bea-mac", true, false, false],
      ],
    );
    expect(machines.find((entry) => entry.machine === "bea-mac")?.person).toBe("bea");
    expect(machines.find((entry) => entry.machine === "dev-03")?.lastSeen).toBe(
      "2026-11-04T09:00:00Z",
    );
  });

  it("folds helpers into one agent row and says what it is on", () => {
    const [mac] = fleet(
      input({
        projects: [{ id: "01P", slug: "harbor" }],
        sessions: [
          // A zm shell hosting claude, which runs a child session and two subagents.
          session("mac/shell", {
            agent: "shell",
            state: "idle",
            term_title: "◐ Psychiatry transcription",
            updated: "2026-11-04T11:00:00Z",
          }),
          session("mac/claude", {
            parent: "mac/shell",
            state: "running",
            project: "01P",
            subagents: [{ state: "running" }, { state: "running" }, { state: "ended" }],
          }),
          session("mac/child", { parent: "mac/claude", state: "needs_human" }),
          session("mac/leased", {
            agent: "codex",
            activity: "mcp__cua__js",
            cwd: "/code/harbor",
            updated: "2026-11-04T11:30:00Z",
          }),
          session("mac/quiet", { cwd: "/code/harbor", updated: "2026-11-04T11:45:00Z" }),
        ],
        inflight: [
          { item: { id: "bd:harbor-1", title: "Fix the pager" }, lease: { holder: "mac/leased" } },
          { item: { id: "bd:harbor-2", title: "Elsewhere" }, lease: { holder: "dev-09/x" } },
        ],
      }),
    ).machines;
    expect(mac).toMatchObject({ machine: "mac", needsYou: 1, running: 0, idle: 2, leases: 1 });
    expect(
      mac!.sessions.map((row) => [
        row.agent,
        row.state,
        row.title,
        row.project,
        row.work,
        row.helpers,
      ]),
    ).toEqual([
      ["claude", "needs_human", "Psychiatry transcription", "harbor", undefined, 3],
      ["claude", "idle", "harbor", undefined, undefined, 0],
      ["codex", "idle", "Fix the pager", undefined, "harbor-1", 0],
    ]);
  });

  it("offers Mezze only where a t3 block is set, through a project this machine may ask in", () => {
    const { machines } = fleet(
      input({
        peers: ["dev-01", "dev-03", "dev-04", "dev-05", "dev-06", "dev-07", "dev-08"].map(
          (machine) => ({
            machine,
            online: true,
          }),
        ),
        presence: {
          machines: [
            {
              machine: "mac",
              stats: {
                memory_used_mb: 30_000,
                memory_total_mb: 48_000,
                disk_free_mb: 200_000,
                disk_total_mb: 900_000,
              },
            },
            // The authority's own row lists no projects; zm remotes names it the authority.
            { machine: "dev-05", stats: { t3_enabled: true } },
            {
              machine: "dev-01",
              projects: ["01MEMBER", "01OWNED"],
              stats: {
                t3_enabled: true,
                t3: { environment_id: "env-dev-01", version: "0.0.30", port: 3773 },
              },
            },
            // Only a project's owner or admin may ask zm to start Z3 there.
            { machine: "dev-03", projects: ["01MEMBER"], stats: { t3_enabled: true } },
            { machine: "dev-04", projects: ["01OWNED"], stats: {} },
            // A member's row first must not hide the owned project a later row of the machine lists.
            {
              machine: "dev-07",
              projects: ["01MEMBER"],
              stats: {
                t3_enabled: true,
                t3: { environment_id: "env-dev-07", version: "0.0.30", port: 3773 },
              },
            },
            { machine: "dev-07", projects: ["01OWNED"], stats: { t3_enabled: true } },
            // The owned row first: a later row's t3 block still names the running server.
            { machine: "dev-08", projects: ["01OWNED"], stats: { t3_enabled: true } },
            {
              machine: "dev-08",
              projects: ["01MEMBER"],
              stats: {
                t3_enabled: true,
                t3: { environment_id: "env-dev-08", version: "0.0.30", port: 3773 },
              },
            },
            // A running Z3 still names its environment, so a saved one joins its machine.
            {
              machine: "dev-06",
              projects: ["01MEMBER"],
              stats: {
                t3_enabled: true,
                t3: { environment_id: "env-dev-06", version: "0.0.30", port: 3773 },
              },
            },
          ],
        },
        remotes: [
          { authority: "dev-05", project: { id: "01OWNED" }, role: "owner" },
          { authority: "dev-09", project: { id: "01MEMBER" }, role: "member" },
        ],
      }),
    );
    expect(Object.fromEntries(machines.map((entry) => [entry.machine, entry.z3]))).toEqual({
      mac: undefined,
      "dev-01": { project: "01OWNED", environmentId: "env-dev-01", version: "0.0.30" },
      "dev-03": {},
      "dev-04": undefined,
      "dev-05": { project: "01OWNED" },
      "dev-06": { environmentId: "env-dev-06", version: "0.0.30" },
      "dev-07": { project: "01OWNED", environmentId: "env-dev-07", version: "0.0.30" },
      "dev-08": { project: "01OWNED", environmentId: "env-dev-08", version: "0.0.30" },
    });
    expect(machines.find((entry) => entry.machine === "mac")).toMatchObject({
      memory: { usedMb: 30_000, totalMb: 48_000 },
      disk: { freeMb: 200_000, totalMb: 900_000 },
    });
  });

  it("keeps each machine's last day of ended top-level sessions, newest first, with how each finished", () => {
    const ended = (address: string, updated: string, overrides: Partial<Session> = {}) =>
      session(address, { state: "ended", updated, ...overrides });
    const { machines } = fleet(
      input({
        projects: [{ id: "p1", slug: "pool" }],
        sessions: [session("dev-01/live", { state: "running" })],
        ended: [
          ended("dev-01/old", "2026-11-03T11:00:00Z"),
          ended("dev-01/child", "2026-11-04T11:59:00Z", { parent: "dev-01/a" }),
          ended("dev-01/a", "2026-11-04T11:00:00Z", {
            project: "p1",
            title: "dogfood run",
            outcome: { kind: "failed", note: "its holder exited" },
          }),
          ended("dev-01/b", "2026-11-04T11:30:00Z", { cwd: "/w/potluck", outcome: { kind: "ok" } }),
          ...["c", "d", "e", "f"].map((id, index) =>
            ended(`dev-01/${id}`, `2026-11-04T0${index + 1}:00:00Z`),
          ),
          // Known only through an ended session: not listed as a machine.
          ended("gone-box/a", "2026-11-04T11:00:00Z"),
        ],
      }),
    );
    const dev01 = machines.find((machine) => machine.machine === "dev-01");
    expect(dev01?.sessions.map((row) => row.address)).toEqual(["dev-01/live"]);
    expect(dev01?.ended?.slice(0, 2)).toEqual([
      {
        address: "dev-01/b",
        agent: "claude",
        state: "ended",
        title: "potluck",
        helpers: 0,
        at: "2026-11-04T11:30:00Z",
        outcome: { kind: "ok" },
      },
      {
        address: "dev-01/a",
        agent: "claude",
        state: "ended",
        title: "dogfood run",
        project: "pool",
        helpers: 0,
        at: "2026-11-04T11:00:00Z",
        outcome: { kind: "failed", note: "its holder exited" },
      },
    ]);
    expect(dev01?.ended?.map((row) => row.address).slice(2)).toEqual([
      "dev-01/f",
      "dev-01/e",
      "dev-01/d",
    ]);
    expect(machines.map((machine) => machine.machine)).not.toContain("gone-box");
    expect(machines.find((machine) => machine.machine === "mac")).not.toHaveProperty("ended");
  });

  it("merges a machine's presence rows, the newest report first", () => {
    const { machines } = fleet(
      input({
        presence: {
          machines: [
            {
              machine: "mac",
              stats: { at: "2026-11-04T11:59:00Z", memory_used_mb: 1, memory_total_mb: 8 },
            },
            {
              machine: "mac",
              stats: {
                at: "2026-11-04T11:59:30Z",
                memory_used_mb: 2,
                disk_free_mb: 5,
                disk_total_mb: 9,
              },
            },
          ],
        },
      }),
    );
    expect(machines[0]).toMatchObject({
      memory: { usedMb: 2, totalMb: 8 },
      disk: { freeMb: 5, totalMb: 9 },
    });
  });
  it("drops memory potluck could not read (sent as -1)", () => {
    const { machines } = fleet(
      input({
        presence: {
          machines: [
            {
              machine: "mac",
              stats: { at: "2026-11-04T11:59:00Z", memory_used_mb: -1, memory_total_mb: -1 },
            },
          ],
        },
      }),
    );
    expect(machines[0]).not.toHaveProperty("memory");
  });
  it("lists a machine known only from presence, up while it reports", () => {
    const { machines } = fleet(
      input({
        presence: {
          machines: [
            { machine: "factory", stats: { at: "2026-11-04T11:59:30Z" } },
            { machine: "old-box", stats: { at: "2026-11-04T10:00:00Z" } },
            // Retired: no report today, or none at all.
            { machine: "gone", stats: { at: "2026-10-01T00:00:00Z" } },
            { machine: "silent" },
          ],
        },
      }),
    );
    expect(machines.map((entry) => [entry.machine, entry.online])).toEqual([
      ["old-box", false],
      ["mac", true],
      ["factory", true],
    ]);
  });
});

describe("boxes", () => {
  it("keeps each machine's lent sizes once, only its live VMs, and its latest standing refusal", () => {
    const found = boxes(
      [
        {
          project: "home",
          targets: [
            {
              name: "mac-c2m4",
              kind: "box",
              host: "mac",
              driver: "tart",
              config: { size: "c2m4" },
              // Its retry time has passed: the host takes work again.
              describe: { host: { refused: { reason: "busy", until: "2026-11-04T11:59:00Z" } } },
            },
            { name: "db", kind: "db", host: "mac", driver: "pg" },
            // A describe of another shape costs only its own host's refusal.
            { name: "odd-c1m2", kind: "box", host: "odd", driver: "tart", describe: { host: "?" } },
          ],
          handles: [
            {
              handle: "box:mac-c2m4/r1",
              target: "mac-c2m4",
              state: "ready",
              actor: "human:zm-runners",
            },
            {
              handle: "box:mac-c2m4/r9",
              target: "mac-c2m4",
              state: "ready",
              // Past its deadline: its host dropped off before zm reaped it.
              expires_at: "2026-11-04T11:30:00Z",
            },
            {
              handle: "box:mac-c2m4/r0",
              target: "mac-c2m4",
              state: "released",
              ended: "2026-11-04T11:00:00Z",
            },
          ],
        },
        {
          project: "pool",
          targets: [
            {
              name: "factory-c4m16",
              kind: "box",
              host: "factory",
              driver: "tart",
              describe: {
                host: { refused: { reason: "no room", until: "2026-11-04T12:05:00Z" } },
              },
            },
            // Another project's view of the same box: listed once, with the real driver.
            {
              name: "factory-c4m16@factory",
              kind: "box",
              host: "factory",
              driver: "remote",
              describe: {
                host: {
                  refused: {
                    reason: "jobs are waiting for a processor core",
                    until: "2026-11-04T12:10:00Z",
                    since: "2026-11-04T11:00:00Z",
                    pushed: 3,
                  },
                },
              },
            },
          ],
          handles: [
            {
              handle: "box:factory-c4m16@factory/r2",
              target: "factory-c4m16@factory",
              state: "acquiring",
              expires_at: "2026-11-04T12:25:00Z",
            },
          ],
        },
      ],
      NOW,
    );
    expect(found.lent).toEqual([
      { host: "factory", size: "c4m16", driver: "tart" },
      { host: "mac", size: "c2m4", driver: "tart" },
      { host: "odd", size: "c1m2", driver: "tart" },
    ]);
    expect(
      found.running.map((run) => [run.host, run.size, run.state, run.holder, run.project]),
    ).toEqual([
      ["mac", "c2m4", "ready", "zm-runners", "home"],
      ["factory", "c4m16", "acquiring", "", "pool"],
    ]);
    expect(found.refused).toEqual([
      {
        host: "factory",
        reason: "jobs are waiting for a processor core",
        until: "2026-11-04T12:10:00Z",
        since: "2026-11-04T11:00:00Z",
        pushed: 3,
      },
    ]);
  });
});

describe("readBoxes", () => {
  const read = (fails: (args: ReadonlyArray<string>) => boolean) =>
    readBoxes(((args: ReadonlyArray<string>) =>
      fails(args)
        ? Effect.fail(new ZmError({ reason: "command_failed", message: "no" }))
        : Effect.succeed(
            args[0] === "project"
              ? [
                  { id: "1", slug: "a" },
                  { id: "2", slug: "b" },
                ]
              : args[0] === "target"
                ? { targets: [{ name: "x-c1m2", kind: "box", host: "h", driver: "tart" }] }
                : { handles: [] },
          )) as never).pipe(Effect.result);

  effectIt.effect("skips a project zm refuses, and fails only when every project does", () =>
    Effect.gen(function* () {
      const some = yield* read((args) => args.includes("--project=a"));
      expect(some._tag === "Success" && some.success.lent).toEqual([
        { host: "h", size: "c1m2", driver: "tart" },
      ]);
      const none = yield* read((args) => args[0] !== "project");
      expect(none._tag).toBe("Failure");
    }),
  );
});

describe("endedSessionsBehindPolls", () => {
  effectIt.effect(
    "answers a poll at once while the read is still running, and reads once a minute",
    () =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        let reads = 0;
        const poll = yield* endedSessionsBehindPolls((() => {
          reads++;
          return Deferred.await(gate).pipe(Effect.as({ sessions: [session("mac/a")] }));
        }) as never);
        expect(yield* poll).toEqual([]);
        expect(yield* poll).toEqual([]);
        yield* Deferred.succeed(gate, undefined);
        expect(reads).toBe(1);
      }),
  );
});
