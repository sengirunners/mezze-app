// oxlint-disable effecttsgo/node-builtin-import -- joins the store path the same way push.ts does.
/**
 * Links each zm ask to the T3 thread whose agent asked: the asking session's `runtime_id` is the
 * provider's own session id, which T3 keeps as the provider thread's native id. Answers go into
 * that thread once. See docs/zm/questions.md.
 */
import * as NodePath from "node:path";

import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { isClosingQuestionAsk } from "./closingQuestions.ts";
import { answeredByOther, askHeadline, isSentBack } from "./decisions.ts";
import { ZmError, type ZmAsk } from "./schema.ts";

const AskThreadStore = Schema.Struct({
  v: Schema.Literal(1),
  /** Answers decided before this were history when the store began; they are never sent. */
  since: Schema.String,
  /** Ask id → the T3 thread whose agent asked. */
  links: Schema.Record(Schema.String, Schema.String),
  /** Asks whose answer reached their thread (or whose thread is gone). */
  delivered: Schema.Array(Schema.String),
  /** Ask id → thread for every link made, kept after delivery and partial listings. */
  seen: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
type AskThreadStore = typeof AskThreadStore.Type;

export const askThreadStorePath = (home: string) =>
  NodePath.join(NodePath.resolve(home), "zm", "ask-threads.json");

export interface AskSession {
  readonly runtime_id?: string | undefined;
  readonly parent?: string | undefined;
}

/** What delivering an answer did: sent (or already sent), or the thread can no longer take it. */
export type AskDelivery = "sent" | "gone";

export interface AskThreadsOptions {
  readonly home: string;
  /** Every ask this machine may see, any status (`zm ask ls --json`). */
  readonly listAsks: Effect.Effect<ReadonlyArray<ZmAsk>, ZmError>;
  /**
   * A linked ask that list leaves out (only zm's newest asks, or a joined project's at its
   * authority), read where its thread works; undefined only when zm has no such ask or will not
   * show it.
   */
  readonly findAsk: (input: {
    readonly askId: string;
    readonly threadId: string;
  }) => Effect.Effect<ZmAsk | undefined, ZmError>;
  /** One zm session by address (`zm session show --json`); undefined when zm has none. */
  readonly session: (address: string) => Effect.Effect<AskSession | undefined, ZmError>;
  /** The T3 thread whose provider thread has this native session id. */
  readonly threadForNativeId: (nativeId: string) => Effect.Effect<string | undefined>;
  /**
   * Sends the answer into the thread. Must be idempotent per ask id (a stable command id), so a
   * crash between sending and recording the send never sends twice.
   */
  readonly deliver: (input: {
    readonly askId: string;
    readonly threadId: string;
    readonly text: string;
  }) => Effect.Effect<AskDelivery, ZmError>;
}

// zm files an agent's helper processes as child sessions carrying a shortened copy of the
// parent's id, so their asks belong to the parent's thread. A child with an id of its own is an
// agent of its own (a lane started with `zm run`): zm mails it the answer, never its launcher.
const MAX_PARENT_HOPS = 3;
const isHelperOf = (child: AskSession | undefined, parent: AskSession | undefined) =>
  child?.runtime_id === undefined || parent?.runtime_id?.startsWith(child.runtime_id) === true;

const HOLD = "hold any step that cannot be undone until";

/**
 * Who answered, against whom the card was for (zm-u86y), by zm's own verdict (`not_theirs`) only:
 * an approver's name is often a device's, and person ids from different namespaces never match.
 * With no verdict and no person for the answerer, the note says zm could not confirm; a card to
 * every owner says who answered first.
 */
export function answererNote(ask: ZmAsk): string | undefined {
  const decision = ask.decision;
  if (decision === undefined) return undefined;
  const who = decision.approver ?? "someone";
  const owner = ask.owner;
  if (owner === undefined) {
    return `This card went to every owner of the project, and ${who} answered first.`;
  }
  if (answeredByOther(ask)) {
    return `NOT THE PERSON IT WAS FOR: the card was for ${owner}, and ${who} answered it. Do what can be undone, but ${HOLD} ${owner} confirms.`;
  }
  // The card names its person but zm gave no verdict and no person for the answerer (an older
  // daemon, say): unknown is never read as theirs.
  if (ask.owner_person !== undefined && decision.approver_person === undefined) {
    return `zm could not confirm that ${who} is ${owner}, whom the card was for. If it is not, ${HOLD} ${owner} confirms.`;
  }
  return undefined;
}

/** The message an answered ask becomes in the asking agent's thread. */
export function answerMessage(ask: ZmAsk): string {
  const decision = ask.decision;
  const who = decision?.approver ?? "A person";
  if (isSentBack(ask)) {
    return [
      `SENT BACK, NOT DECIDED: ${who} sent your zm ask "${askHeadline(ask)}" (${ask.id}) back for more context. Their note: ${decision?.text ?? "(none)"}`,
      `Nothing was decided. Ask again with decision_ask: put what they asked for in the card and pass follows: "${ask.id}".`,
    ].join("\n");
  }
  const answer = decision?.answer || decision?.text || decision?.decision || "answered";
  const note = answererNote(ask);
  if (isClosingQuestionAsk(ask)) {
    return [
      `${who} answered the question you ended a turn with ("${ask.card?.question ?? askHeadline(ask)}"): ${answer}`,
      ...(note ? [note] : []),
    ].join("\n");
  }
  return [
    `${who} answered your zm ask "${askHeadline(ask)}" (${ask.id}): ${answer}`,
    ...(note ? [note] : []),
    "If this differs from the default you went with, change course; otherwise carry on.",
  ].join("\n");
}

const answeredSince = (ask: ZmAsk, since: string) =>
  ask.decision !== undefined && ask.decision.time >= since;

export const makeAskThreads = Effect.fn("zm.makeAskThreads")(function* (
  options: AskThreadsOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = askThreadStorePath(options.home);
  const pendingLinkPath = `${path}.pending-link`;
  const lock = yield* Semaphore.make(1);
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(AskThreadStore));
  const encode = Schema.encodeEffect(Schema.fromJsonString(AskThreadStore));
  const fileError = (cause: { readonly message: string }) =>
    new ZmError({ reason: "command_failed", message: `Mezze's ask link file: ${cause.message}` });
  // A missing projection can appear on a later poll.
  const retryAfter = new Map<string, number>();
  const threadBySession = new Map<string, string>();
  let links: Readonly<Record<string, string>> = {};
  // Every link made, kept after its answer is sent (and across restarts, in the file): whether a
  // thread got a card asks it.
  let seen: Readonly<Record<string, string>> = {};

  const remember = (store: AskThreadStore) => {
    links = store.links;
    seen = store.seen ?? {};
  };

  const load = Effect.fn("zm.askThreads.load")(function* () {
    // A link snapshot is durable before it replaces the live store. Retry the rename on restart.
    if (yield* fs.exists(pendingLinkPath)) yield* fs.rename(pendingLinkPath, path);
    if (!(yield* fs.exists(path))) return undefined;
    const store = yield* decode(yield* fs.readFileString(path));
    remember(store);
    return store;
  }, Effect.mapError(fileError));

  const save = Effect.fn("zm.askThreads.save")(function* (
    store: AskThreadStore,
    filingLink = false,
  ) {
    const temp = `${path}.${process.pid}.tmp`;
    yield* fs.makeDirectory(NodePath.dirname(path), { recursive: true, mode: 0o700 });
    yield* fs.writeFileString(temp, `${yield* encode(store)}\n`, { mode: 0o600 });
    if (filingLink) yield* fs.rename(temp, pendingLinkPath);
    yield* fs.rename(filingLink ? pendingLinkPath : temp, path);
    remember(store);
  }, Effect.mapError(fileError));
  const withSeen = (store: AskThreadStore): AskThreadStore => ({
    ...store,
    seen: { ...store.seen, ...store.links },
  });

  const threadForSession = Effect.fn("zm.askThreads.threadForSession")(function* (address: string) {
    const known = threadBySession.get(address);
    if (known !== undefined) return known;
    const now = yield* Clock.currentTimeMillis;
    if ((retryAfter.get(address) ?? -Infinity) > now) return undefined;
    retryAfter.set(address, now + 30_000);
    const shown: AskSession | undefined = yield* options.session(address);
    let session = shown;
    let thread: string | undefined;
    for (let hop = 0; session !== undefined && hop <= MAX_PARENT_HOPS; hop++) {
      if (session.runtime_id) thread = yield* options.threadForNativeId(session.runtime_id);
      if (thread !== undefined || session.parent === undefined) break;
      const parent: AskSession | undefined = yield* options.session(session.parent);
      if (!isHelperOf(session, parent)) break;
      session = parent;
    }
    if (thread !== undefined) {
      threadBySession.set(address, thread);
      retryAfter.delete(address);
    }
    return thread;
  });

  /** One look: link new asks to their threads, then send each new answer to its thread once. */
  const tick = Effect.fn("zm.askThreads.tick")(function* () {
    // Z3 runs without zm; that is not a failure worth a log line on every look.
    const listedAsks = yield* options.listAsks.pipe(
      Effect.catchIf(
        (error) => error.reason === "not_installed",
        () => Effect.undefined,
      ),
    );
    if (listedAsks === undefined) return;
    let store: AskThreadStore = (yield* load()) ?? {
      v: 1,
      since: DateTime.formatIso(yield* DateTime.now),
      links: {},
      delivered: [],
    };
    // A linked ask zm cannot be asked about right now keeps its link for the next look.
    const onList = new Set(listedAsks.map((ask) => ask.id));
    const asks = [...listedAsks];
    const unreachable: Record<string, string> = {};
    const unlisted = Object.entries(store.links).filter(([askId]) => !onList.has(askId));
    const found = yield* Effect.forEach(
      unlisted,
      ([askId, threadId]) =>
        options.findAsk({ askId, threadId }).pipe(
          Effect.catchTags({
            ZmError: (error) =>
              Effect.logWarning("zm ask: could not read a linked ask", {
                askId,
                error: error.message,
              }).pipe(Effect.as(null)),
          }),
        ),
      { concurrency: 4 },
    );
    unlisted.forEach(([askId, threadId], index) => {
      const ask = found[index];
      if (ask === null) unreachable[askId] = threadId;
      else if (ask !== undefined) asks.push(ask);
    });
    const delivered = new Set(store.delivered);
    const pending = (ask: ZmAsk) =>
      ask.status === "open" ||
      (!delivered.has(ask.id) &&
        ask.decision !== undefined &&
        (store.links[ask.id] !== undefined || answeredSince(ask, store.since)));

    const nextLinks: Record<string, string> = { ...unreachable };
    const now = yield* Clock.currentTimeMillis;
    for (const [address, until] of retryAfter) {
      if (until <= now) retryAfter.delete(address);
    }
    for (const ask of asks) {
      if (!pending(ask)) continue;
      const linked = store.links[ask.id] ?? store.seen?.[ask.id];
      if (linked !== undefined) {
        nextLinks[ask.id] = linked;
        continue;
      }
      if (!ask.asked_by) continue;
      // One unreachable session must not hold up the others' answers.
      const thread = yield* threadForSession(ask.asked_by).pipe(
        Effect.catchTags({
          ZmError: (error) =>
            Effect.logWarning("zm ask: could not resolve the asking session", {
              askId: ask.id,
              error: error.message,
            }).pipe(Effect.as(undefined)),
        }),
      );
      if (thread !== undefined) nextLinks[ask.id] = thread;
    }
    store = withSeen({ ...withSeen(store), links: nextLinks });
    yield* save(store);

    for (const ask of asks) {
      const threadId = store.links[ask.id];
      if (threadId === undefined || ask.status === "open" || !pending(ask)) continue;
      const outcome = yield* options
        .deliver({ askId: ask.id, threadId, text: answerMessage(ask) })
        .pipe(
          Effect.catchTags({
            // Not recorded: the next look tries again, and the stable command id keeps it single.
            ZmError: (error) =>
              Effect.logWarning("zm ask: sending the answer to its thread failed", {
                askId: ask.id,
                threadId,
                error: error.message,
              }).pipe(Effect.as(undefined)),
          }),
        );
      if (outcome === undefined) continue;
      delivered.add(ask.id);
      const { [ask.id]: _sent, ...rest } = store.links;
      store = { ...store, links: rest, delivered: [...store.delivered, ask.id] };
      yield* save(store);
    }
  });

  /** Links an ask Z3 raised for a thread itself, whose `asked_by` is not that thread's agent. */
  const link = Effect.fn("zm.askThreads.link")(function* (askId: string, threadId: string) {
    const store = (yield* load()) ?? {
      v: 1 as const,
      since: DateTime.formatIso(yield* DateTime.now),
      links: {},
      delivered: [],
    };
    const previous = store.links[askId] ?? store.seen?.[askId];
    if (previous !== undefined && previous !== threadId) {
      return yield* new ZmError({
        reason: "command_failed",
        message: `Ask ${askId} already has a different return thread.`,
      });
    }
    if (store.delivered.includes(askId) && previous === undefined) {
      return yield* new ZmError({
        reason: "command_failed",
        message: `Ask ${askId} was already delivered to an unknown thread.`,
      });
    }
    if (store.links[askId] === threadId || store.delivered.includes(askId)) return;
    yield* save(withSeen({ ...store, links: { ...store.links, [askId]: threadId } }), true);
  });

  // A restart reads back what earlier looks saw.
  yield* load().pipe(Effect.ignore({ log: true }));

  return {
    tick: () => lock.withPermits(1)(tick()),
    link: (askId: string, threadId: string) => lock.withPermits(1)(link(askId, threadId)),
    /** The thread an open ask's agent runs in, as of the last look. */
    threadOf: (askId: string): string | undefined => links[askId],
    /** The thread a zm session's agent runs in here, ended or not; undefined when none is. */
    threadOfSession: (address: string): Effect.Effect<string | undefined> =>
      threadForSession(address).pipe(Effect.orElseSucceed(() => undefined)),
    /**
     * The thread of any ask, open or not: its link, else its asking session's thread. Undefined
     * when neither names one, or zm cannot show the session.
     */
    threadOfAsk: (ask: ZmAsk): Effect.Effect<string | undefined> => {
      const known = links[ask.id] ?? seen[ask.id];
      if (known !== undefined || !ask.asked_by) return Effect.succeed(known);
      return threadForSession(ask.asked_by).pipe(Effect.orElseSucceed(() => undefined));
    },
  };
});

export type AskThreads = Effect.Success<ReturnType<typeof makeAskThreads>>;

// The server builds one per Z3 home at boot; the RPC handlers, built per connection, read it.
const askThreadsByHome = new Map<string, Pick<AskThreads, "tick" | "threadOf" | "link">>();

export const registerAskThreads = (
  home: string,
  askThreads: Pick<AskThreads, "tick" | "threadOf" | "link">,
) => {
  askThreadsByHome.set(NodePath.resolve(home), askThreads);
};

export const askThreadsFor = (
  home: string,
): Pick<AskThreads, "tick" | "threadOf" | "link"> | undefined =>
  askThreadsByHome.get(NodePath.resolve(home));
