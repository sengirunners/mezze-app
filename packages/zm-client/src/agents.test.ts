import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { agentBoard, agentFacets, joinAgents, STUCK_AFTER_MS } from "./agents.ts";
import type { ZmAgent, ZmSession } from "./schema.ts";

const NOW = Date.parse("2026-11-05T05:00:00Z");
const ago = (minutes: number) => DateTime.formatIso(DateTime.makeUnsafe(NOW - minutes * 60_000));

const agent = (address: string, overrides: Partial<ZmAgent> = {}): ZmAgent => ({
  address,
  machine: address.split("/")[0] ?? "mac",
  agent: "claude",
  state: "idle",
  managed: false,
  updated: ago(1),
  work: [],
  ...overrides,
});

const shape = (sections: ReturnType<typeof agentBoard>) =>
  sections.map((section) => ({
    [section.label]: section.rows.map(function tree(row): unknown {
      return row.children.length === 0
        ? row.agent.address
        : { [row.agent.address]: row.children.map(tree) };
    }),
  }));

describe("joinAgents", () => {
  it("gives each session the work it leases, its project's slug and a clean activity", () => {
    const session = (overrides: Partial<ZmSession> & Pick<ZmSession, "address">): ZmSession => ({
      id: overrides.address,
      machine: "mac",
      agent: "claude",
      state: "running",
      managed: false,
      ...overrides,
    });
    const agents = joinAgents({
      sessions: [
        session({
          address: "mac/a",
          project: "P1",
          cwd: "/code/harbor",
          term_title: "✳ Claude Code",
        }),
        session({ address: "mac/b", project: "none", term_title: "◑ Harbor rescue" }),
      ],
      inflight: [
        {
          item: { id: "bd:x-1", title: "Old", body: "long" },
          lease: { holder: "mac/a", claimed: ago(30) },
        },
        { item: { id: "bd:x-2", title: "New" }, lease: { holder: "mac/a", claimed: ago(5) } },
        { item: { id: "bd:x-3", title: "Unleased" } },
      ],
      projects: [{ id: "P1", slug: "harbor" }],
    });
    expect(agents).toEqual([
      {
        address: "mac/a",
        machine: "mac",
        agent: "claude",
        state: "running",
        managed: false,
        project: "harbor",
        folder: "harbor",
        work: [
          { id: "bd:x-2", title: "New", claimed: ago(5) },
          { id: "bd:x-1", title: "Old", claimed: ago(30) },
        ],
      },
      {
        address: "mac/b",
        machine: "mac",
        agent: "claude",
        state: "running",
        managed: false,
        activity: "Harbor rescue",
        work: [],
      },
    ]);
  });
});

describe("agentBoard", () => {
  it("orders needs you, working, stuck, idle, and calls a quiet running agent stuck", () => {
    const quiet = STUCK_AFTER_MS / 60_000 + 1;
    const board = agentBoard(
      [
        agent("mac/idle-old", { updated: ago(90) }),
        agent("mac/idle-new", { updated: ago(2) }),
        agent("mac/working", { state: "running", activity_at: ago(1) }),
        agent("mac/updated", { state: "running", activity_at: ago(90), updated: ago(3) }),
        agent("mac/stuck-long", { state: "running", updated: ago(quiet + 60) }),
        agent("mac/stuck", { state: "running", updated: ago(quiet) }),
        agent("mac/shell", { agent: "shell", state: "running", updated: ago(quiet) }),
        agent("mac/asks-later", { state: "needs_human", activity_at: ago(1) }),
        agent("mac/asks-first", { state: "needs_human", updated: ago(10) }),
      ],
      NOW,
    );
    expect(shape(board)).toEqual([
      { "Needs you": ["mac/asks-first", "mac/asks-later"] },
      { Working: ["mac/working", "mac/updated"] },
      { Stuck: ["mac/stuck-long", "mac/stuck"] },
      { Idle: ["mac/idle-new", "mac/shell", "mac/idle-old"] },
    ]);
    expect(board[1]?.rows[0]?.since).toBeUndefined();
  });

  it("never calls a lane that reports no activity stuck, nor sinks its dispatcher", () => {
    const board = agentBoard(
      [
        agent("mac/fresh", { state: "running", activity_at: ago(1) }),
        agent("mac/quiet-lane", { parent: "mac/fresh", state: "running", updated: ago(40) }),
        agent("mac/old", { updated: ago(90) }),
        agent("mac/old-lane", { parent: "mac/old", state: "running", updated: ago(40) }),
        agent("mac/waiting", { updated: ago(90) }),
        agent("mac/stalled-lane", {
          parent: "mac/waiting",
          state: "running",
          activity_at: ago(40),
          updated: ago(40),
        }),
      ],
      NOW,
    );
    expect(shape(board)).toEqual([
      { Working: [{ "mac/fresh": ["mac/quiet-lane"] }] },
      { Stuck: [{ "mac/waiting": ["mac/stalled-lane"] }] },
      { Idle: [{ "mac/old": ["mac/old-lane"] }] },
    ]);
  });

  it("nests lanes under their dispatcher, in the section of the tree's most urgent member", () => {
    const board = agentBoard(
      [
        agent("mac/dispatcher"),
        agent("mac/lane-1", { parent: "mac/dispatcher", state: "running", activity_at: ago(1) }),
        agent("mac/lane-2", { parent: "mac/dispatcher", state: "needs_human" }),
        agent("mac/orphan", { parent: "gone/x" }),
        agent("mac/loop-a", { parent: "mac/loop-b" }),
        agent("mac/loop-b", { parent: "mac/loop-a" }),
      ],
      NOW,
    );
    expect(shape(board)).toEqual([
      { "Needs you": [{ "mac/dispatcher": ["mac/lane-2", "mac/lane-1"] }] },
      { Idle: ["mac/orphan", { "mac/loop-a": ["mac/loop-b"] }] },
    ]);
    expect(board[0]?.count).toBe(3);
  });

  it("shows a zm terminal running one agent as that agent, attached through the terminal", () => {
    const board = agentBoard(
      [
        agent("mac/term", {
          agent: "shell",
          managed: true,
          activity: "Fix login",
          work: [{ id: "bd:x-1", title: "Login bug", claimed: ago(4) }],
        }),
        agent("mac/claude", { parent: "mac/term", state: "running", activity_at: ago(1) }),
        agent("mac/lane", { parent: "mac/claude" }),
        agent("mac/bare", { agent: "shell", managed: true }),
        agent("mac/pipe", { managed: true, pipe: true }),
        agent("mac/unmanaged"),
      ],
      NOW,
    );
    const [working, idle] = board;
    const row = working?.rows[0];
    expect({
      address: row?.agent.address,
      attach: row?.attach,
      title: row?.title,
      activity: row?.agent.activity,
      since: row?.since,
      children: row?.children.map((child) => child.agent.address),
    }).toEqual({
      address: "mac/claude",
      attach: "mac/term",
      title: "Login bug",
      activity: "Fix login",
      since: ago(4),
      children: ["mac/lane"],
    });
    expect(idle?.rows.map((entry) => [entry.agent.address, entry.attach])).toEqual([
      ["mac/bare", "mac/bare"],
      ["mac/pipe", undefined],
      ["mac/unmanaged", undefined],
    ]);
  });

  it("filters by project, machine and words across title, work and machine", () => {
    const agents = [
      agent("mac/a", { project: "zm", work: [{ id: "bd:zm-1", title: "Agents surface" }] }),
      agent("dev-01/b", { project: "zm", activity: "Run the tests" }),
      agent("dev-01/c", { project: "harbor" }),
    ];
    const addresses = (filter: Parameters<typeof agentBoard>[2]) =>
      agentBoard(agents, NOW, filter).flatMap((section) =>
        section.rows.map((row) => row.agent.address),
      );
    expect(addresses({ project: "zm" })).toEqual(["mac/a", "dev-01/b"]);
    expect(addresses({ machine: "dev-01", project: "zm" })).toEqual(["dev-01/b"]);
    expect(addresses({ query: "zm-1" })).toEqual(["mac/a"]);
    expect(addresses({ query: "dev-01 tests" })).toEqual(["dev-01/b"]);
    expect(agentFacets(agents, "mac")).toEqual({
      projects: [
        { value: "zm", count: 2 },
        { value: "harbor", count: 1 },
      ],
      machines: [
        { value: "mac", count: 1 },
        { value: "dev-01", count: 2 },
      ],
    });
  });
});
