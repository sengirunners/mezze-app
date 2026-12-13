import type { EnvironmentId } from "@t3tools/contracts";

/**
 * What the HQ screen shows and presses, in its own words. `hqRoutes.ts` builds it from Potluck's
 * wire types (hqWire.ts), so a wire change touches that file and not the screen.
 */

export type HqMachine = string;

export type HqStandbyState = "ready" | "copying" | "unreachable" | "unknown";

/** Whether the standby holds HQ's secrets; `unknown` when HQ is silent and it could not be asked. */
export type HqSecrets = "held" | "missing" | "unknown";

export interface HqStandby {
  readonly machine: HqMachine;
  readonly state: HqStandbyState;
  /** How far the standby's newest set trails HQ; null before the first set or when unknown. */
  readonly behindSeconds: number | null;
  /** The newest set it holds restored: it has everything up to this time. */
  readonly stamp: string | null;
  readonly secrets: HqSecrets;
  /** Plain reasons it cannot take HQ now, other than being behind (a takeover may be behind). */
  readonly blockers: readonly string[];
}

export type HqSetupStep = "asking" | "copying" | "checking" | "ready";

/** Choosing a standby, as it runs or failed; the machine stays as it was on a failure. */
export interface HqSetup {
  readonly machine: HqMachine;
  readonly step: HqSetupStep;
  readonly failure: { readonly step: HqSetupStep; readonly reason: string } | null;
}

export type HqMoveKind = "swap" | "promote" | "retire";

export interface HqMoveStep {
  /** A step id HQ knows; a newer HQ may add one, which the screen shows as a generic row. */
  readonly id: string;
  readonly state: "pending" | "running" | "done" | "failed" | "skipped";
}

export interface HqStraggler {
  readonly machine: HqMachine;
  /** Plain words: "offline", "needs an update", or HQ's own phrase. */
  readonly why: string;
}

export interface HqMove {
  readonly id: string;
  readonly kind: HqMoveKind;
  readonly from: HqMachine;
  readonly to: HqMachine;
  readonly steps: readonly HqMoveStep[];
  /** The step now running, or the one that stopped, or `done`. */
  readonly step: string;
  /**
   * running: the step is working. failed: a step before `flip` stopped (or the move was called
   * off, see `aborted`). half_flipped: a crash between the two halves of `flip`. done: it ended.
   */
  readonly state: "running" | "failed" | "half_flipped" | "done";
  readonly failure: { readonly step: string; readonly reason: string } | null;
  /** The move was called off or rolled back: HQ is on `from` with nothing lost. */
  readonly aborted: boolean;
  /** Members reconnecting; null until the follow step. */
  readonly following: {
    readonly reconnected: number;
    readonly total: number;
    readonly stragglers: readonly HqStraggler[];
  } | null;
  /** Seconds the people on the other machines wait, from HQ's measure of the last backup. */
  readonly remainingSeconds: number | null;
}

/** HQ does not answer this machine: the owner may promote the standby. */
export interface HqTakeover {
  /** When HQ last answered, as the owner's own machine saw it; null if it never did. */
  readonly hqLastAnsweredAt: string | null;
  /** The standby answers HQ's probe: Swap is the right button, not Take over. */
  readonly hqAlive: boolean;
  /** The standby could not be asked whether HQ answers it. */
  readonly standbyUnasked: boolean;
  /** The last set the standby holds, so the loss is stated by time. */
  readonly standbyHasUntil: string | null;
  readonly lossSeconds: number | null;
}

/** The old HQ after a takeover. */
export interface HqFormerHq {
  readonly machine: HqMachine;
  /** unconfirmed: the new HQ's probe has not seen it fenced yet. */
  readonly fence: "unconfirmed" | "fenced";
}

export interface HqStatus {
  /** HQ's term: a press names it, so HQ refuses one made on an older screen. */
  readonly epoch: number;
  /** The caller owns every team project this home holds. */
  readonly canManage: boolean;
  /** The machine this page is served by; `hqUrl` is where HQ is now when it is parked. */
  readonly servedBy: {
    readonly machine: HqMachine;
    readonly parked: boolean;
    /** What the machine answering is; a word a newer HQ adds reads like any other parked state. */
    readonly state: string;
    readonly hqUrl: string | null;
  };
  readonly hq: {
    readonly machine: HqMachine;
    /** serving, frozen (paused for a move), fenced or standby; as HQ's daemon says. */
    readonly state: string;
    readonly reachable: boolean;
    /** HQ's own counts; null while it is silent. */
    readonly counts: {
      readonly projects: number;
      readonly machines: number;
      readonly connected: number;
    } | null;
  };
  readonly standby: HqStandby | null;
  readonly setup: HqSetup | null;
  /** The running move, a stopped one waiting, or one that just finished (so its banner shows once). */
  readonly move: HqMove | null;
  readonly takeover: HqTakeover | null;
  readonly formerHq: HqFormerHq | null;
  readonly lastMove: {
    readonly at: string;
    readonly from: HqMachine;
    readonly to: HqMachine;
    /** not_done: called off or rolled back, nothing moved. */
    readonly outcome: "done" | "not_done";
  } | null;
}

export type HqIneligible =
  | { readonly kind: "not_trusted" }
  | { readonly kind: "needs_update" }
  | { readonly kind: "offline"; readonly since: string | null }
  | { readonly kind: "no_disk" }
  | { readonly kind: "public_address" }
  | { readonly kind: "is_hq" }
  | { readonly kind: "is_standby" }
  | { readonly kind: "behind" }
  /** A reason a newer HQ added: its own plain text. */
  | { readonly kind: "other"; readonly text: string };

export interface HqCandidate {
  readonly machine: HqMachine;
  readonly ineligible: HqIneligible | null;
  /** The agent sessions it would stop to become the standby. */
  readonly sessionsRunning: number;
}

/** The numbers behind the "Make X the standby" confirm: HQ's, for any machine, then the pick's. */
export interface HqStandbyPreview {
  readonly sessionsRunning: number;
  readonly projects: number;
  /** Plain names of the secrets the standby will hold. */
  readonly secrets: readonly string[];
  readonly firstCopySeconds: number | null;
  readonly behindSeconds: number | null;
}

export interface HqCandidates {
  readonly candidates: readonly HqCandidate[];
  readonly preview: Omit<HqStandbyPreview, "sessionsRunning">;
}

export interface HqPreflightCheck {
  readonly id: string;
  /** The failed item's plain problem and its fix; null when it passed. */
  readonly problem: string | null;
  readonly fix: string | null;
}

/** Preflight (plan step 0) and the numbers behind the Swap confirm. */
export interface HqSwapPlan {
  /** Names this plan to `swap`, so HQ refuses a press that was shown another one. */
  readonly id: string;
  readonly from: HqMachine;
  readonly to: HqMachine;
  readonly checks: readonly HqPreflightCheck[];
  readonly projects: readonly string[];
  readonly downSeconds: number | null;
  readonly copySeconds: number | null;
  readonly restoreSeconds: number | null;
  readonly sessionsStopped: number;
  /** Members that reach HQ only through the public address, and that address. */
  readonly publicAddress: { readonly members: number; readonly address: string } | null;
  /** Member machines not seen lately; null seconds: never seen. */
  readonly absentMembers: ReadonlyArray<{
    readonly machine: HqMachine;
    readonly unseenSeconds: number | null;
  }>;
}

export type HqMoveControl = "cancel" | "retry" | "resume";
export type HqFormerHqAction = "use_as_standby" | "remove_copy";

/** HQ and its term as the owner saw them; HQ refuses a press whose screen has gone stale. */
export interface HqShown {
  readonly from: HqMachine;
  readonly epoch: number;
}

export const shownOf = (status: HqStatus): HqShown => ({
  from: status.hq.machine,
  epoch: status.epoch,
});

export interface HqSwapRequest extends HqShown {
  readonly planId: string;
  readonly to: HqMachine;
}

export interface HqTakeOverRequest extends HqShown {
  /** The standby the owner saw as reachable and current. */
  readonly standby: HqMachine;
  /** The plan's `--old-home-is-down`: the owner ticked that HQ is down for everyone. */
  readonly oldHomeIsDown: true;
  readonly withoutSecrets: boolean;
}

/** The actions the screen calls; each is the same command the CLI runs. */
export interface HqAdapter {
  readonly status: (environmentId: EnvironmentId) => Promise<HqStatus>;
  readonly candidates: (environmentId: EnvironmentId) => Promise<HqCandidates>;
  readonly setStandby: (
    environmentId: EnvironmentId,
    machine: HqMachine,
    shown: HqShown,
  ) => Promise<void>;
  readonly clearStandby: (
    environmentId: EnvironmentId,
    machine: HqMachine,
    shown: HqShown,
  ) => Promise<void>;
  /** Preflight for moving HQ to `to`, the standby. */
  readonly swapPlan: (environmentId: EnvironmentId, to: HqMachine) => Promise<HqSwapPlan>;
  readonly swap: (environmentId: EnvironmentId, request: HqSwapRequest) => Promise<void>;
  readonly moveControl: (
    environmentId: EnvironmentId,
    control: HqMoveControl,
    moveId: string,
  ) => Promise<void>;
  readonly takeOver: (environmentId: EnvironmentId, request: HqTakeOverRequest) => Promise<void>;
  readonly formerHqAction: (
    environmentId: EnvironmentId,
    action: HqFormerHqAction,
    machine: HqMachine,
    shown: HqShown,
  ) => Promise<void>;
}
