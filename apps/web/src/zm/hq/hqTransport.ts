import type { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { HqRefusedError, type HqTransport, type WireAuthorityStatus } from "./hqWire";

/**
 * The HQ routes over any way of reaching a daemon: what a raw answer means. Only an answer that is
 * the route's own result comes back as one; everything else is thrown.
 */

export interface HqAnswer {
  readonly status: number;
  /** The decoded JSON body; undefined when there was none. */
  readonly body: unknown;
}

/** Sends one request to the machine that route answers at (HQ, or the parked one; see HqTransport). */
export type HqSend = (
  environmentId: EnvironmentId,
  request: { readonly method: "GET" | "POST"; readonly path: string; readonly body?: unknown },
) => Promise<HqAnswer>;

const HQ_PATHS = {
  status: "/v0/authority",
  candidates: "/v0/authority/candidates",
  standby: "/v0/authority/standby",
  standbyRelease: "/v0/authority/standby/release",
  move: "/v0/authority/move",
  moveAbort: "/v0/authority/move/abort",
  moveResume: "/v0/authority/move/resume",
  promote: "/v0/authority/promote",
  retire: "/v0/authority/retire",
} as const;

/** A replica put the press in its outbox because HQ was away: it has not happened. */
export class HqQueuedError extends Schema.TaggedError<HqQueuedError>()("HqQueuedError", {}) {
  override get message(): string {
    return "HQ could not be reached, so this has not happened. It waits on this machine and may happen when HQ answers again.";
  }
}

/** A failure that is no HQ refusal, or an answer that is not the route's. */
export class HqAnswerError extends Schema.TaggedError<HqAnswerError>()("HqAnswerError", {
  text: Schema.String,
}) {
  override get message(): string {
    return this.text;
  }
}

const ErrorBody = Schema.Struct({
  error: Schema.Struct({
    message: Schema.optionalKey(Schema.String),
    hint: Schema.optionalKey(Schema.String),
    data: Schema.optionalKey(Schema.Unknown),
  }),
});
const Refusal = Schema.Struct({ reason: Schema.String });
const decodeError = Schema.decodeUnknownOption(ErrorBody);
const decodeRefusal = Schema.decodeUnknownOption(Refusal);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const unreadable = () => new HqAnswerError({ text: "HQ's answer could not be read." });

/** What an answer must hold to be a route's result; a dotted key looks inside an object. */
type Shape = Readonly<Record<string, "object" | "string" | "number" | "boolean" | "array">>;
const STATUS: Shape = {
  served_by: "object",
  "served_by.state": "string",
  machine: "string",
  state: "string",
  epoch: "number",
  can_manage: "boolean",
  standby: "object",
  "standby.machine": "string",
  "standby.state": "string",
  "standby.reasons": "array",
};
const CANDIDATES: Shape = {
  preview: "object",
  "preview.secrets": "array",
  candidates: "array",
};
const MOVE_ANSWER: Shape = {
  preflight: "object",
  "preflight.id": "string",
  "preflight.checks": "array",
  "preflight.projects": "array",
  "preflight.unseen": "array",
};
const HOME_MOVE: Shape = { id: "string", kind: "string", state: "string", steps: "array" };

const at = (body: Record<string, unknown>, path: string): unknown =>
  path.split(".").reduce<unknown>((value, key) => (isObject(value) ? value[key] : undefined), body);

const fits = (body: Record<string, unknown>, shape: Shape) =>
  Object.entries(shape).every(([path, kind]) => {
    const value = at(body, path);
    if (kind === "array") return Array.isArray(value);
    return kind === "object" ? isObject(value) : typeof value === kind;
  });

/** The answer's result, or the error it is. */
function hqResult<A>(answer: HqAnswer, shape: Shape): A {
  // An HQ route never answers 202 itself: it is a replica's outbox, whatever its body says.
  if (answer.status === 202) throw new HqQueuedError();
  if (answer.status !== 200) {
    const error = Option.getOrUndefined(decodeError(answer.body))?.error;
    const text = [error?.message, error?.hint].filter((part) => part).join(" ");
    const refusal = Option.getOrUndefined(decodeRefusal(error?.data));
    if (refusal !== undefined) {
      throw new HqRefusedError({ reason: refusal.reason, ...(text === "" ? {} : { text }) });
    }
    throw new HqAnswerError({
      text: text === "" ? `HQ answered with an error (${answer.status}).` : text,
    });
  }
  if (!isObject(answer.body) || !fits(answer.body, shape)) throw unreadable();
  return answer.body as A;
}

/**
 * Anything but true or false for `has_secrets` is "not known": it is taken out, so the screen never
 * reads it as "holds none" or as "holds them".
 */
function hqStatusResult(answer: HqAnswer): WireAuthorityStatus {
  const status = hqResult<WireAuthorityStatus>(answer, STATUS);
  if (typeof status.standby.has_secrets === "boolean") return status;
  const { has_secrets: _unknown, ...standby } = status.standby;
  return { ...status, standby };
}

export function createHqTransport(send: HqSend): HqTransport {
  const get = (environmentId: EnvironmentId, path: string) =>
    send(environmentId, { method: "GET", path });
  const post = (environmentId: EnvironmentId, path: string, body: unknown) =>
    send(environmentId, { method: "POST", path, body });
  return {
    status: async (env) => hqStatusResult(await get(env, HQ_PATHS.status)),
    candidates: async (env) => hqResult(await get(env, HQ_PATHS.candidates), CANDIDATES),
    setStandby: async (env, request) => hqStatusResult(await post(env, HQ_PATHS.standby, request)),
    releaseStandby: async (env, request) =>
      hqStatusResult(await post(env, HQ_PATHS.standbyRelease, request)),
    move: async (env, request) => hqResult(await post(env, HQ_PATHS.move, request), MOVE_ANSWER),
    abortMove: async (env, request) =>
      hqResult(await post(env, HQ_PATHS.moveAbort, request), HOME_MOVE),
    resumeMove: async (env, request) =>
      hqResult(await post(env, HQ_PATHS.moveResume, request), HOME_MOVE),
    promote: async (env, request) =>
      hqResult(await post(env, HQ_PATHS.promote, request), HOME_MOVE),
    retire: async (env, request) => hqResult(await post(env, HQ_PATHS.retire, request), HOME_MOVE),
  };
}
