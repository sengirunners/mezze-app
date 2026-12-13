// oxlint-disable effecttsgo/node-builtin-import -- joins the store path as askThreads.ts does, and hashes topics.
/**
 * Live lanes as zm asks (docs/zm/live-lanes.md): each suggestion becomes an ask linked to its
 * thread, and an ask answered Start, here or on the phone, is filed and dispatched once.
 */
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  LANE_START_CHOICE,
  LANE_TOPIC_PREFIX,
  type ZmLaneFiled,
  type ZmLaneStarted,
  type ZmLaneSuggestion,
  laneCard,
  laneIssueBody,
} from "./lanes.ts";
import type { QuestionAsk } from "./providerQuestions.ts";
import { type ZmAsk, type ZmChooseResult, ZmError } from "./schema.ts";

const Link = Schema.Struct({
  threadId: Schema.String,
  /** The thread's title when it was suggested, for the filed item's description. */
  topic: Schema.String,
  /** Where it is filed: the thread's worktree, else its project root. */
  cwd: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  said: Schema.String,
  /** Set while filing; one found at boot was cut off mid-file and is dropped, never filed twice. */
  filing: Schema.optionalKey(Schema.Boolean),
  /** Failed files so far; the look stops retrying after a few. */
  failures: Schema.optionalKey(Schema.Number),
});
type Link = typeof Link.Type;

const Store = Schema.Struct({
  v: Schema.Literal(1),
  /** Ask id → its suggestion. Removed once filed, declined or withdrawn. */
  asks: Schema.Record(Schema.String, Link),
});
type Store = typeof Store.Type;

export const laneAskStorePath = (home: string) =>
  NodePath.join(NodePath.resolve(home), "zm", "lane-asks.json");

const MAX_FAILURES = 3;

const titleKey = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** One topic per thread and title, so zm keeps a repeated suggestion to one open ask. */
export const laneTopic = (threadId: string, title: string) =>
  `${LANE_TOPIC_PREFIX}${NodeCrypto.createHash("sha256")
    .update(`${threadId}\0${titleKey(title)}`)
    .digest("hex")
    .slice(0, 32)}`;

/** The `zm ask new` card for a suggestion, in the shape provider questions use. */
export const laneQuestionAsk = (threadId: string, suggestion: ZmLaneSuggestion): QuestionAsk => ({
  topic: laneTopic(threadId, suggestion.title),
  ...laneCard(suggestion),
});

export interface LaneAsksOptions {
  readonly home: string;
  /** Every ask this machine may see, any status (`zm ask ls --json`). */
  readonly listAsks: Effect.Effect<ReadonlyArray<ZmAsk>, ZmError>;
  /** Asks for the thread; returns the ask (an open one with the same topic, when there is one). */
  readonly newAsk: (input: {
    readonly threadId: string;
    readonly ask: QuestionAsk;
  }) => Effect.Effect<{ readonly id: string }, ZmError>;
  /** Files the item where `cwd` resolves and hands it to the farm (`fileLane`). */
  readonly file: (input: {
    readonly title: string;
    readonly body: string;
    readonly cwd: string;
  }) => Effect.Effect<ZmLaneFiled, ZmError>;
}

export const makeLaneAsks = Effect.fn("zm.makeLaneAsks")(function* (options: LaneAsksOptions) {
  const fs = yield* FileSystem.FileSystem;
  const path = laneAskStorePath(options.home);
  const lock = yield* Semaphore.make(1);
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Store));
  const encode = Schema.encodeEffect(Schema.fromJsonString(Store));
  const fileError = (cause: { readonly message: string }) =>
    new ZmError({ reason: "command_failed", message: `Mezze's lane link file: ${cause.message}` });
  let links: Store["asks"] = {};

  const load = Effect.fn("zm.laneAsks.load")(function* () {
    if (!(yield* fs.exists(path))) return { v: 1, asks: {} } satisfies Store;
    return yield* decode(yield* fs.readFileString(path)).pipe(
      Effect.orElseSucceed((): Store => ({ v: 1, asks: {} })),
    );
  }, Effect.mapError(fileError));

  const save = Effect.fn("zm.laneAsks.save")(function* (store: Store) {
    const temp = `${path}.${process.pid}.tmp`;
    yield* fs.makeDirectory(NodePath.dirname(path), { recursive: true, mode: 0o700 });
    yield* fs.writeFileString(temp, `${yield* encode(store)}\n`, { mode: 0o600 });
    yield* fs.rename(temp, path);
    links = store.asks;
  }, Effect.mapError(fileError));

  const setLink = (store: Store, id: string, link: Link | undefined): Store => {
    const { [id]: _old, ...rest } = store.asks;
    return { ...store, asks: link === undefined ? rest : { ...rest, [id]: link } };
  };

  /** Files the suggestion once: marked first, so a crash mid-file never files it again. */
  const settle = Effect.fn("zm.laneAsks.settle")(function* (id: string, link: Link, note?: string) {
    yield* save(setLink(yield* load(), id, { ...link, filing: true }));
    const filed = yield* options
      .file({
        title: link.title,
        body: laneIssueBody(link, link.topic, note),
        cwd: link.cwd,
      })
      .pipe(Effect.result);
    const failures = (link.failures ?? 0) + 1;
    yield* save(
      setLink(
        yield* load(),
        id,
        filed._tag === "Success" || failures >= MAX_FAILURES ? undefined : { ...link, failures },
      ),
    );
    if (filed._tag === "Failure") return yield* filed.failure;
    return filed.success;
  });

  /** Makes an ask per new suggestion; a suggestion whose topic already has an open ask is skipped. */
  const ask = Effect.fn("zm.laneAsks.ask")(function* (input: {
    readonly threadId: string;
    readonly topic: string;
    readonly cwd: string;
    readonly said: string;
    readonly suggestions: ReadonlyArray<ZmLaneSuggestion>;
  }) {
    const asked: Array<{ readonly id: string; readonly title: string }> = [];
    for (const suggestion of input.suggestions) {
      const made = yield* options
        .newAsk({ threadId: input.threadId, ask: laneQuestionAsk(input.threadId, suggestion) })
        .pipe(
          Effect.catchTags({
            // One card zm refuses must not lose the others.
            ZmError: (error) =>
              Effect.logWarning("zm lane: asking a suggestion failed", {
                error: error.message,
              }).pipe(Effect.as(undefined)),
          }),
        );
      if (made === undefined) continue;
      const store = yield* load();
      if (store.asks[made.id] !== undefined) continue;
      yield* save(
        setLink(store, made.id, {
          threadId: input.threadId,
          topic: input.topic,
          cwd: input.cwd,
          title: suggestion.title,
          detail: suggestion.detail,
          said: input.said,
        }),
      );
      asked.push({ id: made.id, title: suggestion.title });
    }
    return { asked };
  });

  /**
   * Start from the composer: steer the suggestion, answer its ask Start as the person, then file
   * it now so the composer can say where it went.
   */
  const start = Effect.fn("zm.laneAsks.start")(function* (
    input: { readonly id: string; readonly title?: string; readonly detail?: string },
    choose: (text: string | undefined) => Effect.Effect<ZmChooseResult, ZmError>,
  ) {
    const link = (yield* load()).asks[input.id];
    if (link === undefined || link.filing) {
      return yield* new ZmError({
        reason: "command_failed",
        message: "This suggestion was already decided.",
      });
    }
    const title = input.title?.trim() || link.title;
    const detail = input.detail?.trim() || link.detail;
    const steered = title !== link.title || detail !== link.detail;
    const next = steered ? { ...link, title, detail } : link;
    if (steered) yield* save(setLink(yield* load(), input.id, next));
    const answer = yield* choose(
      steered ? `Started as: ${title}. ${detail}`.slice(0, 2_000) : undefined,
    );
    if (answer._tag === "refused") return answer satisfies ZmLaneStarted;
    const filed = yield* settle(input.id, next);
    return { _tag: "started", ...filed } satisfies ZmLaneStarted;
  });

  /** One look: file each ask answered Start (on the phone, in Decisions); drop the rest once closed. */
  const tick = Effect.fn("zm.laneAsks.tick")(function* () {
    const store = yield* load();
    if (Object.keys(store.asks).length === 0) return;
    const byId = new Map((yield* options.listAsks).map((entry) => [entry.id, entry]));
    for (const [id, link] of Object.entries(store.asks)) {
      const entry = byId.get(id);
      if (link.filing) {
        yield* Effect.logWarning("zm lane: filing was cut off; not filing it again", {
          askId: id,
          title: link.title,
        });
        yield* save(setLink(yield* load(), id, undefined));
        continue;
      }
      if (entry?.status === "open") continue;
      if (entry?.decision?.decision === LANE_START_CHOICE) {
        yield* settle(id, link, entry.decision.text).pipe(
          Effect.catchTags({
            ZmError: (error) =>
              Effect.logWarning("zm lane: filing an answered suggestion failed", {
                askId: id,
                error: error.message,
              }),
          }),
        );
        continue;
      }
      // Declined, withdrawn, or gone from zm.
      yield* save(setLink(yield* load(), id, undefined));
    }
  });

  return {
    ask: (input: Parameters<typeof ask>[0]) => lock.withPermits(1)(ask(input)),
    start: (input: Parameters<typeof start>[0], choose: Parameters<typeof start>[1]) =>
      lock.withPermits(1)(start(input, choose)),
    tick: () => lock.withPermits(1)(tick()),
    /** The thread a suggestion's ask came from. */
    threadOf: (askId: string): string | undefined => links[askId]?.threadId,
    /** Titles of this thread's undecided suggestions, never suggested again. */
    openTitles: (threadId: string): ReadonlyArray<string> =>
      Object.values(links)
        .filter((link) => link.threadId === threadId)
        .map((link) => link.title),
    /** Reads the link file once at boot so `threadOf` answers before the first look. */
    restore: () => lock.withPermits(1)(load().pipe(Effect.flatMap(save))),
  };
});

export type LaneAsks = Effect.Success<ReturnType<typeof makeLaneAsks>>;

// The server builds one per Z3 home at boot; the RPC handlers, built per connection, read it.
const laneAsksByHome = new Map<string, LaneAsks>();

export const registerLaneAsks = (home: string, laneAsks: LaneAsks) => {
  laneAsksByHome.set(NodePath.resolve(home), laneAsks);
};

export const laneAsksFor = (home: string): LaneAsks | undefined =>
  laneAsksByHome.get(NodePath.resolve(home));
