import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  attentionOf,
  type AutomationItem,
  buildAutomationList,
  noopNote,
  plainSchedule,
  shareNote,
  plainStatus,
} from "./automationList.ts";
import { type AutomationRun, AutomationSummary } from "./automations.ts";

const decodeSummary = Schema.decodeSync(AutomationSummary);

const run = (status: AutomationRun["status"]): AutomationRun => ({
  id: `run-${status}`,
  taskId: "t",
  trigger: "scheduled",
  status,
  startedAt: "2026-11-05T09:00:00Z",
  endedAt: null,
  threadId: null,
  result: null,
  error: null,
  url: null,
  createdBy: "user",
});

const item = (
  title: string,
  summary: Partial<AutomationSummary> = {},
  rest: Partial<AutomationItem> = {},
): AutomationItem => ({
  taskId: title,
  title,
  enabled: true,
  once: false,
  projectName: "harbor",
  blockedByPolicy: null,
  ...rest,
  summary: {
    taskId: title,
    title,
    description: null,
    labels: [],
    family: null,
    action: "report",
    scheduleText: null,
    target: null,
    owner: null,
    health: "healthy",
    failureStreak: 0,
    autoPausedAt: null,
    incidentAt: null,
    digest: null,
    runs: [run("succeeded")],
    ...summary,
  },
});

const owned = (title: string, owner: Partial<AutomationSummary>) =>
  item(title, {
    labels: ["watchdogs"],
    health: "degraded",
    failureStreak: 1,
    runs: [run("failed")],
    ...owner,
  });

const ITEMS = [
  item("pr gate: flags", { labels: ["tests"], family: "PR gates" }),
  item("pr gate: title", { labels: ["tests"], family: "PR gates", runs: [run("failed")] }),
  item("pr gate: migrations", { labels: ["tests"], family: "PR gates" }),
  item("e2e", { labels: ["tests", "nightly"], family: "Nightly suite", desk: "release-desk" }),
  item("sentry triage", {
    labels: ["agents"],
    target: "zm:dev-05",
    runs: [run("running")],
    desk: "sengi-marketing",
  }),
  item("night triage", { labels: ["agents"], health: "degraded", failureStreak: 2 }),
  item("backups", { labels: ["upkeep"], health: "paused" }, { enabled: false }),
  item("broker", { labels: ["upkeep"], health: "paused" }, { enabled: false, once: true }),
  item(
    "resume tracker",
    { labels: ["upkeep"], health: "paused", failureStreak: 1, runs: [run("failed")] },
    { enabled: false, once: true },
  ),
  item(
    "deploy",
    {
      labels: ["upkeep"],
      health: "paused",
      failureStreak: 3,
      autoPausedAt: "2026-11-05T10:00:00Z",
      runs: [run("failed")],
    },
    { enabled: false },
  ),
  item(
    "old digest",
    { labels: ["upkeep"], health: "paused", failureStreak: 2, runs: [run("failed")] },
    { enabled: false },
  ),
  item(
    "webhook relay",
    { labels: ["upkeep"], health: "paused" },
    {
      enabled: false,
      blockedByPolicy: "Webhooks are off here.",
    },
  ),
  // Failing, with someone on it: a signal's bead, a bead holding it, an ask, a fix agent.
  owned("canary", { reportingTo: "harbor-ab1" }),
  owned("escape", { heldBy: "harbor-ab2" }),
  owned("ios", { askId: "ask-3" }),
  owned("bench", { fixThreadId: "thread-2" }),
  item("runner pool", { labels: ["services"] }),
  item("stray", { labels: ["misc"] }, { projectName: "zm-core" }),
];

describe("buildAutomationList", () => {
  it("puts jobs needing a person first and groups the rest by purpose with families folded", () => {
    const list = buildAutomationList(ITEMS, { groupBy: "purpose", label: null });
    // A person's pause (whatever failed before it), a blocked job that is off and a one-time job
    // that ran are not a person's problem; failures are, unless a bead or an ask owns them.
    expect(list.needsYou.map((entry) => entry.title)).toEqual([
      "bench",
      "deploy",
      "night triage",
      "resume tracker",
    ]);
    expect(
      list.needsYou
        .map((entry) => plainStatus(entry).text)
        .concat(
          ["backups", "broker"].map(
            (title) =>
              plainStatus(ITEMS.find((entry) => entry.title === title) as AutomationItem).text,
          ),
        ),
    ).toEqual([
      "Failed",
      "Stopped after failing 3 times in a row",
      "Worked",
      "Paused",
      "Paused",
      "Done",
    ]);
    expect(list.services.map((entry) => entry.title)).toEqual(["runner pool"]);
    expect(
      list.groups.map((group) => [
        group.title,
        group.rollup,
        group.entries.map((entry) =>
          entry.kind === "family" ? `${entry.family} (${entry.items.length})` : entry.item.title,
        ),
      ]),
    ).toEqual([
      ["Tests", "PR gates 2/3 · 1 job green", ["e2e", "PR gates (3)"]],
      ["Watchdogs", "3 of 3 failing", ["canary", "escape", "ios"]],
      ["Agents", "1 job green · 1 running", ["sentry triage"]],
      ["Upkeep", "1 of 4 failing", ["backups", "broker", "old digest", "webhook relay"]],
      ["Other", "1 job green", ["stray"]],
    ]);
  });

  it("says who is on a row: a fix agent, a signal's bead, a holding bead or an ask", () => {
    expect(
      [
        item("a", { fixThreadId: "thread-1", askId: "ask-1", heldBy: "harbor-ab2" }),
        item("b", { reportingTo: "harbor-ab1", heldBy: "harbor-ab2", askId: "ask-2" }),
        item("c", { heldBy: "harbor-ab2", askId: "ask-2" }),
        item("d", { fixThreadId: null, askId: "ask-2" }),
        item("e"),
      ].map(attentionOf),
    ).toEqual([
      { kind: "fixing", threadId: "thread-1" },
      { kind: "reporting", work: "harbor-ab1" },
      { kind: "held", work: "harbor-ab2" },
      { kind: "asked", askId: "ask-2" },
      null,
    ]);
  });

  it("groups by desk, where jobs run or project, and filters by label", () => {
    const byDesk = buildAutomationList(ITEMS, { groupBy: "desk", label: null });
    expect(byDesk.groups.map((group) => [group.title, group.count])).toEqual([
      ["Release desk", 1],
      ["Sengi marketing", 1],
      ["No desk", 11],
    ]);
    const byTarget = buildAutomationList(ITEMS, { groupBy: "runsOn", label: "agents" });
    expect(byTarget.groups.map((group) => [group.title, group.count])).toEqual([["zm:dev-05", 1]]);
    expect(byTarget.needsYou.map((entry) => entry.title)).toEqual(["night triage"]);
    expect(byTarget.labels).toContain("nightly");
    const byProject = buildAutomationList(ITEMS, { groupBy: "project", label: null });
    expect(byProject.groups.map((group) => group.title)).toEqual(["harbor", "zm-core"]);
  });
});

describe("plainSchedule", () => {
  const say = (
    scheduleText: string | null,
    action: AutomationSummary["action"] = "agent",
    serverZone?: string,
  ) => plainSchedule({ scheduleText, action }, { timeZone: "America/Los_Angeles", serverZone });

  it("reads what the server writes and accepts as sentences", () => {
    expect(say("every 7d")).toBe("every 7 days");
    expect(say("every 2 hours")).toBe("every 2 hours");
    expect(say("every 1h")).toBe("every hour");
    expect(say("hourly")).toBe("every hour");
    expect(say("daily at 05:45")).toBe("every day at 5:45 AM");
    expect(say("daily around 9am UTC")).toBe("every day around 9:00 AM (UTC)");
    expect(say("daily on weekdays at 17:00 America/New_York")).toBe(
      "every weekday at 5:00 PM (New York time)",
    );
    expect(say("weekly on mon, thu at 00:30")).toBe("every Monday and Thursday at 12:30 AM");
    expect(say("daily")).toBe("once a day");
    expect(say("weekdays")).toBe("once each weekday");
    expect(say("weekly")).toBe("once a week");
    expect(say("weekly on monday")).toBe("every Monday");
  });

  it("puts one-time runs in the reader's zone and names another machine's clock", () => {
    expect(say("once at 2026-11-08T06:15:00.000Z")).toBe("once, Sat, Nov 7 at 10:15 PM");
    expect(say("daily at 05:45", "agent", "Europe/Berlin")).toBe(
      "every day at 5:45 AM (Berlin time)",
    );
    expect(say("daily at 05:45", "agent", "America/Los_Angeles")).toBe("every day at 5:45 AM");
  });

  it("names what triggers a job with no schedule, and hides cron", () => {
    expect(say(null)).toBe("when another app sends it a message");
    expect(say(null, "report")).toBe("whenever another job reports in");
    expect(say("15 5 * * 1-5")).toBe("on a custom schedule");
    expect(say("0 9 * * 1 America/Los_Angeles")).toBe("on a custom schedule (Los Angeles time)");
    expect(say("something a person wrote")).toBe("something a person wrote");
  });
});

describe("plainStatus", () => {
  it("says a failed or never-run job in a word or two", () => {
    expect(plainStatus(item("b", { runs: [run("failed")] }))).toMatchObject({
      text: "Failed",
      tone: "warning",
    });
    expect(plainStatus(item("c", { runs: [] })).text).toBe("Hasn't run yet");
  });
});

describe("shareNote", () => {
  it("notes only a job whose file turned sharing off", () => {
    expect(shareNote(item("a", { share: "off" }).summary)).toBe("Not shared");
    expect(shareNote(item("b", { share: "on" }).summary)).toBeNull();
    expect(shareNote(item("c").summary)).toBeNull();
  });
});

describe("noopNote", () => {
  it("reads an older server's summary with no streak as none, and notes three or more", () => {
    const older = decodeSummary(item("old").summary);
    expect(noopNote(older)).toBeNull();
    expect(noopNote({ ...older, noopStreak: 2 })).toBeNull();
    expect(noopNote({ ...older, noopStreak: 3 })).toBe("found nothing ×3");
  });
});
