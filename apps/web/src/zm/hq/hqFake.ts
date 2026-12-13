import type { EnvironmentId } from "@t3tools/contracts";

import type { HqAdapter, HqStatus } from "./hqModel";
import { createHqAdapter, mapStatus } from "./hqRoutes";
import {
  HqRefusedError,
  type HqTransport,
  type WireAuthorityStatus,
  type WireCandidate,
  type WireHomeMove,
  type WireMoveStep,
  type WirePreflight,
  type WirePreflightCheck,
  type WireStepId,
} from "./hqWire";

/**
 * A stand-in for Potluck's routes, shaped exactly like the real wire (hqWire.ts): dev builds and
 * tests only (see hqAdapter.ts). Scenario times sit around HQ_FIXTURE_NOW; the transport moves
 * them to the real now, so "has not answered since" reads as minutes, not as however long ago the
 * fixture was written.
 */

export const HQ_FIXTURE_NOW = Date.parse("2026-11-21T14:08:00-08:00");
const at = (clock: string) => `2026-11-21T${clock}-08:00`;
const ago = (minutes: number, days = 0) =>
  new Date(HQ_FIXTURE_NOW - minutes * 60_000 - days * 86_400_000).toISOString();

const STEP_ORDER = ["preflight", "freeze", "final_set", "restore", "verify", "flip", "follow"];

/** Every step before `current` is done and every one after waits. */
const stepsAt = (
  current: WireStepId,
  state: "running" | "failed" | "done" = "running",
): readonly WireMoveStep[] => {
  const at = STEP_ORDER.indexOf(current);
  return STEP_ORDER.map((id, index) => ({
    id,
    state: state === "done" || index < at ? "done" : index === at ? state : "pending",
  }));
};

const withoutCounts = (status: WireAuthorityStatus): WireAuthorityStatus => {
  const { counts: _counts, ...rest } = status;
  return rest;
};

const base: WireAuthorityStatus = {
  served_by: { machine: "dev-05", state: "serving" },
  machine: "dev-05",
  state: "serving",
  epoch: 3,
  can_manage: true,
  counts: { projects: 4, machines: 7, connected: 7 },
  standby: {
    machine: "dev-04",
    state: "ready",
    set: { stamp: at("14:07:20"), lag_s: 40 },
    has_secrets: true,
    reasons: [],
  },
};

const NO_STANDBY = { machine: "", state: "none", reasons: [] } as const;

const movingTo = (patch: Partial<WireHomeMove>): WireHomeMove => ({
  id: "move-1",
  kind: "swap",
  state: "running",
  from: "dev-05",
  to: "dev-04",
  steps: stepsAt("restore"),
  remaining_s: 120,
  by: { identity: "an-owner", machine: "owner-laptop", at: at("14:05:00") },
  started: at("14:05:00"),
  ...patch,
});

const downBase: WireAuthorityStatus = {
  ...withoutCounts(base),
  silent: { since: at("14:02:00"), standby_probe: "silent", loss_s: 40 },
  standby: { ...base.standby, set: { stamp: at("14:01:20"), lag_s: 40 } },
};

const newHq: WireAuthorityStatus = { ...base, machine: "dev-04" };

/** A move that no longer waits on anything has no remaining time. */
const settled = (move: WireHomeMove): WireHomeMove => {
  const { remaining_s: _remaining, ...rest } = move;
  return rest;
};

const doneMove = settled(
  movingTo({
    state: "done",
    steps: stepsAt("follow", "done"),
    follow: { reconnected: 7, total: 7, stragglers: [] },
    ended: at("14:05:00"),
  }),
);

const unknownSecrets = (standby: WireAuthorityStatus["standby"]) => {
  const { has_secrets: _known, ...rest } = standby;
  return rest;
};

export const HQ_WIRE_SCENARIOS = {
  normal: base,
  "no-standby": { ...base, standby: NO_STANDBY },
  "not-owner": { ...base, can_manage: false },
  "standby-behind": {
    ...base,
    standby: {
      ...base.standby,
      set: { stamp: at("14:02:00"), lag_s: 360 },
      reasons: [{ code: "behind", text: "It is 6 minutes behind." }],
    },
  },
  "standby-copying": {
    ...base,
    standby: { machine: "dev-04", state: "copying", has_secrets: false, reasons: [] },
    setup: { machine: "dev-04", step: "copying" },
  },
  "setup-failed": {
    ...base,
    standby: NO_STANDBY,
    setup: {
      machine: "dev-04",
      step: "copying",
      failure: { code: "offline", text: "dev-04 stopped answering during the copy." },
    },
  },
  "swap-running": { ...base, move: movingTo({}) },
  "swap-following": {
    ...newHq,
    standby: { machine: "dev-05", state: "copying", reasons: [] },
    move: settled(
      movingTo({
        steps: stepsAt("follow"),
        follow: {
          reconnected: 5,
          total: 7,
          stragglers: [
            { machine: "clays-mbp", reason: { code: "offline", text: "Not seen for 3 days." } },
            { machine: "dev-02", reason: { code: "needs_update", text: "Build is too old." } },
          ],
        },
      }),
    ),
  },
  "swap-failed-aborted": {
    ...base,
    last_move: settled(
      movingTo({
        state: "rolled_back",
        steps: stepsAt("verify", "failed"),
        failure: "The two copies did not match.",
        ended: at("14:07:00"),
      }),
    ),
  },
  "swap-failed": {
    ...base,
    move: movingTo({
      state: "failed",
      steps: stepsAt("final_set", "failed"),
      failure: "dev-04 ran out of disk.",
    }),
  },
  "swap-half-flipped": {
    ...base,
    move: movingTo({ state: "half_flipped", steps: stepsAt("flip") }),
  },
  "swap-done": {
    ...newHq,
    standby: { ...base.standby, machine: "dev-05", set: { stamp: at("14:07:30"), lag_s: 30 } },
    last_move: doneMove,
  },
  "hq-down": downBase,
  "hq-down-no-secrets": { ...downBase, standby: { ...downBase.standby, has_secrets: false } },
  "hq-down-unknown-secrets": { ...downBase, standby: unknownSecrets(downBase.standby) },
  "hq-alive-cut-off": {
    ...downBase,
    silent: { since: at("14:02:00"), standby_probe: "answers", loss_s: 40 },
  },
  "swap-blocked": base,
  "status-fails": base,
  "after-takeover": {
    ...newHq,
    standby: NO_STANDBY,
    former_hq: { machine: "dev-05", fenced: false },
  },
  "after-takeover-fenced": {
    ...newHq,
    standby: NO_STANDBY,
    former_hq: { machine: "dev-05", fenced: true },
  },
  parked: {
    ...newHq,
    served_by: { machine: "dev-05", state: "fenced", successor_url: "https://dev-04.example.test" },
    standby: { ...base.standby, machine: "dev-05", set: { stamp: at("14:07:40"), lag_s: 20 } },
  },
} satisfies Record<string, WireAuthorityStatus>;

export type HqScenarioName = keyof typeof HQ_WIRE_SCENARIOS;

export const isHqScenario = (name: string | null): name is HqScenarioName =>
  name !== null && Object.hasOwn(HQ_WIRE_SCENARIOS, name);

/** The same scenarios as the screen reads them, at the fixture's own time. */
export const HQ_SCENARIOS = Object.fromEntries(
  Object.entries(HQ_WIRE_SCENARIOS).map(([name, wire]) => [name, mapStatus(wire, HQ_FIXTURE_NOW)]),
) as Record<HqScenarioName, HqStatus>;

const FIXTURE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:-08:00|Z)$/;

/** The same wire value with every time moved by `offsetMs`. */
function shiftTimes<A>(value: A, offsetMs: number): A {
  if (offsetMs === 0) return value;
  return JSON.parse(JSON.stringify(value), (_key, field: unknown) =>
    typeof field === "string" && FIXTURE_TIME.test(field)
      ? new Date(Date.parse(field) + offsetMs).toISOString()
      : field,
  ) as A;
}

const CANDIDATES: readonly WireCandidate[] = [
  {
    machine: "dev-05",
    online: true,
    reasons: [{ code: "is_hq", text: "It is HQ." }],
    sessions_running: 3,
  },
  { machine: "dev-04", online: true, reasons: [], sessions_running: 2 },
  {
    machine: "dev-03",
    online: true,
    reasons: [{ code: "not_trusted", text: "Not trusted." }],
    sessions_running: 0,
  },
  {
    machine: "dev-02",
    online: true,
    reasons: [{ code: "needs_update", text: "Needs an update." }],
    sessions_running: 1,
  },
  {
    machine: "dev-01",
    online: false,
    last_seen: at("09:15:00"),
    reasons: [{ code: "offline", text: "Offline." }],
    sessions_running: 0,
  },
  {
    machine: "clays-mbp",
    online: true,
    reasons: [{ code: "public_address", text: "Connects through the public address." }],
    sessions_running: 0,
  },
  {
    machine: "ops-laptop",
    online: true,
    reasons: [{ code: "no_disk", text: "No room." }],
    sessions_running: 0,
  },
];

const ok = (code: string, text: string): WirePreflightCheck => ({ code, ok: true, text });

const planFor = (status: WireAuthorityStatus, to: string, blocked: boolean): WirePreflight => ({
  id: `plan-${status.epoch}`,
  from: status.machine,
  to,
  checks: blocked
    ? [
        ok("hq_serving", "HQ is serving."),
        {
          code: "member_builds",
          ok: false,
          text: "clays-mbp was active yesterday on a version that cannot follow a move.",
          fix: "Update it, then check again.",
        },
        {
          code: "standby_disk",
          ok: false,
          text: `${to} has 2 GB free and the copy needs 6 GB.`,
          fix: `Free some room on ${to}, then check again.`,
        },
        {
          code: "secrets_acked",
          ok: false,
          text: `${to} has not confirmed it holds HQ's current keys and passwords.`,
          fix: `Wait a minute for ${to} to catch up, then check again.`,
        },
      ]
    : [
        ok("hq_serving", "HQ is serving."),
        ok("standby_following", `${to} follows HQ's copies.`),
        ok("standby_build", `${to} can take HQ.`),
        ok("standby_disk", `${to} has room.`),
        ok("member_builds", "No member runs a build that cannot follow."),
        ok("secrets_acked", `${to} holds HQ's current keys and passwords.`),
        ok("no_restore_marker", `${to} has no half-done restore.`),
      ],
  projects: ["billing", "pool", "site", "tools"],
  sessions_stopped: 3,
  down_s: 180,
  copy_s: 50,
  restore_s: 70,
  public_address: { address: "home.example", members: 2 },
  unseen: [{ machine: "clays-mbp", last_seen: ago(0, 3) }],
});

/** A transport that holds one status per environment and applies each action's end state at once. */
export function fakeHqTransport(scenario: HqScenarioName, now: number = Date.now()): HqTransport {
  const offset = now - HQ_FIXTURE_NOW;
  const statuses = new Map<EnvironmentId, WireAuthorityStatus>();
  const read = (environmentId: EnvironmentId): WireAuthorityStatus => {
    const held = statuses.get(environmentId);
    if (held !== undefined) return held;
    // Seeded once, so later polls answer the same times and the screen does not repaint.
    const seeded = shiftTimes<WireAuthorityStatus>(HQ_WIRE_SCENARIOS[scenario], offset);
    statuses.set(environmentId, seeded);
    return seeded;
  };
  const write = (
    environmentId: EnvironmentId,
    next: (status: WireAuthorityStatus) => WireAuthorityStatus,
  ) => {
    const status = next(read(environmentId));
    statuses.set(environmentId, status);
    return status;
  };
  const stale = (status: WireAuthorityStatus, shown: { from?: string; epoch?: number }) => {
    if (shown.from !== status.machine || shown.epoch !== status.epoch) {
      throw new HqRefusedError({ reason: "stale" });
    }
  };
  const endedNow = (move: WireHomeMove, patch: Partial<WireHomeMove>): WireHomeMove =>
    settled({ ...move, ...patch, ended: new Date(now).toISOString() });
  // Dev serves the first two reads (StrictMode discards the first of them), then fails every one,
  // so the screen reaches its old-answer state.
  const GOOD_READS = 2;
  let reads = 0;
  return {
    status: async (environmentId) => {
      if (scenario === "status-fails" && reads++ >= GOOD_READS) {
        throw new Error("HQ did not answer.");
      }
      return read(environmentId);
    },
    candidates: async (environmentId) => {
      const status = read(environmentId);
      return {
        preview: {
          projects: status.counts?.projects ?? 4,
          secrets: ["the runner app key", "the receipt key", "the tracker passwords"],
          first_copy_s: 180,
          behind_s: 60,
        },
        candidates: shiftTimes(CANDIDATES, offset).map((candidate) =>
          candidate.machine === status.standby.machine
            ? { ...candidate, reasons: [{ code: "is_standby", text: "It is the standby." }] }
            : candidate.machine === status.machine
              ? { ...candidate, reasons: [{ code: "is_hq", text: "It is HQ." }] }
              : candidate,
        ),
      };
    },
    setStandby: async (environmentId, request) => {
      stale(read(environmentId), request);
      return write(environmentId, (status) => {
        const { setup: _setup, former_hq: former, ...rest } = status;
        const wasFormer = former?.machine === request.machine;
        return {
          ...rest,
          standby: wasFormer
            ? { machine: request.machine, state: "copying", reasons: [] }
            : {
                machine: request.machine,
                state: "ready",
                set: { stamp: new Date(now - 40_000).toISOString(), lag_s: 40 },
                has_secrets: true,
                reasons: [],
              },
        };
      });
    },
    releaseStandby: async (environmentId, request) => {
      stale(read(environmentId), request);
      return write(environmentId, (status) => {
        const { setup: _setup, ...rest } = status;
        return { ...rest, standby: NO_STANDBY };
      });
    },
    move: async (environmentId, request) => {
      const status = read(environmentId);
      const preflight = shiftTimes(
        planFor(status, request.to, scenario === "swap-blocked"),
        offset,
      );
      if (request.check_only === true) return { preflight };
      stale(status, request);
      if (request.plan_id !== preflight.id || status.standby.machine !== request.to) {
        throw new HqRefusedError({ reason: "stale" });
      }
      if (preflight.checks.some((check) => !check.ok)) return { preflight };
      const finished = endedNow(movingTo({ from: status.machine, to: request.to }), {
        state: "done",
        steps: stepsAt("follow", "done"),
        follow: { reconnected: 7, total: 7, stragglers: [] },
      });
      write(environmentId, (current) => ({
        ...current,
        machine: request.to,
        epoch: current.epoch + 1,
        standby: {
          machine: status.machine,
          state: "ready",
          set: { stamp: new Date(now - 30_000).toISOString(), lag_s: 30 },
          has_secrets: true,
          reasons: [],
        },
        last_move: finished,
      }));
      return { preflight, move: finished };
    },
    abortMove: async (environmentId) => {
      const status = read(environmentId);
      const move = status.move;
      if (move === undefined) throw new HqRefusedError({ reason: "stale" });
      const called = endedNow(move, { state: "aborted" });
      write(environmentId, (current) => {
        const { move: _move, ...rest } = current;
        return { ...rest, last_move: called };
      });
      return called;
    },
    resumeMove: async (environmentId) => {
      const status = read(environmentId);
      const move = status.move;
      if (move === undefined) throw new HqRefusedError({ reason: "stale" });
      const resumed: WireHomeMove = {
        ...move,
        state: "running",
        steps:
          move.state === "half_flipped"
            ? stepsAt("follow")
            : move.steps.map((step) =>
                step.state === "failed" ? { ...step, state: "running" } : step,
              ),
      };
      write(environmentId, (current) => ({ ...current, move: resumed }));
      return resumed;
    },
    promote: async (environmentId, request) => {
      const status = read(environmentId);
      stale(status, request);
      if (status.standby.machine !== request.machine) throw new HqRefusedError({ reason: "stale" });
      if (status.silent?.standby_probe === "answers")
        throw new HqRefusedError({ reason: "hq_alive" });
      if (request.old_home_is_down !== true) throw new Error("old_home_is_down is required");
      write(environmentId, (current) => {
        const { silent: _silent, ...rest } = current;
        return {
          ...rest,
          machine: request.machine,
          state: "serving",
          epoch: current.epoch + 1,
          counts: { projects: 4, machines: 7, connected: 6 },
          standby: NO_STANDBY,
          former_hq: { machine: current.machine, fenced: false },
        };
      });
      return endedNow(movingTo({ kind: "promote", from: status.machine, to: request.machine }), {
        state: "done",
      });
    },
    retire: async (environmentId, request) => {
      const status = read(environmentId);
      if (status.former_hq?.machine !== request.machine)
        throw new HqRefusedError({ reason: "stale" });
      write(environmentId, (current) => {
        const { former_hq: _former, ...rest } = current;
        return rest;
      });
      return endedNow(movingTo({ kind: "retire", from: request.machine, to: request.machine }), {
        state: "done",
      });
    },
  };
}

/** The screen's adapter over a fake: one per scenario, in dev and in tests. */
export function fakeHqAdapter(
  scenario: HqScenarioName,
  options: { readonly now?: number } = {},
): HqAdapter {
  const now = options.now ?? Date.now();
  return createHqAdapter(fakeHqTransport(scenario, now), () => now);
}
