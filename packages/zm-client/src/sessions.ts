// oxlint-disable effecttsgo/node-builtin-import -- zm's session routes are socket-only (API.md "local"); Effect's HTTP client has no Unix socket transport.
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { ZmPresence } from "./environments.ts";

// Structured sessions (SPEC 8 "Structured sessions", API.md). zm adds fields freely, so
// decoders name only what T3 reads.

export const ZmUsage = Schema.Struct({
  input_tokens: Schema.optionalKey(Schema.Number),
  output_tokens: Schema.optionalKey(Schema.Number),
  cached_input_tokens: Schema.optionalKey(Schema.Number),
  reasoning_tokens: Schema.optionalKey(Schema.Number),
  context_tokens: Schema.optionalKey(Schema.Number),
  context_window: Schema.optionalKey(Schema.Number),
  cost_usd: Schema.optionalKey(Schema.Number),
});
export type ZmUsage = typeof ZmUsage.Type;

export const ZmAgentCapabilities = Schema.Record(Schema.String, Schema.Boolean);
export type ZmAgentCapabilities = typeof ZmAgentCapabilities.Type;

/** One event of a structured session: a whole state of what it names, except deltas. */
export const ZmAgentEvent = Schema.Struct({
  seq: Schema.Number,
  at: Schema.String,
  type: Schema.String,
  turn: Schema.optionalKey(Schema.String),
  item: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
  role: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
  input: Schema.optionalKey(Schema.Unknown),
  output: Schema.optionalKey(Schema.String),
  exit_code: Schema.optionalKey(Schema.Number),
  parent: Schema.optionalKey(Schema.String),
  request: Schema.optionalKey(Schema.String),
  detail: Schema.optionalKey(Schema.String),
  options: Schema.optionalKey(Schema.Array(Schema.String)),
  decision: Schema.optionalKey(Schema.String),
  usage: Schema.optionalKey(ZmUsage),
  steps: Schema.optionalKey(
    Schema.Array(Schema.Struct({ text: Schema.String, status: Schema.optionalKey(Schema.String) })),
  ),
  op: Schema.optionalKey(Schema.String),
  ok: Schema.optionalKey(Schema.Boolean),
  error: Schema.optionalKey(Schema.Unknown),
  runtime_id: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  cwd: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
  capabilities: Schema.optionalKey(ZmAgentCapabilities),
  level: Schema.optionalKey(Schema.String),
});
export type ZmAgentEvent = typeof ZmAgentEvent.Type;

export const ZmEventsPage = Schema.Struct({
  events: Schema.Array(ZmAgentEvent),
  next: Schema.Number,
  state: Schema.optionalKey(Schema.String),
  ended: Schema.optionalKey(Schema.Boolean),
  truncated: Schema.optionalKey(Schema.Boolean),
});
export type ZmEventsPage = typeof ZmEventsPage.Type;

/** The fields of a Session answer the provider reads. */
export const ZmPipeSession = Schema.Struct({
  address: Schema.String,
  id: Schema.String,
  machine: Schema.String,
  agent: Schema.String,
  state: Schema.String,
  mode: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
  cwd: Schema.optionalKey(Schema.String),
  capabilities: Schema.optionalKey(ZmAgentCapabilities),
  /** The write caps the start applied, every kind (SPEC 8 "Safe outputs"); absent without caps. */
  safe_outputs: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
});
export type ZmPipeSession = typeof ZmPipeSession.Type;

export const ZmOpAnswer = Schema.Struct({
  op: Schema.String,
  ok: Schema.optionalKey(Schema.Boolean),
  pending: Schema.optionalKey(Schema.Boolean),
});
export type ZmOpAnswer = typeof ZmOpAnswer.Type;

export interface ZmCreatePipeSession {
  readonly agent: string;
  readonly cwd: string;
  readonly mode: "pipe";
  readonly model?: string;
  readonly approvals?: "ask" | "never";
  readonly resume?: string;
  readonly title?: string;
  /** Another machine of the cwd's team project (SPEC 8 "Sessions on other machines"). */
  readonly machine?: string;
  readonly client_request_id?: string;
  /** The first turn; with `continue_from`, after zm's handoff of that session (SPEC 8 "Pipe handoffs"). */
  readonly prompt?: string;
  readonly continue_from?: string;
  /** Tools the runtime runs without asking (SPEC 8 "Tool grant"; capability tools). */
  readonly allowed_tools?: ReadonlyArray<string>;
  /** Writes through zm the session may make, per kind (SPEC 8 "Safe outputs"). */
  readonly safe_outputs?: Readonly<Record<string, number>>;
}

export interface ZmTurnBody {
  readonly text: string;
  readonly model?: string;
  readonly images?: ReadonlyArray<string>;
  readonly steer?: true;
  readonly turn?: string;
}

export interface ZmAnswerBody {
  readonly request: string;
  readonly decision: "accept" | "accept_session" | "decline" | "cancel";
  readonly answer?: string;
}

export type ZmSessionOperation =
  | { readonly route: "turn"; readonly body: ZmTurnBody }
  | { readonly route: "interrupt"; readonly body: { readonly turn?: string } }
  | { readonly route: "answer"; readonly body: ZmAnswerBody }
  | { readonly route: "stop"; readonly body: Record<string, never> };

export class ZmSessionError extends Schema.TaggedError<ZmSessionError>()("ZmSessionError", {
  /** unreachable: no daemon on the socket; refused: zm answered 4xx/5xx; unexpected_output: unreadable JSON. */
  reason: Schema.Literals(["unreachable", "refused", "unexpected_output"]),
  status: Schema.optionalKey(Schema.Number),
  code: Schema.optionalKey(Schema.String),
  message: Schema.String,
}) {}

/**
 * One zm daemon's structured sessions. `session` is a session8 or a full address; addresses
 * are what let a session on another machine come through this daemon (zm-eakh.3.1).
 */
export interface ZmSessions {
  readonly create: (body: ZmCreatePipeSession) => Effect.Effect<ZmPipeSession, ZmSessionError>;
  readonly operate: (
    session: string,
    operation: ZmSessionOperation,
  ) => Effect.Effect<ZmOpAnswer, ZmSessionError>;
  /** Events after `after`, oldest first; ends after the session's last event. */
  readonly events: (session: string, after: number) => Stream.Stream<ZmAgentEvent, ZmSessionError>;
}

/** `$ZM_HOME/zm.sock`, else `~/.zm/zm.sock` (API.md). */
export function zmSocketPath(zmHome: string | undefined, env: NodeJS.ProcessEnv = process.env) {
  const home = zmHome?.trim() || env.ZM_HOME?.trim() || NodePath.join(NodeOS.homedir(), ".zm");
  return NodePath.join(home, "zm.sock");
}

const ZmErrorBody = Schema.Struct({
  error: Schema.Struct({
    code: Schema.optionalKey(Schema.String),
    message: Schema.optionalKey(Schema.String),
  }),
});
const decodeErrorBody = Schema.decodeUnknownOption(Schema.fromJsonString(ZmErrorBody));
const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const encodeBody = (body: unknown) =>
  encodeJson(body).pipe(
    Effect.mapError(
      (cause) =>
        new ZmSessionError({
          reason: "unexpected_output",
          message: `Cannot encode: ${cause.message}`,
        }),
    ),
  );

const EVENTS_WAIT_S = 25;
const EVENTS_LIMIT = 1000;

function socketJson(socketPath: string) {
  const request = (method: "GET" | "POST", path: string, payload: string | undefined) =>
    Effect.callback<{ readonly status: number; readonly text: string }, ZmSessionError>(
      (resume, signal) => {
        const req = NodeHttp.request(
          {
            socketPath,
            method,
            path,
            signal,
            headers: {
              accept: "application/json",
              ...(payload === undefined
                ? {}
                : {
                    "content-type": "application/json",
                    "content-length": Buffer.byteLength(payload),
                  }),
            },
          },
          (res) => {
            const chunks: Array<Buffer> = [];
            res.on("data", (chunk: Buffer) => chunks.push(chunk));
            res.on("end", () =>
              resume(
                Effect.succeed({
                  status: res.statusCode ?? 0,
                  text: Buffer.concat(chunks).toString("utf8"),
                }),
              ),
            );
            res.on("error", (cause) =>
              resume(
                Effect.fail(new ZmSessionError({ reason: "unreachable", message: cause.message })),
              ),
            );
          },
        );
        req.on("error", (cause: NodeJS.ErrnoException) => {
          if (signal.aborted) return;
          resume(
            Effect.fail(
              new ZmSessionError({
                reason: "unreachable",
                message:
                  cause.code === "ENOENT" || cause.code === "ECONNREFUSED"
                    ? `No zm daemon answers on ${socketPath}.`
                    : `zm daemon at ${socketPath}: ${cause.message}`,
              }),
            ),
          );
        });
        req.end(payload);
      },
    );

  const json = <S extends Schema.Top>(
    schema: S,
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ) =>
    Effect.flatMap(
      body === undefined
        ? request(method, path, undefined)
        : Effect.flatMap(encodeBody(body), (payload) => request(method, path, payload)),
      ({ status, text }) => {
        if (status >= 400) {
          const error = Option.getOrUndefined(decodeErrorBody(text))?.error;
          return Effect.fail(
            new ZmSessionError({
              reason: "refused",
              status,
              ...(error?.code ? { code: error.code } : {}),
              message: error?.message ?? `zm answered ${status} to ${method} ${path}.`,
            }),
          );
        }
        return Schema.decodeEffect(Schema.fromJsonString(schema))(text).pipe(
          Effect.mapError(
            (cause) =>
              new ZmSessionError({
                reason: "unexpected_output",
                message: `zm ${method} ${path} answered JSON T3 cannot read: ${cause.message}`,
              }),
          ),
        );
      },
    );

  return json;
}

export const ZmHealth = Schema.Struct({
  ok: Schema.Boolean,
  version: Schema.optionalKey(Schema.String),
  commit: Schema.optionalKey(Schema.String),
  machine: Schema.optionalKey(Schema.String),
});
export type ZmHealth = typeof ZmHealth.Type;

/** `GET /v0/health`: is a daemon serving on this socket. */
export const readZmHealth = (socketPath: string) =>
  socketJson(socketPath)(ZmHealth, "GET", "/v0/health");

/** `GET /v0/machines`: presence, with each machine's Z3 server (no CLI prints it). */
export const readZmPresence = (socketPath: string) =>
  socketJson(socketPath)(ZmPresence, "GET", "/v0/machines");

/** Talks to the daemon on its Unix socket as the machine owner, which every session route needs. */
export function makeZmSocketSessions(socketPath: string): ZmSessions {
  const json = socketJson(socketPath);
  const sessionPath = (session: string) => `/v0/sessions/${encodeURIComponent(session)}`;

  return {
    create: (body) => json(ZmPipeSession, "POST", "/v0/sessions", body),
    operate: (session, operation) =>
      json(ZmOpAnswer, "POST", `${sessionPath(session)}/${operation.route}`, operation.body),
    events: (session, after) =>
      Stream.paginate(after, (cursor: number) =>
        json(
          ZmEventsPage,
          "GET",
          `${sessionPath(session)}/events?after=${cursor}&limit=${EVENTS_LIMIT}&wait_s=${EVENTS_WAIT_S}`,
        ).pipe(
          Effect.map(
            (page) =>
              [
                page.events,
                page.ended === true ? Option.none<number>() : Option.some(page.next),
              ] as const,
          ),
        ),
      ),
  };
}
