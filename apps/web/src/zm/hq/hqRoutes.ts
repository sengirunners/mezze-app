import * as Schema from "effect/Schema";

import type {
  HqAdapter,
  HqCandidate,
  HqCandidates,
  HqIneligible,
  HqMove,
  HqMoveStep,
  HqSecrets,
  HqSetupStep,
  HqStandby,
  HqStandbyState,
  HqStatus,
  HqSwapPlan,
} from "./hqModel";
import {
  HqRefusedError,
  type HqTransport,
  type WireAuthorityStatus,
  type WireCandidateList,
  type WireHomeMove,
  type WirePreflight,
  type WireReason,
} from "./hqWire";

/** Potluck's wire types in, the screen's model out; and the model's presses back as requests. */

/** A move that finished this recently still shows its progress and banner, once. */
const RECENT_MOVE_MS = 10 * 60_000;

const seconds = (value: number | undefined) => value ?? null;
const ms = (iso: string) => Date.parse(iso);

const STANDBY_STATES: readonly HqStandbyState[] = ["ready", "copying", "unreachable", "unknown"];

// A state a newer HQ adds reads as "unknown": the screen then offers nothing it cannot back.
const standbyStateOf = (state: string): HqStandbyState =>
  STANDBY_STATES.find((known) => known === state) ?? "unknown";

const SETUP_STEPS_KNOWN: readonly HqSetupStep[] = ["asking", "copying", "checking", "ready"];
const setupStepOf = (step: string): HqSetupStep =>
  SETUP_STEPS_KNOWN.find((known) => known === step) ?? "asking";

const STEP_STATES: readonly HqMoveStep["state"][] = [
  "pending",
  "running",
  "done",
  "failed",
  "skipped",
];
const stepStateOf = (state: string): HqMoveStep["state"] =>
  STEP_STATES.find((known) => known === state) ?? "pending";

const secretsOf = (hasSecrets: boolean | undefined): HqSecrets =>
  hasSecrets === undefined ? "unknown" : hasSecrets ? "held" : "missing";

function standbyOf(wire: WireAuthorityStatus): HqStandby | null {
  const { standby } = wire;
  if (standby.state === "none" || standby.machine === "") return null;
  return {
    machine: standby.machine,
    state: standbyStateOf(standby.state),
    behindSeconds: standby.set === undefined ? null : standby.set.lag_s,
    stamp: standby.set === undefined ? null : standby.set.stamp,
    secrets: secretsOf(standby.has_secrets),
    blockers: standby.reasons.filter((reason) => reason.code !== "behind").map((r) => r.text),
  };
}

const STRAGGLER_WORDS: Record<string, string> = {
  offline: "offline",
  needs_update: "needs an update",
};
const stragglerWhy = (reason: WireReason) => STRAGGLER_WORDS[reason.code] ?? reason.text;

function moveOf(wire: WireHomeMove): HqMove {
  const steps: readonly HqMoveStep[] = wire.steps.map((step) => ({
    id: step.id,
    state: stepStateOf(step.state),
  }));
  const calledOff = wire.state === "aborted" || wire.state === "rolled_back";
  const stopped = wire.state === "failed" || wire.state === "half_flipped" || calledOff;
  const state: HqMove["state"] =
    wire.state === "done"
      ? "done"
      : wire.state === "half_flipped"
        ? "half_flipped"
        : stopped
          ? "failed"
          : "running";
  const failedStep = steps.find((step) => step.state === "failed");
  const runningStep = steps.find((step) => step.state === "running");
  const lastDone = steps.findLast((step) => step.state === "done");
  const step =
    state === "done"
      ? "done"
      : state === "half_flipped"
        ? "flip"
        : ((failedStep ?? runningStep ?? lastDone)?.id ?? "preflight");
  return {
    id: wire.id,
    kind: wire.kind === "promote" ? "promote" : wire.kind === "retire" ? "retire" : "swap",
    from: wire.from,
    to: wire.to,
    steps,
    step,
    state,
    failure:
      wire.failure === undefined || wire.failure === ""
        ? null
        : { step: failedStep?.id ?? step, reason: wire.failure },
    aborted: calledOff,
    following:
      wire.follow === undefined
        ? null
        : {
            reconnected: wire.follow.reconnected,
            total: wire.follow.total,
            stragglers: wire.follow.stragglers.map((straggler) => ({
              machine: straggler.machine,
              why: stragglerWhy(straggler.reason),
            })),
          },
    remainingSeconds: seconds(wire.remaining_s),
  };
}

/** The wire status as the screen reads it; `now` decides whether a finished move is still news. */
export function mapStatus(wire: WireAuthorityStatus, now: number): HqStatus {
  const standby = standbyOf(wire);
  const silent = wire.silent;
  const lastMove = wire.last_move;
  const finished =
    wire.move === undefined &&
    lastMove !== undefined &&
    lastMove.ended !== undefined &&
    now - ms(lastMove.ended) < RECENT_MOVE_MS;
  const shownMove = wire.move ?? (finished ? lastMove : undefined);
  return {
    epoch: wire.epoch,
    canManage: wire.can_manage,
    servedBy: {
      machine: wire.served_by.machine,
      parked: wire.served_by.state !== "serving",
      state: wire.served_by.state,
      hqUrl:
        wire.served_by.successor_url === undefined || wire.served_by.successor_url === ""
          ? null
          : wire.served_by.successor_url,
    },
    hq: {
      machine: wire.machine,
      state: wire.state,
      reachable: silent === undefined,
      counts:
        wire.counts === undefined
          ? null
          : {
              projects: wire.counts.projects,
              machines: wire.counts.machines,
              connected: wire.counts.connected,
            },
    },
    standby,
    setup:
      wire.setup === undefined
        ? null
        : {
            machine: wire.setup.machine,
            step: setupStepOf(wire.setup.step),
            failure:
              wire.setup.failure === undefined
                ? null
                : { step: setupStepOf(wire.setup.step), reason: wire.setup.failure.text },
          },
    move: shownMove === undefined ? null : moveOf(shownMove),
    takeover:
      silent === undefined || standby === null
        ? null
        : {
            hqLastAnsweredAt: silent.since ?? null,
            hqAlive: silent.standby_probe === "answers",
            standbyUnasked: silent.standby_probe === "unknown" || standby.state === "unknown",
            standbyHasUntil: standby.stamp,
            lossSeconds: seconds(silent.loss_s),
          },
    formerHq:
      wire.former_hq === undefined
        ? null
        : {
            machine: wire.former_hq.machine,
            fence: wire.former_hq.fenced ? "fenced" : "unconfirmed",
          },
    lastMove:
      lastMove === undefined
        ? null
        : {
            at: lastMove.ended ?? lastMove.started,
            from: lastMove.from,
            to: lastMove.to,
            outcome: lastMove.state === "done" ? "done" : "not_done",
          },
  };
}

function ineligibleOf(reason: WireReason, lastSeen: string | undefined): HqIneligible {
  switch (reason.code) {
    case "not_trusted":
      return { kind: "not_trusted" };
    case "needs_update":
      return { kind: "needs_update" };
    case "no_disk":
      return { kind: "no_disk" };
    case "is_hq":
      return { kind: "is_hq" };
    case "is_standby":
      return { kind: "is_standby" };
    case "behind":
      return { kind: "behind" };
    case "public_address":
      return { kind: "public_address" };
    case "offline":
      return { kind: "offline", since: lastSeen ?? null };
    default:
      return { kind: "other", text: reason.text };
  }
}

function mapCandidates(wire: WireCandidateList): HqCandidates {
  return {
    candidates: wire.candidates.map((candidate): HqCandidate => ({
      machine: candidate.machine,
      ineligible:
        candidate.reasons[0] === undefined
          ? null
          : ineligibleOf(candidate.reasons[0], candidate.last_seen),
      sessionsRunning: candidate.sessions_running,
    })),
    preview: {
      projects: wire.preview.projects,
      secrets: wire.preview.secrets,
      firstCopySeconds: seconds(wire.preview.first_copy_s),
      behindSeconds: seconds(wire.preview.behind_s),
    },
  };
}

function mapPreflight(wire: WirePreflight, now: number): HqSwapPlan {
  return {
    id: wire.id,
    from: wire.from,
    to: wire.to,
    checks: wire.checks.map((check) => ({
      id: check.code,
      problem: check.ok ? null : check.text === "" ? check.code : check.text,
      fix: check.ok || check.fix === undefined || check.fix === "" ? null : check.fix,
    })),
    projects: wire.projects,
    downSeconds: seconds(wire.down_s),
    copySeconds: seconds(wire.copy_s),
    restoreSeconds: seconds(wire.restore_s),
    sessionsStopped: wire.sessions_stopped,
    publicAddress:
      wire.public_address === undefined
        ? null
        : { members: wire.public_address.members, address: wire.public_address.address },
    absentMembers: wire.unseen.map((member) => ({
      machine: member.machine,
      unseenSeconds:
        member.last_seen === undefined
          ? null
          : Math.max(0, Math.round((now - ms(member.last_seen)) / 1000)),
    })),
  };
}

/** What a refusal means to a person, by its reason code; for another code, the daemon's sentence. */
export const CHANGED = "HQ or the standby changed since you looked. Look at the screen again.";
const REFUSALS: Record<string, string> = {
  stale: CHANGED,
  not_owner: "Only the team's owner can move HQ or choose a standby.",
  no_engine: "The program on this machine cannot move HQ.",
  hq_alive: "HQ is answering the standby, so use Swap instead of Take over.",
};

const isRefusal = Schema.is(HqRefusedError);

const refusalText = (cause: unknown): never => {
  if (isRefusal(cause)) throw new Error(REFUSALS[cause.reason] ?? cause.message);
  throw cause;
};

/** The adapter the screen calls, over the routes in `transport`. */
export function createHqAdapter(transport: HqTransport, clock: () => number = Date.now): HqAdapter {
  const run = async <A>(call: () => Promise<A>): Promise<A> => call().catch(refusalText);
  const done = async (call: () => Promise<unknown>) => {
    await run(call);
  };
  return {
    status: (environmentId) =>
      run(() => transport.status(environmentId)).then((wire) => mapStatus(wire, clock())),
    candidates: (environmentId) =>
      run(() => transport.candidates(environmentId)).then(mapCandidates),
    setStandby: (environmentId, machine, shown) =>
      done(() => transport.setStandby(environmentId, { machine, ...shown })),
    clearStandby: (environmentId, machine, shown) =>
      done(() => transport.releaseStandby(environmentId, { machine, ...shown })),
    swapPlan: (environmentId, to) =>
      run(() => transport.move(environmentId, { to, check_only: true })).then((answer) =>
        mapPreflight(answer.preflight, clock()),
      ),
    swap: async (environmentId, request) => {
      const answer = await run(() =>
        transport.move(environmentId, {
          to: request.to,
          plan_id: request.planId,
          from: request.from,
          epoch: request.epoch,
        }),
      );
      if (answer.move !== undefined) return;
      // A failed check is a 200 with no move, not an error: say which check, never "done".
      const failed = answer.preflight.checks.find((check) => !check.ok);
      throw new Error(
        failed === undefined
          ? "HQ did not start the move."
          : `HQ did not start the move. ${failed.text} ${failed.fix ?? ""}`.trim(),
      );
    },
    moveControl: (environmentId, control, moveId) =>
      done(() =>
        control === "cancel"
          ? transport.abortMove(environmentId, { move_id: moveId })
          : // A failed move waits for resume: "try again" and "resume" are the same route.
            transport.resumeMove(environmentId, { move_id: moveId }),
      ),
    takeOver: (environmentId, request) =>
      done(() =>
        transport.promote(environmentId, {
          machine: request.standby,
          from: request.from,
          epoch: request.epoch,
          old_home_is_down: request.oldHomeIsDown,
          ...(request.withoutSecrets ? { without_secrets: true } : {}),
        }),
      ),
    formerHqAction: (environmentId, action, machine, shown) =>
      done(() =>
        action === "remove_copy"
          ? transport.retire(environmentId, { machine, ...shown })
          : // Using the old HQ as the standby is choosing it, at the new HQ.
            transport.setStandby(environmentId, { machine, ...shown }),
      ),
  };
}
