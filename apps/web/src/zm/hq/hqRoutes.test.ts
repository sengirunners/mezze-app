import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { moveRows, takeoverReady, takeoverView } from "./hq.logic";
import { HQ_FIXTURE_NOW, HQ_WIRE_SCENARIOS, fakeHqTransport } from "./hqFake";
import { createHqAdapter, mapStatus } from "./hqRoutes";
import { HqRefusedError, type HqTransport, type WireAuthorityStatus } from "./hqWire";

const env = "env" as EnvironmentId;
const clock = (iso: string) => iso.slice(11, 16);

/** The fake's routes, remembering each request the adapter sent. */
function recording(scenario: Parameters<typeof fakeHqTransport>[0]) {
  const sent: Array<readonly [string, unknown]> = [];
  const inner = fakeHqTransport(scenario, HQ_FIXTURE_NOW);
  const spy =
    <A extends readonly unknown[], R>(name: string, call: (...args: A) => R) =>
    (...args: A): R => {
      sent.push([name, args[1]]);
      return call(...args);
    };
  const transport: HqTransport = {
    status: inner.status,
    candidates: inner.candidates,
    setStandby: spy("standby", inner.setStandby),
    releaseStandby: spy("release", inner.releaseStandby),
    move: spy("move", inner.move),
    abortMove: spy("abort", inner.abortMove),
    resumeMove: spy("resume", inner.resumeMove),
    promote: spy("promote", inner.promote),
    retire: spy("retire", inner.retire),
  };
  return { adapter: createHqAdapter(transport, () => HQ_FIXTURE_NOW), sent };
}

describe("HQ wire to screen", () => {
  it("keeps 'unknown' secrets and a standby HQ could not ask apart from 'none'", () => {
    const wire = HQ_WIRE_SCENARIOS["hq-down"];
    const { has_secrets: _held, ...unknownSecrets } = wire.standby;
    const view = (standby: WireAuthorityStatus["standby"], probe = "silent") =>
      mapStatus(
        { ...wire, silent: { ...wire.silent, standby_probe: probe }, standby },
        HQ_FIXTURE_NOW,
      );
    expect(view(wire.standby).standby?.secrets).toBe("held");
    expect(view({ ...wire.standby, has_secrets: false }).standby?.secrets).toBe("missing");
    const unknown = view({ ...unknownSecrets, state: "unknown" }, "unknown");
    expect(unknown.standby).toMatchObject({ secrets: "unknown", state: "unknown" });
    const takeover = takeoverView(unknown, clock, HQ_FIXTURE_NOW)!;
    expect(takeover.blockedReason).toContain("could not be asked");
    expect(takeover.secretsLine).toContain("could not check");
    expect(takeoverReady(takeover, true, true)).toBe(false);
    // A standby that is not "ready" for a reason HQ names blocks it too, except being behind.
    const blocked = view({
      ...wire.standby,
      reasons: [{ code: "no_disk", text: "It has no room for a restore." }],
    });
    expect(takeoverView(blocked, clock, HQ_FIXTURE_NOW)!.blockedReason).toContain("no room");
    const behind = view({ ...wire.standby, reasons: [{ code: "behind", text: "Behind." }] });
    expect(takeoverView(behind, clock, HQ_FIXTURE_NOW)!.blockedReason).toBeNull();
    expect(mapStatus({ ...wire, state: "frozen" }, HQ_FIXTURE_NOW).hq.state).toBe("frozen");
    expect(mapStatus(HQ_WIRE_SCENARIOS.normal, HQ_FIXTURE_NOW).standby?.stamp).not.toBeNull();
  });

  it("reads a called-off move as 'nothing lost', and shows a forced takeover's first step", () => {
    const aborted = mapStatus(HQ_WIRE_SCENARIOS["swap-failed-aborted"], HQ_FIXTURE_NOW).move;
    expect(aborted).toMatchObject({ state: "failed", aborted: true, step: "verify" });
    // Long after it ended, it is only the "last move" line.
    const later = mapStatus(HQ_WIRE_SCENARIOS["swap-failed-aborted"], HQ_FIXTURE_NOW + 3_600_000);
    expect(later.move).toBeNull();
    expect(later.lastMove?.outcome).toBe("not_done");
    const wire = HQ_WIRE_SCENARIOS["swap-running"];
    const forced = mapStatus(
      {
        ...wire,
        move: {
          ...wire.move,
          kind: "promote",
          steps: [
            { id: "fence_old", state: "running" },
            { id: "restore", state: "pending" },
          ],
        },
      },
      HQ_FIXTURE_NOW,
    ).move!;
    expect(moveRows(forced).map((row) => row.label)).toEqual([
      "Stopping the old HQ",
      "Loading it on dev-04",
    ]);
  });

  it("sends each press as the route's own request, naming what the screen showed", async () => {
    const { adapter, sent } = recording("normal");
    const shown = { from: "dev-05", epoch: 3 };
    await adapter.swapPlan(env, "dev-04");
    await adapter.swap(env, { planId: "plan-3", to: "dev-04", ...shown });
    expect(sent).toEqual([
      ["move", { to: "dev-04", check_only: true }],
      ["move", { to: "dev-04", plan_id: "plan-3", from: "dev-05", epoch: 3 }],
    ]);

    const down = recording("hq-down");
    await down.adapter.takeOver(env, {
      standby: "dev-04",
      oldHomeIsDown: true,
      withoutSecrets: false,
      ...shown,
    });
    expect(down.sent).toEqual([
      ["promote", { machine: "dev-04", from: "dev-05", epoch: 3, old_home_is_down: true }],
    ]);

    const called = recording("swap-failed");
    await called.adapter.moveControl(env, "cancel", "move-1");
    const retried = recording("swap-failed");
    await retried.adapter.moveControl(env, "retry", "move-1");
    expect([...called.sent, ...retried.sent]).toEqual([
      ["abort", { move_id: "move-1" }],
      ["resume", { move_id: "move-1" }],
    ]);

    const former = recording("after-takeover-fenced");
    const next = { from: "dev-04", epoch: 3 };
    await former.adapter.formerHqAction(env, "remove_copy", "dev-05", next);
    expect(former.sent).toEqual([["retire", { machine: "dev-05", ...next }]]);
  });

  it("never reads a failed preflight as a started move, and says refusals in plain words", async () => {
    const blocked = recording("swap-blocked");
    await expect(
      blocked.adapter.swap(env, { planId: "plan-3", to: "dev-04", from: "dev-05", epoch: 3 }),
    ).rejects.toThrow(/did not start the move.*cannot follow a move/);
    expect((await blocked.adapter.status(env)).move).toBeNull();

    const normal = recording("normal");
    await expect(
      normal.adapter.swap(env, { planId: "plan-2", to: "dev-04", from: "dev-05", epoch: 2 }),
    ).rejects.toThrow("changed since you looked");

    const alive = recording("hq-alive-cut-off");
    await expect(
      alive.adapter.takeOver(env, {
        standby: "dev-04",
        oldHomeIsDown: true,
        withoutSecrets: false,
        from: "dev-05",
        epoch: 3,
      }),
    ).rejects.toThrow("use Swap instead");

    const refused = createHqAdapter({
      ...fakeHqTransport("normal", HQ_FIXTURE_NOW),
      candidates: () => Promise.reject(new HqRefusedError({ reason: "not_owner" })),
    });
    await expect(refused.candidates(env)).rejects.toThrow("Only the team's owner");
  });
});
