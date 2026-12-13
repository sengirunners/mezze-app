import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ZmId, type ZmSessionShow } from "./schema.ts";

/** One thing a session still owes, as zm's records show it (`zm owed --json`). */
export const ZmOwedItem = Schema.Struct({
  kind: Schema.String,
  ref: Schema.String,
  title: Schema.String,
  state: Schema.String,
  project: Schema.optionalKey(Schema.String),
  area: Schema.optionalKey(Schema.String),
  holder: Schema.optionalKey(Schema.String),
  since: Schema.optionalKey(Schema.String),
});
export type ZmOwedItem = typeof ZmOwedItem.Type;

/** What zm cannot show: a source that failed or read part, or work it keeps no record of. */
export const ZmOwedGap = Schema.Struct({
  kind: Schema.String,
  name: Schema.String,
  why: Schema.String,
});
export type ZmOwedGap = typeof ZmOwedGap.Type;

export const ZmOwed = Schema.Struct({
  for: Schema.String,
  subject: Schema.String,
  sessions: Schema.Array(Schema.String),
  items: Schema.Array(ZmOwedItem),
  unknown: Schema.Array(ZmOwedGap),
});
export type ZmOwed = typeof ZmOwed.Type;

/** The T3 thread whose own zm session's list is wanted. */
export const ZmOwedInput = Schema.Struct({ threadId: ZmId });
export type ZmOwedInput = typeof ZmOwedInput.Type;

/** One session's list, never the person's: a thread shows only what it started. */
export const owedArgs = (session: string): ReadonlyArray<string> => [
  "owed",
  "--json",
  "--session",
  session,
];

/** `zm ls --json`, reduced to what finds a thread's session. */
export const ZmLiveSessions = Schema.Struct({
  sessions: Schema.Array(
    Schema.Struct({ address: Schema.String, runtime_id: Schema.optionalKey(Schema.String) }),
  ),
});
export type ZmLiveSessions = typeof ZmLiveSessions.Type;

/** zm answered that no such session exists, as opposed to failing to answer. */
export const isZmNotFound = (error: { readonly message: string }) =>
  error.message.includes('"code":"not_found"');

/**
 * This thread's zm session's list, or undefined when it has none. A session zm launched has an id
 * unrelated to its runtime id, so live ones are matched by runtime id; an ended one by the first 8
 * characters (zm's name for a session it did not launch), confirmed against the full id.
 */
export const owedForThreadSession = Effect.fn("zm.owedForThreadSession")(function* <E>(input: {
  readonly nativeId: string | undefined;
  readonly attachedAddress: string | undefined;
  readonly liveSessions: Effect.Effect<ZmLiveSessions, E>;
  /** Ended sessions too (`zm ls --all`, large): given only for a session zm launched. */
  readonly allSessions: Effect.Effect<ZmLiveSessions, E> | undefined;
  readonly showSession: (name: string) => Effect.Effect<typeof ZmSessionShow.Type | undefined, E>;
  readonly owed: (args: ReadonlyArray<string>) => Effect.Effect<ZmOwed, E>;
}) {
  if (input.attachedAddress !== undefined) {
    return yield* input.owed(owedArgs(input.attachedAddress));
  }
  const nativeId = input.nativeId;
  if (!nativeId) return undefined;
  const byRuntime = (list: ZmLiveSessions) =>
    list.sessions.find((session) => session.runtime_id === nativeId);
  const live = byRuntime(yield* input.liveSessions);
  if (live !== undefined) return yield* input.owed(owedArgs(live.address));
  if (input.allSessions !== undefined) {
    const ended = byRuntime(yield* input.allSessions);
    return ended === undefined ? undefined : yield* input.owed(owedArgs(ended.address));
  }
  if (nativeId.length < 8) return undefined;
  const name = nativeId.slice(0, 8);
  const ended = yield* input.showSession(name);
  if (ended?.runtime_id !== nativeId) return undefined;
  return yield* input.owed(owedArgs(name));
});

export type OwedAction =
  | { readonly kind: "open_url"; readonly url: string }
  /** Home with that ask's card open. */
  | { readonly kind: "open_decisions"; readonly askId: string }
  | { readonly kind: "stop"; readonly address: string };

export interface OwedRow {
  readonly key: string;
  readonly sentence: string;
  readonly action: OwedAction | undefined;
}

export interface OwedView {
  /** Empty means nothing is owed and the panel is not shown. */
  readonly rows: ReadonlyArray<OwedRow>;
  /** zm could not read all of it (a source failed or read part): the list may be short. */
  readonly incomplete: boolean;
  /** What zm cannot see, for the details toggle only. */
  readonly unknown: ReadonlyArray<ZmOwedGap>;
}

const quoted = (title: string) => `“${title.trim()}”`;
const isUrl = (ref: string) => /^https?:\/\//.test(ref);

function rowFor(item: ZmOwedItem): OwedRow {
  const key = `${item.kind}:${item.ref}`;
  const title = item.title.trim();
  switch (item.kind) {
    case "pr":
      return {
        key,
        sentence: title
          ? `A pull request, ${quoted(title)}, is still open.`
          : "A pull request is still open.",
        action: isUrl(item.ref) ? { kind: "open_url", url: item.ref } : undefined,
      };
    case "ask_open":
      return {
        key,
        sentence: title
          ? `A question is waiting for an answer: ${quoted(title)}.`
          : "A question is waiting for an answer.",
        action: { kind: "open_decisions", askId: item.ref },
      };
    case "ask_not_done":
      return {
        key,
        sentence: title
          ? `${quoted(title)} was approved but is not done yet.`
          : "An approved request is not done yet.",
        action: { kind: "open_decisions", askId: item.ref },
      };
    case "work":
      return {
        key,
        sentence: title
          ? `Work on ${quoted(title)} is not finished.`
          : "A piece of work is not finished.",
        action: undefined,
      };
    case "lane":
      // A lane's title is its session name, which means nothing to an owner.
      return {
        key,
        sentence:
          item.state === "running"
            ? "A helper this chat started is still working."
            : item.state === "needs_human"
              ? "A helper this chat started is waiting for you."
              : "A helper this chat started has finished but is still open.",
        action: { kind: "stop", address: item.ref },
      };
    default:
      // A kind zm adds later: its title may be an internal name, so it is not shown.
      return {
        key,
        sentence: "Something else this chat started is still open.",
        action: undefined,
      };
  }
}

const ORDER = ["ask_open", "ask_not_done", "pr", "work", "lane"];
const rank = (kind: string) => {
  const index = ORDER.indexOf(kind);
  return index === -1 ? ORDER.length : index;
};

/** The end-of-turn panel's rows: one plain sentence and at most one action each. */
export function owedView(list: ZmOwed | null | undefined): OwedView {
  if (!list) return { rows: [], incomplete: false, unknown: [] };
  const rows = [...list.items].sort((a, b) => rank(a.kind) - rank(b.kind)).map(rowFor);
  return {
    rows,
    incomplete: list.unknown.some((gap) => gap.kind !== "not_recorded"),
    unknown: list.unknown,
  };
}
