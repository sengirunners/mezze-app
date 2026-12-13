import type { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

/**
 * Potluck's HQ routes (kit/api/authority.go, potluck-private) as JSON: its names and codes, a Go
 * pointer as `?`, times as RFC 3339. A code this file does not list is shown as its plain text.
 */

type Code<Known extends string> = Known | (string & {});

export type WireHqState = Code<"serving" | "frozen" | "fenced" | "standby">;
export type WireStandbyState = Code<"none" | "copying" | "ready" | "unreachable" | "unknown">;
export type WireSetupStep = Code<"asking" | "copying" | "checking" | "ready">;
export type WireMoveKind = Code<"swap" | "promote" | "retire">;
export type WireMoveState = Code<
  "running" | "failed" | "half_flipped" | "aborted" | "rolled_back" | "done"
>;
export type WireStepId = Code<
  | "preflight"
  | "freeze"
  | "final_set"
  | "restore"
  | "verify"
  | "flip"
  | "follow"
  // A forced takeover's first step; no screen button forces one, but the log may show it.
  | "fence_old"
>;
export type WireStepState = Code<"pending" | "running" | "done" | "failed" | "skipped">;
export type WireProbe = Code<"answers" | "silent" | "unknown">;
export type WireReasonCode = Code<
  | "not_trusted"
  | "needs_update"
  | "offline"
  | "no_disk"
  | "public_address"
  | "is_hq"
  | "is_standby"
  | "behind"
  | "no_engine"
  | "stale"
  | "not_owner"
  | "hq_alive"
>;
export type WireCheckCode = Code<
  | "hq_serving"
  | "standby_following"
  | "standby_build"
  | "standby_disk"
  | "member_builds"
  | "public_address"
  | "secrets_acked"
  | "no_restore_marker"
>;

export interface WireReason {
  readonly code: WireReasonCode;
  readonly text: string;
}

export interface WireStandbySet {
  readonly stamp: string;
  readonly lag_s: number;
}

export interface WireStandbyStatus {
  readonly machine: string;
  readonly state: WireStandbyState;
  readonly set?: WireStandbySet;
  /** Left out when not known: false always means "it holds none". */
  readonly has_secrets?: boolean;
  readonly reasons: readonly WireReason[];
}

export interface WireStandbySetup {
  readonly machine: string;
  readonly step: WireSetupStep;
  readonly failure?: WireReason;
}

export interface WireServedBy {
  readonly machine: string;
  readonly state: WireHqState;
  readonly successor_url?: string;
}

export interface WireCounts {
  readonly projects: number;
  readonly machines: number;
  readonly connected: number;
}

export interface WireSilence {
  readonly since?: string;
  readonly standby_probe: WireProbe;
  readonly loss_s?: number;
}

export interface WireFormerHq {
  readonly machine: string;
  readonly fenced: boolean;
}

export interface WireMoveStep {
  readonly id: WireStepId;
  readonly state: WireStepState;
  readonly start?: string;
  readonly end?: string;
  readonly detail?: string;
}

export interface WireStraggler {
  readonly machine: string;
  readonly reason: WireReason;
}

export interface WireFollow {
  readonly reconnected: number;
  readonly total: number;
  readonly stragglers: readonly WireStraggler[];
}

export interface WireHomeMove {
  readonly id: string;
  readonly kind: WireMoveKind;
  readonly state: WireMoveState;
  readonly from: string;
  readonly to: string;
  readonly steps: readonly WireMoveStep[];
  readonly follow?: WireFollow;
  readonly remaining_s?: number;
  readonly by: { readonly identity: string; readonly machine: string; readonly at: string };
  readonly started: string;
  readonly ended?: string;
  readonly failure?: string;
}

/** GET /v0/authority */
export interface WireAuthorityStatus {
  readonly served_by: WireServedBy;
  readonly machine: string;
  readonly state: WireHqState;
  readonly epoch: number;
  readonly can_manage: boolean;
  readonly counts?: WireCounts;
  readonly silent?: WireSilence;
  readonly standby: WireStandbyStatus;
  readonly setup?: WireStandbySetup;
  readonly move?: WireHomeMove;
  readonly last_move?: WireHomeMove;
  readonly former_hq?: WireFormerHq;
}

export interface WireCandidate {
  readonly machine: string;
  readonly online: boolean;
  readonly last_seen?: string;
  readonly reasons: readonly WireReason[];
  readonly sessions_running: number;
}

export interface WireStandbyPreview {
  readonly projects: number;
  readonly secrets: readonly string[];
  readonly first_copy_s?: number;
  readonly behind_s?: number;
}

/** GET /v0/authority/candidates */
export interface WireCandidateList {
  readonly preview: WireStandbyPreview;
  readonly candidates: readonly WireCandidate[];
}

/** What the screen showed when the owner pressed; HQ refuses the press when it no longer holds. */
export interface WireShown {
  readonly from: string;
  readonly epoch: number;
}

/** POST /v0/authority/standby and /standby/release */
export interface WireStandbyRequest extends WireShown {
  readonly machine: string;
}

/** POST /v0/authority/move: with `check_only`, the preflight alone. */
export interface WireMoveRequest extends Partial<WireShown> {
  readonly to: string;
  readonly check_only?: boolean;
  readonly plan_id?: string;
}

export interface WirePreflightCheck {
  readonly code: WireCheckCode;
  readonly ok: boolean;
  readonly text: string;
  readonly fix?: string;
}

export interface WirePreflight {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly checks: readonly WirePreflightCheck[];
  readonly projects: readonly string[];
  readonly sessions_stopped: number;
  readonly down_s?: number;
  readonly copy_s?: number;
  readonly restore_s?: number;
  readonly public_address?: { readonly address: string; readonly members: number };
  readonly unseen: ReadonlyArray<{ readonly machine: string; readonly last_seen?: string }>;
}

export interface WireMoveAnswer {
  readonly preflight: WirePreflight;
  /** Only once the move has started: a failed check is an answer with no move. */
  readonly move?: WireHomeMove;
}

/** POST /v0/authority/move/abort and /move/resume (at the parked old HQ). */
export interface WireMoveControl {
  readonly move_id: string;
}

/** POST /v0/authority/promote (an owner's own press, at the parked standby). */
export interface WirePromoteRequest extends WireShown {
  readonly machine: string;
  readonly old_home_is_down?: boolean;
  readonly without_secrets?: boolean;
  // `force` is CLI-only: no screen has a button for it, so it is not here.
}

/** POST /v0/authority/retire (at the fenced, parked old HQ). */
export type WireRetireRequest = WireStandbyRequest;

/** An HQ route's refusal: the `reason` in the error's data. A transport throws it for a refusal. */
export class HqRefusedError extends Schema.TaggedError<HqRefusedError>()("HqRefusedError", {
  reason: Schema.String,
  /** The daemon's own sentence, for a reason the screen has no words for. */
  text: Schema.optionalKey(Schema.String),
}) {
  override get message(): string {
    return this.text ?? this.reason;
  }
}

/**
 * One method per route. The abort, resume, promote and retire routes answer at a parked machine,
 * so the transport sends each to the machine it is for; the screen never addresses a machine.
 */
export interface HqTransport {
  readonly status: (environmentId: EnvironmentId) => Promise<WireAuthorityStatus>;
  readonly candidates: (environmentId: EnvironmentId) => Promise<WireCandidateList>;
  readonly setStandby: (
    environmentId: EnvironmentId,
    request: WireStandbyRequest,
  ) => Promise<WireAuthorityStatus>;
  readonly releaseStandby: (
    environmentId: EnvironmentId,
    request: WireStandbyRequest,
  ) => Promise<WireAuthorityStatus>;
  readonly move: (
    environmentId: EnvironmentId,
    request: WireMoveRequest,
  ) => Promise<WireMoveAnswer>;
  readonly abortMove: (
    environmentId: EnvironmentId,
    request: WireMoveControl,
  ) => Promise<WireHomeMove>;
  readonly resumeMove: (
    environmentId: EnvironmentId,
    request: WireMoveControl,
  ) => Promise<WireHomeMove>;
  readonly promote: (
    environmentId: EnvironmentId,
    request: WirePromoteRequest,
  ) => Promise<WireHomeMove>;
  readonly retire: (
    environmentId: EnvironmentId,
    request: WireRetireRequest,
  ) => Promise<WireHomeMove>;
}
