import { describe, expect, it } from "vite-plus/test";

import {
  duration,
  safeHttpUrl,
  swapPlanStale,
  hqBanners,
  ineligibleReason,
  moveOutcome,
  moveRows,
  standbyConfirm,
  standbyLine,
  swapAllowed,
  swapConfirm,
  hqHeadline,
  lastMoveLine,
  takeoverConfirm,
  takeoverHint,
  takeoverReady,
  takeoverView,
} from "./hq.logic";
import { HQ_SCENARIOS, fakeHqAdapter, type HqScenarioName } from "./hqFake";
import type { EnvironmentId } from "@t3tools/contracts";
import type { HqIneligible, HqMove, HqStandby, HqSwapPlan } from "./hqModel";

const clock = (iso: string) => iso.slice(11, 16);
const scenario = (name: HqScenarioName) => HQ_SCENARIOS[name];
const move = (name: HqScenarioName): HqMove => {
  const found = scenario(name).move;
  if (found === null) throw new Error(`${name} has no move`);
  return found;
};
const plan = (): Promise<HqSwapPlan> =>
  fakeHqAdapter("normal").swapPlan("env" as EnvironmentId, "dev-04");
const standbyOf = (patch: Partial<HqStandby>): HqStandby => ({
  machine: "dev-04",
  state: "ready",
  behindSeconds: 40,
  stamp: "2026-11-21T14:01:20-08:00",
  secrets: "held",
  blockers: [],
  ...patch,
});

describe("HQ screen words and rules", () => {
  it("says durations the way a person would", () => {
    expect([1, 40, 89, 90, 180, 360, 7200].map(duration)).toEqual([
      "1 second",
      "40 seconds",
      "89 seconds",
      "2 minutes",
      "3 minutes",
      "6 minutes",
      "2 hours",
    ]);
  });

  it("shows a standby's state, and names why a machine cannot be one", () => {
    expect(standbyLine(standbyOf({}))).toBe("ready, 40 seconds behind");
    expect(standbyLine(standbyOf({ state: "copying", behindSeconds: null, stamp: null }))).toBe(
      "making its first copy",
    );
    expect(standbyLine(standbyOf({ state: "unknown" }))).toBe("could not be asked just now");
    const reasons: ReadonlyArray<readonly [HqIneligible, string]> = [
      [{ kind: "not_trusted" }, "not trusted with secrets"],
      [{ kind: "needs_update" }, "needs an update"],
      [{ kind: "offline", since: "2026-11-21T09:15:00-08:00" }, "offline since 09:15"],
      [{ kind: "no_disk" }, "not enough disk"],
      [{ kind: "offline", since: null }, "offline"],
      [{ kind: "public_address" }, "connects through the public address, HQ cannot reach it"],
      [{ kind: "is_hq" }, "is HQ"],
      [{ kind: "is_standby" }, "is already the standby"],
      [{ kind: "behind" }, "more than two minutes behind HQ"],
      [{ kind: "other", text: "needs a newer thing" }, "needs a newer thing"],
    ];
    expect(reasons.map(([reason]) => ineligibleReason(reason, clock))).toEqual(
      reasons.map(([, text]) => text),
    );
  });

  it("builds the standby confirm from HQ's numbers, not fixed copy", () => {
    const confirm = standbyConfirm("dev-04", {
      sessionsRunning: 2,
      projects: 4,
      secrets: ["the runner app key", "the receipt key"],
      firstCopySeconds: 180,
      behindSeconds: 60,
    });
    expect(confirm.title).toBe("Make dev-04 the standby for HQ?");
    expect(confirm.lines.join("\n")).toContain("2 sessions running there now will be stopped");
    expect(confirm.lines.join("\n")).toContain("full copy of all 4 projects");
    expect(confirm.lines.join("\n")).toContain("(the runner app key, the receipt key)");
    expect(confirm.lines.join("\n")).toContain("about 3 minutes");
    const none = standbyConfirm("dev-04", {
      sessionsRunning: 0,
      projects: 1,
      secrets: [],
      firstCopySeconds: null,
      behindSeconds: null,
    });
    expect(none.lines.join("\n")).not.toContain("will be stopped.");
    expect(none.lines.join("\n")).toContain("cannot say yet how long the first copy takes");
  });

  it("names every extra in the swap confirm and gives no way past a failed check", async () => {
    const ready = await plan();
    const confirm = swapConfirm(ready, true);
    expect(confirm.title).toBe("Move HQ from dev-05 to dev-04?");
    expect(confirm.lines.join("\n")).toContain("3 agent sessions running on dev-05");
    expect(confirm.extras).toEqual([
      "This page is served by dev-05. It will show the move's progress, then a link to dev-04.",
      "2 members connect through the public address home.example. They are cut off after the move until that address points at dev-04. This is not automatic.",
      "1 member machine (clays-mbp) has not been seen for 3 days. It will follow when it comes back.",
    ]);
    expect(swapAllowed(ready)).toBe(true);
    const failing: HqSwapPlan = {
      ...ready,
      checks: [
        ...ready.checks,
        { id: "member_builds", problem: "A member needs an update.", fix: "Update it first." },
      ],
    };
    expect(swapAllowed(failing)).toBe(false);
    // HQ may not know a time yet: the confirm says so, and states no made-up number.
    const unknownTimes = swapConfirm({ ...ready, downSeconds: null }, false).lines.join("\n");
    expect(unknownTimes).toContain("cannot say yet how long there will be no HQ");
  });

  it("walks the move's steps and offers only the buttons that apply", () => {
    const running = moveRows(move("swap-running")).map((row) => `${row.id}:${row.state}`);
    expect(running).toEqual([
      "preflight:done",
      "freeze:done",
      "final_set:done",
      "restore:current",
      "verify:pending",
      "flip:pending",
      "follow:pending",
      "done:pending",
    ]);
    expect(moveRows(move("swap-following")).find((row) => row.id === "follow")?.label).toBe(
      "Machines reconnecting (5 of 7)",
    );
    expect(moveOutcome(move("swap-running")).actions).toEqual(["cancel"]);
    expect(moveOutcome(move("swap-following")).actions).toEqual(["swap_back"]);
    expect(moveOutcome(move("swap-failed")).actions).toEqual(["retry", "cancel"]);
    expect(moveOutcome(move("swap-failed-aborted"))).toMatchObject({
      text: "HQ is back on dev-05, nothing was lost. The two copies did not match.",
      actions: [],
    });
    expect(moveOutcome(move("swap-half-flipped"))).toEqual({
      tone: "warn",
      text: "No machine is running HQ right now. Resuming...",
      actions: ["resume"],
    });
  });

  it("offers Take over only while HQ is silent, and gates it on the owner's ticks", () => {
    const now = Date.parse("2026-11-21T14:08:00-08:00");
    const down = takeoverView(scenario("hq-down"), clock, now);
    expect(down).toMatchObject({
      mode: "take_over",
      headline: "dev-05 (HQ) has not answered since 14:02 (6 minutes).",
      confirmLabel: "Take over on dev-04",
      secretsLine: null,
    });
    expect(down?.lines.join("\n")).toContain("everything up to 14:01");
    expect(down?.lines.join("\n")).toContain("(about 40 seconds)");
    expect(takeoverReady(down!, false, false)).toBe(false);
    expect(takeoverReady(down!, true, false)).toBe(true);

    const noSecrets = takeoverView(scenario("hq-down-no-secrets"), clock, now)!;
    expect(noSecrets.secretsLine).toContain("will not work on dev-04");
    expect(takeoverReady(noSecrets, true, false)).toBe(false);
    expect(takeoverReady(noSecrets, true, true)).toBe(true);

    const unknown = takeoverView(scenario("hq-down-unknown-secrets"), clock, now)!;
    expect(unknown.secretsLine).toContain("may not work on dev-04");
    expect(unknown.secretsLine).not.toContain("will not work");
    expect(takeoverReady(unknown, true, false)).toBe(false);
    expect(
      takeoverConfirm(scenario("hq-down-unknown-secrets"), clock, true)!.lines.join(" "),
    ).toContain("may not work");

    const alive = takeoverView(scenario("hq-alive-cut-off"), clock, now)!;
    expect(alive.mode).toBe("use_swap");
    // Said once, and the header agrees with it: HQ is never both alive and not answering.
    expect([alive.headline, ...alive.lines].join(" ")).not.toMatch(
      /not answering|has not answered/,
    );
    const cut = scenario("hq-alive-cut-off");
    expect(hqHeadline(cut.hq, cut.takeover)).toBe("cut off from this machine, but still running");
    expect(hqHeadline(scenario("hq-down").hq, scenario("hq-down").takeover)).toBe("not answering");
    expect(takeoverReady(alive, true, true)).toBe(false);
    expect(takeoverView(scenario("normal"), clock, now)).toBeNull();
  });

  it("says why Take over is off, and states what it costs before it acts", () => {
    const now = Date.parse("2026-11-21T14:08:00-08:00");
    const down = takeoverView(scenario("hq-down"), clock, now)!;
    expect(takeoverHint(down, false, false)).toBe("Tick the box to continue.");
    expect(takeoverHint(down, true, false)).toBeNull();
    const noSecrets = takeoverView(scenario("hq-down-no-secrets"), clock, now)!;
    expect(takeoverHint(noSecrets, false, false)).toBe("Tick both boxes to continue.");
    expect(takeoverHint(noSecrets, true, false)).toBe("Tick the other box to continue.");
    expect(takeoverHint(noSecrets, true, true)).toBeNull();
    // A blocked standby has its own reason on screen; the hint does not repeat it.
    const copying = takeoverView(
      {
        ...scenario("hq-down"),
        standby: standbyOf({ state: "copying", behindSeconds: null, stamp: null }),
      },
      clock,
      now,
    )!;
    expect(takeoverHint(copying, false, false)).toBeNull();

    const confirm = takeoverConfirm(scenario("hq-down"), clock, false)!;
    expect(confirm.title).toBe("Take over on dev-04?");
    expect(confirm.action).toBe("Take over on dev-04");
    const text = confirm.lines.join("\n");
    expect(text).toContain("Lost: anything saved on dev-05 after 14:01 (about 40 seconds)");
    expect(text).toContain("Told: members' machines find dev-04 by themselves");
    expect(text).toContain("This cannot be undone.");
    expect(text).not.toContain("keys and passwords");
    expect(takeoverConfirm(scenario("hq-down"), clock, true)!.lines.join("\n")).toContain(
      "until you enter its keys and passwords again",
    );
    expect(takeoverConfirm(scenario("normal"), clock, false)).toBeNull();
  });

  it("names a swap back as one, and says what the last move is while one runs or failed", async () => {
    expect(swapConfirm(await plan(), false, true).title).toBe(
      "Swap back: move HQ from dev-05 to dev-04?",
    );
    const last = (name: HqScenarioName) => lastMoveLine(scenario(name), clock);
    expect(last("normal")).toBe("none");
    expect(last("swap-running")).toBe("dev-05 to dev-04: in progress");
    expect(last("swap-half-flipped")).toBe("dev-05 to dev-04: in progress");
    expect(last("swap-failed")).toBe('dev-05 to dev-04: stopped at "Taking the last copy"');
    expect(last("swap-failed-aborted")).toBe("dev-05 to dev-04: did not happen, nothing was lost");
    expect(last("swap-done")).toBe("dev-05 to dev-04 at 14:05");
  });

  it("drops the count and the repeated last row once a move is done", () => {
    const done = moveRows(move("swap-done"));
    expect(done.map((row) => row.id)).not.toContain("done");
    expect(done.find((row) => row.id === "follow")?.label).toBe("Machines reconnecting");
    expect(done.every((row) => row.state === "done")).toBe(true);
    expect(moveRows(move("swap-following")).map((row) => row.id)).toContain("done");
  });

  it("lets dev reach the fenced old HQ, a blocked Swap and a failed read, with times near now", async () => {
    const env = "env" as EnvironmentId;
    const now = Date.parse("2030-01-02T10:00:00Z");
    const down = await fakeHqAdapter("hq-down", { now }).status(env);
    const view = takeoverView(down, clock, now)!;
    expect(view.headline).toContain("(6 minutes)");
    expect((await fakeHqAdapter("after-takeover-fenced").status(env)).formerHq?.fence).toBe(
      "fenced",
    );
    expect(swapAllowed(await fakeHqAdapter("swap-blocked").swapPlan(env, "dev-04"))).toBe(false);
    const flaky = fakeHqAdapter("status-fails");
    // Two good reads, because StrictMode discards the first one.
    await flaky.status(env);
    await flaky.status(env);
    await expect(flaky.status(env)).rejects.toThrow("HQ did not answer.");
  });

  it("raises a banner only for an exception", () => {
    const ids = (name: HqScenarioName) => hqBanners(scenario(name), clock).map((b) => b.id);
    expect(ids("normal")).toEqual([]);
    expect(ids("no-standby")).toEqual([]);
    expect(ids("standby-behind")).toEqual(["standby-behind"]);
    expect(ids("hq-down")).toEqual(["hq-silent"]);
    expect(ids("swap-running")).toEqual(["move-running"]);
    expect(ids("swap-following")).toEqual([]);
    expect(ids("swap-done")).toEqual(["move-done:move-1"]);
    expect(ids("parked")).toEqual(["parked"]);
    expect(hqBanners(scenario("parked"), clock)[0]).toMatchObject({
      text: "This machine is no longer HQ. HQ is dev-04.",
      href: "https://dev-04.example.test/",
    });
    const parkedAs = (state: string) => {
      const parked = scenario("parked");
      return hqBanners({ ...parked, servedBy: { ...parked.servedBy, state } }, clock)[0]!.text;
    };
    expect(parkedAs("frozen")).toBe("HQ on this machine is paused for a move.");
    expect(parkedAs("standby")).toBe("This machine is the standby. HQ is dev-04.");
    expect(parkedAs("newer")).not.toContain("no longer");
    // A member sees the move and the parked notice, not the owner's alerts.
    const member = { ...scenario("hq-down"), canManage: false };
    expect(hqBanners(member, clock)).toEqual([]);
  });

  it("blocks Take over while the standby cannot take over, and while a move runs", () => {
    const now = Date.parse("2026-11-21T14:08:00-08:00");
    const down = scenario("hq-down");
    const unreachable = takeoverView(
      { ...down, standby: standbyOf({ state: "unreachable" }) },
      clock,
      now,
    )!;
    expect(unreachable.blockedReason).toBe("dev-04 cannot be reached, so it cannot take over yet.");
    expect(takeoverReady(unreachable, true, true)).toBe(false);
    const copying = takeoverView(
      { ...down, standby: standbyOf({ state: "copying", behindSeconds: null, stamp: null }) },
      clock,
      now,
    )!;
    expect(takeoverReady(copying, true, true)).toBe(false);
    expect(takeoverView({ ...down, move: move("swap-running") }, clock, now)).toBeNull();
    expect(takeoverView({ ...down, move: move("swap-half-flipped") }, clock, now)).toBeNull();
  });

  it("shows a step it does not know, and still offers Cancel", () => {
    const unknown: HqMove = {
      ...move("swap-running"),
      step: "rebalance",
      steps: [{ id: "rebalance", state: "running" }],
    };
    expect(moveRows(unknown)[0]).toEqual({
      id: "rebalance",
      label: "Working on it",
      state: "current",
    });
    expect(moveOutcome(unknown).actions).toEqual(["cancel"]);
    const failed = moveRows({
      ...unknown,
      state: "failed",
      steps: [{ id: "rebalance", state: "failed" }],
    });
    expect(failed[0]?.state).toBe("failed");
  });

  it("says writes wait only while they do", () => {
    const text = (running: HqMove) =>
      hqBanners({ ...scenario("normal"), move: running }, clock).map((b) => b.text);
    expect(text({ ...move("swap-running"), step: "preflight" })).toEqual([]);
    expect(text(move("swap-running"))).toEqual([
      "HQ is moving to dev-04. New changes are waiting. About 2 minutes.",
    ]);
    expect(text(move("swap-failed-aborted"))).toEqual([
      "The move to dev-04 did not happen. HQ is still dev-05, nothing was lost.",
    ]);
    expect(text(move("swap-failed"))).toEqual([
      "The move to dev-04 stopped. Changes may be waiting.",
    ]);
    expect(text(move("swap-half-flipped"))).toEqual([
      "No machine is running HQ right now. HQ is resuming the move.",
    ]);
  });

  it("links only web addresses, and refuses a press for a plan that no longer matches HQ", async () => {
    expect(safeHttpUrl("https://dev-04.example.test")).toBe("https://dev-04.example.test/");
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("not a url")).toBeNull();
    const ready = await plan();
    expect(swapPlanStale(ready, scenario("normal"))).toBe(false);
    expect(swapPlanStale(ready, scenario("swap-done"))).toBe(true);
    expect(swapPlanStale(ready, scenario("no-standby"))).toBe(true);
  });
});
