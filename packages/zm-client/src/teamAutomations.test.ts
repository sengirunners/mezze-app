import { describe, expect, it } from "vite-plus/test";

import {
  buildTeamList,
  teamDeskFoldedByDefault,
  teamDeskOpen,
  teamDeskRollup,
  teamNotes,
  teamRunLine,
  type ZmTeamAutomation,
  type ZmTeamAutomations,
} from "./teamAutomations.ts";

const job = (
  name: string,
  home: string,
  rest: Partial<ZmTeamAutomation> = {},
): ZmTeamAutomation => ({
  id: `${home}:${name}`,
  project: "sengi",
  name,
  owner: null,
  home,
  taskId: `task:${name}`,
  enabled: true,
  desk: null,
  health: {
    state: "healthy",
    lastRunAt: "2026-11-17T09:00:00Z",
    lastRunStatus: "succeeded",
    nextRunAt: "2026-11-18T09:00:00Z",
    asOf: "2026-11-17T09:01:00Z",
  },
  ...rest,
});

const team = (automations: ZmTeamAutomation[], project = "sengi"): ZmTeamAutomations => ({
  thisHome: "mac-b",
  projects: [{ project, automations, truncated: false, error: null }],
});

describe("buildTeamList", () => {
  it("groups by zm's desk, else this machine's file desk, with No desk last", () => {
    const desks = buildTeamList(
      team([
        job("blog post", "mac-a", { desk: "sengi-marketing" }),
        job("disk hygiene", "dev-05"),
        job("newsletter", "mac-b"),
        job("bench", "dev-05", { taskId: "task:newsletter" }),
      ]),
      (taskId) => (taskId === "task:newsletter" ? "sengi-marketing" : null),
    );
    expect(desks.map((desk) => [desk.title, desk.rows.map((row) => row.automation.name)])).toEqual([
      ["Sengi marketing", ["blog post", "newsletter"]],
      ["No desk", ["bench", "disk hygiene"]],
    ]);
    expect(desks[0]?.homes).toBe(2);
  });

  it("flags the same name on two machines of one project, not across projects", () => {
    const desks = buildTeamList(
      {
        thisHome: null,
        projects: [
          team([job("Nightly blog", "mac-a"), job("nightly blog ", "mac-b")]).projects[0]!,
          team([job("nightly blog", "dev-05", { project: "zm" })], "zm").projects[0]!,
        ],
      },
      () => null,
    );
    const rows = desks.flatMap((desk) => desk.rows);
    expect(rows.map((row) => [row.automation.home, row.alsoOn])).toEqual([
      ["dev-05", []],
      ["mac-a", ["mac-b"]],
      ["mac-b", ["mac-a"]],
    ]);
    expect(desks[0]?.duplicates).toBe(1);
    expect(teamDeskRollup(desks[0]!, Date.parse("2026-11-17T12:00:00Z"))).toBe(
      "3 jobs · 3 machines · 1 job on more than one machine",
    );
  });
});

describe("a large desk", () => {
  const now = Date.parse("2026-11-17T12:00:00Z");
  const desk = (rows: ZmTeamAutomation[]) => buildTeamList(team(rows), () => null)[0]!;
  const forty = Array.from({ length: 40 }, (_, at) => job(`job ${at}`, "mac-a"));

  it("folds to one line with its job and failing counts, and opens on tap", () => {
    const failing = [
      ...forty.slice(1),
      job("job 0", "mac-a", {
        health: { ...job("a", "x").health!, lastRunStatus: "failed" },
      }),
    ];
    expect(teamDeskRollup(desk(failing), now)).toBe("40 jobs, 1 failing · 1 machine");
    expect(teamDeskRollup(desk(forty), now)).toBe("40 jobs · 1 machine");
    expect(teamDeskFoldedByDefault(desk(failing))).toBe(true);
    expect(teamDeskOpen(desk(failing), new Set())).toBe(false);
    expect(teamDeskOpen(desk(failing), new Set([desk(failing).key]))).toBe(true);
  });

  it("counts a machine that reports not healthy, not a paused job or a stale post", () => {
    const rows = [
      job("a", "m", { health: { ...job("a", "m").health!, state: "degraded" } }),
      job("b", "m", { enabled: false }),
      job("c", "m", { health: { ...job("c", "m").health!, asOf: "2026-11-01T00:00:00Z" } }),
      job("d", "m"),
    ];
    expect(teamDeskRollup(desk(rows), now)).toBe("4 jobs, 1 failing · 1 machine");
  });

  it("leaves a small desk open until it is tapped shut", () => {
    const small = desk(forty.slice(0, 3));
    expect(teamDeskFoldedByDefault(small)).toBe(false);
    expect(teamDeskOpen(small, new Set())).toBe(true);
    expect(teamDeskOpen(small, new Set([small.key]))).toBe(false);
  });
});

describe("teamRunLine", () => {
  const now = Date.parse("2026-11-17T12:00:00Z");
  const health = (rest: Partial<NonNullable<ZmTeamAutomation["health"]>>) =>
    job("a", "x", { health: { ...job("a", "x").health!, ...rest } });

  it("times a run, drops a next firing already past, and says when a post is stale", () => {
    expect(teamRunLine(job("a", "x"), now)).toEqual({
      text: "Worked",
      at: "2026-11-17T09:00:00Z",
      next: "2026-11-18T09:00:00Z",
      tone: "ok",
    });
    expect(teamRunLine(health({ nextRunAt: "2026-11-17T10:00:00Z" }), now).next).toBeNull();
    expect(teamRunLine(health({ state: "unapplied" }), now)).toMatchObject({
      text: "Its machine couldn't apply it",
      at: null,
      tone: "warning",
    });
    expect(teamRunLine(health({ asOf: "2026-11-10T09:00:00Z" }), now)).toMatchObject({
      at: null,
      next: null,
      tone: "muted",
    });
    expect(teamRunLine(job("a", "x", { health: null }), now).text).toBe(
      "Its machine hasn't reported yet",
    );
    expect(teamRunLine(job("a", "x", { enabled: false }), now).text).toBe("Paused");
  });

  it("says no run is recorded, in neutral tone, when a healthy post carries no run", () => {
    expect(teamRunLine(health({ lastRunAt: null, lastRunStatus: null }), now)).toEqual({
      text: "No run recorded",
      at: null,
      next: "2026-11-18T09:00:00Z",
      tone: "muted",
    });
    // A run time without a status is still a run on record.
    expect(teamRunLine(health({ lastRunStatus: null }), now)).toMatchObject({
      text: "Ran",
      at: "2026-11-17T09:00:00Z",
      tone: "ok",
    });
  });
});

describe("teamNotes", () => {
  it("says one line when every project fails alike, and names a cut list", () => {
    const failing = (project: string) => ({
      project,
      automations: [],
      truncated: false,
      error: "Update zm.",
    });
    expect(teamNotes({ thisHome: null, projects: [failing("a"), failing("b")] })).toEqual([
      "Couldn't read the team's jobs: Update zm.",
    ]);
    expect(
      teamNotes({
        thisHome: null,
        projects: [
          { project: "sengi", automations: [job("a", "x")], truncated: true, error: null },
        ],
      }),
    ).toEqual(["Showing the first 1 of sengi's jobs."]);
  });
});
