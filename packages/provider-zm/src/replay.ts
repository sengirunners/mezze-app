// A zm replay transcript: `expect_outbound` frames are requests (`{method, path, body}`);
// `emit_inbound` frames are a request's answer (`{response}` or `{error}`) or an `{event}`, which
// a `session` address gives to that session's stream alone (an agent switch has two).
import type { ProviderReplayEntry, ProviderReplayTranscript } from "@t3tools/contracts";
import {
  type ZmAgentEvent,
  ZmAgentEvent as ZmAgentEventSchema,
  ZmOpAnswer,
  ZmPipeSession,
  ZmSessionError,
  type ZmSessions,
} from "@t3tools/zm-client/sessions";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

export const ZM_REPLAY_PROVIDER = "zm";
export const ZM_REPLAY_PROTOCOL = "zm.sessions-rest";
export const ZM_REPLAY_ANY = "<any>";

export interface ZmReplayRequest {
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly body?: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function matches(expected: unknown, actual: unknown): boolean {
  if (expected === ZM_REPLAY_ANY) return true;
  if (Array.isArray(expected))
    return (
      Array.isArray(actual) &&
      expected.length === actual.length &&
      expected.every((entry, index) => matches(entry, actual[index]))
    );
  if (isRecord(expected)) {
    if (!isRecord(actual)) return false;
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    return [...keys].every((key) => matches(expected[key], actual[key]));
  }
  return Object.is(expected, actual);
}

const decodeEvent = Schema.decodeUnknownOption(ZmAgentEventSchema);
const decodeSession = Schema.decodeUnknownEffect(ZmPipeSession);
const decodeOp = Schema.decodeUnknownEffect(ZmOpAnswer);
const RecordedError = Schema.Struct({
  status: Schema.optionalKey(Schema.Number),
  code: Schema.optionalKey(Schema.String),
  message: Schema.String,
});
const decodeError = Schema.decodeUnknownOption(RecordedError);

function eventOf(entry: ProviderReplayEntry | undefined): ZmAgentEvent | undefined {
  if (entry?.type !== "emit_inbound" || !isRecord(entry.frame) || !("event" in entry.frame))
    return undefined;
  return Option.getOrUndefined(decodeEvent(entry.frame.event));
}

function sessionOf(entry: ProviderReplayEntry | undefined): string | undefined {
  if (entry?.type !== "emit_inbound" || !isRecord(entry.frame)) return undefined;
  return typeof entry.frame.session === "string" ? entry.frame.session : undefined;
}

// Diagnostics only: the frames are plain JSON read from the transcript.
const show = (value: unknown) => JSON.stringify(value);

const mismatch = (message: string) => new ZmSessionError({ reason: "refused", message });

/**
 * Plays a transcript as a zm daemon. Events flow up to the next recorded request and wait
 * there until the adapter sends it, so a step (a steer, an interrupt, an answer) lands where
 * it was recorded. A request the transcript does not have next fails.
 */
export function makeZmReplaySessions(transcript: ProviderReplayTranscript): ZmSessions & {
  readonly remaining: () => number;
} {
  const entries = transcript.entries;
  let cursor = 0;
  let waiters: Array<() => void> = [];
  const advance = () => {
    cursor++;
    const woken = waiters;
    waiters = [];
    for (const wake of woken) wake();
  };
  const changed = Effect.callback<void>((resume) => {
    waiters.push(() => resume(Effect.void));
  });

  const exchange = Effect.fnUntraced(function* (request: ZmReplayRequest) {
    while (eventOf(entries[cursor]) !== undefined) yield* changed;
    const expected = entries[cursor];
    if (expected?.type !== "expect_outbound")
      return yield* mismatch(
        `zm replay ${transcript.scenario}: unexpected ${request.method} ${request.path} at entry ${cursor}`,
      );
    if (!matches(expected.frame, request))
      return yield* mismatch(
        `zm replay ${transcript.scenario}: entry ${cursor} expected ${show(expected.frame)}, got ${show(request)}`,
      );
    advance();
    // Events the daemon sent while the request was in flight come before its answer.
    while (eventOf(entries[cursor]) !== undefined) yield* changed;
    const answer = entries[cursor];
    if (answer?.type !== "emit_inbound" || !isRecord(answer.frame))
      return yield* mismatch(
        `zm replay ${transcript.scenario}: no answer recorded for entry ${cursor - 1}`,
      );
    advance();
    if ("error" in answer.frame) {
      const error = Option.getOrUndefined(decodeError(answer.frame.error));
      return yield* new ZmSessionError({
        reason: "refused",
        ...(error?.status === undefined ? {} : { status: error.status }),
        ...(error?.code === undefined ? {} : { code: error.code }),
        message: error?.message ?? "zm refused the request.",
      });
    }
    return answer.frame.response;
  });

  const unreadable = (cause: Schema.SchemaError) =>
    new ZmSessionError({ reason: "unexpected_output", message: cause.message });

  return {
    remaining: () => entries.length - cursor,
    create: (body) =>
      exchange({ method: "POST", path: "/v0/sessions", body }).pipe(
        Effect.flatMap((response) => decodeSession(response).pipe(Effect.mapError(unreadable))),
      ),
    operate: (session, operation) =>
      exchange({
        method: "POST",
        path: `/v0/sessions/${encodeURIComponent(session)}/${operation.route}`,
        body: operation.body,
      }).pipe(Effect.flatMap((response) => decodeOp(response).pipe(Effect.mapError(unreadable)))),
    // The transcript's end is not the session's end: the stream waits for the scope to close.
    events: (session) =>
      Stream.fromEffectRepeat(
        Effect.gen(function* () {
          for (;;) {
            const event = eventOf(entries[cursor]);
            const owner = sessionOf(entries[cursor]);
            if (event !== undefined && (owner === undefined || owner === session)) {
              advance();
              return event;
            }
            yield* changed;
          }
        }),
      ),
  };
}
