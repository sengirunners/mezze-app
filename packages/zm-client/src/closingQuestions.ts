// oxlint-disable effecttsgo/node-builtin-import -- joins the store path as askThreads.ts does.
/**
 * A run ending on a question or a promised wait must not settle out of sight. A question gets a
 * drafted card once the delay passes with no card on the thread, whatever the session does
 * meanwhile; a wait holds the thread until a new run. See docs/zm/questions.md.
 */
import * as NodePath from "node:path";

import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  CHOICE_KEYS,
  CLOSING_TOPIC_PREFIX,
  type ClosingDraft,
  type ClosingDraftInput,
  closingDraftAsk,
  closingTopic,
} from "./closingDraft.ts";
import {
  type ClosingOwnerInput,
  type ClosingOwnerVerdict,
  closingOwnerRoute,
  type SimilarAsk,
} from "./closingOwner.ts";
import { cardLine, type QuestionAsk } from "./providerQuestions.ts";
import { CLOSING_RUBRIC } from "./rubrics/closing.ts";
import { ZmError, type ZmAsk } from "./schema.ts";

export { CLOSING_TOPIC_PREFIX };
// The server reads the drafter through this entry point.
export { CLOSING_DRAFT_JSON_SCHEMA, ClosingDraft, closingDraftPrompt } from "./closingDraft.ts";
export {
  CLOSING_OWNER_JSON_SCHEMA,
  ClosingOwnerVerdict,
  closingOwnerPrompt,
  type SimilarAsk,
} from "./closingOwner.ts";
export const isClosingQuestionAsk = (ask: ZmAsk | undefined) =>
  ask?.topic?.startsWith(CLOSING_TOPIC_PREFIX) === true;

const BEAD_REF = /\bbd:([a-z][a-z0-9]*-[a-z0-9]+(?:\.[0-9]+)*)/gi;

/** The one bead a thread's brief names as `bd:<id>`, as a zm work id; undefined for none or several. */
export const namedBead = (text: string) => {
  const ids = new Set(Array.from(text.matchAll(BEAD_REF), (match) => match[1]!.toLowerCase()));
  return ids.size === 1 ? `bd:${[...ids][0]}` : undefined;
};

/** What the model reads: the thread's title and the run's last two messages, trimmed. */
export interface ClosingInput {
  readonly title: string;
  readonly userText: string;
  readonly agentText: string;
  /** When the run began (RFC 3339): a card on the thread since then counts as the question's. */
  readonly startedAt?: string | undefined;
  /** A scheduled task started the run and no person wrote in it: its next run, not this thread, picks a wait up. */
  readonly scheduled?: boolean | undefined;
  /** The question of the thread's newest card Z3 drafted for an earlier run, open or answered. */
  readonly earlierCard?: string | undefined;
}

export const ClosingVerdict = Schema.Struct({
  asksOwner: Schema.Boolean,
  question: Schema.String,
  choices: Schema.Array(Schema.String),
  /** What the agent said it is still waiting on; empty or absent when nothing. */
  waitsOn: Schema.optionalKey(Schema.String),
  /** The message still waits on what the thread's earlier card asked, so it needs no new card. */
  sameNeed: Schema.optionalKey(Schema.Boolean),
});
export type ClosingVerdict = typeof ClosingVerdict.Type;

export const CLOSING_VERDICT_JSON_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    asksOwner: { type: "boolean" },
    question: { type: "string" },
    choices: { type: "array", items: { type: "string" }, maxItems: 4 },
    waitsOn: { type: "string" },
    sameNeed: { type: "boolean" },
  },
  required: ["asksOwner", "question", "choices", "waitsOn", "sameNeed"],
  additionalProperties: false,
});

const USER_CHARS = 1500;
const AGENT_CHARS = 4000;

export const closingPrompt = (input: ClosingInput) =>
  [
    CLOSING_RUBRIC,
    "",
    `Thread title: ${input.title}`,
    "",
    "The owner's last message (trimmed):",
    input.userText.slice(-USER_CHARS).trim() || "(none)",
    "",
    "The agent's last message (trimmed to its end):",
    input.agentText.slice(-AGENT_CHARS).trim(),
    "",
    "The question on the Decision card this thread got after an earlier turn:",
    input.earlierCard?.trim() || "(none)",
  ].join("\n");

const line = (text: string) => cardLine(text);

const Check = Schema.Struct({
  /** The run this entry is about; a newer run makes it stale. */
  runId: Schema.String,
  /** What the run said it waits on; holds the thread until a new run. */
  waits: Schema.optionalKey(Schema.String),
  /** Checks that failed in a row; the thread holds until one succeeds. */
  failures: Schema.optionalKey(Schema.Number),
  /** The newest card Z3 drafted or followed for the thread, kept across runs once answered. */
  card: Schema.optionalKey(Schema.Struct({ id: Schema.String, question: Schema.String })),
});
type Check = typeof Check.Type;

/** What checking a run found; empty when the run asked nothing and waits on nothing. */
interface Checked {
  readonly waits?: string | undefined;
  readonly question?: string;
  readonly since?: string | undefined;
  readonly same?: NonNullable<Check["card"]> | undefined;
}

/** A question a run ended on, on its way to a drafted card. */
const Draft = Schema.Struct({
  threadId: Schema.String,
  runId: Schema.String,
  question: Schema.String,
  /** Cards on the thread made since then count as this question's. */
  since: Schema.String,
  /** When the drafted card is due unless the thread has a card by then. */
  due: Schema.String,
  /** The work item Z3 filed for the question when the thread held none; reused on a retry. */
  work: Schema.optionalKey(Schema.String),
  /** The zm project `work` is in, passed to zm so the thread's folder need not name one. */
  workProject: Schema.optionalKey(Schema.String),
  /** The drafted card, once zm took it; the draft ends when it is no longer open. */
  ask: Schema.optionalKey(
    Schema.Struct({ id: Schema.String, project: Schema.optionalKey(Schema.String) }),
  ),
  /** Failed tries to draft or file it, the last failure's words, and when to try again. */
  attempts: Schema.optionalKey(Schema.Number),
  refusal: Schema.optionalKey(Schema.String),
  nextTry: Schema.optionalKey(Schema.String),
  /** The later run that finished while the card was open; the next look asks if it answered it. */
  recheck: Schema.optionalKey(Schema.String),
  /** The thread answered it; the next look withdraws the card again if withdrawing failed. */
  settled: Schema.optionalKey(Schema.Boolean),
  /**
   * Why the owner judge last held it (`judge_failed` or `unclear`); a hold shows a line only when
   * this changes. Read as any string, so an older build's free text is only a reason that differs.
   */
  holdReason: Schema.optionalKey(Schema.String),
  /** Written only by a pre-release build that joined open asks; such a draft is dropped on load. */
  joinedTo: Schema.optionalKey(Schema.String),
});
type Draft = typeof Draft.Type;

const Store = Schema.Struct({
  v: Schema.Literal(2),
  /** Runs that completed before this were history when the store began; they never hold. */
  since: Schema.String,
  /** Thread id → its latest run's check. */
  threads: Schema.Record(Schema.String, Check),
  /** `<thread id> <run id>` → its question's draft. */
  drafts: Schema.Record(Schema.String, Draft),
});
type Store = typeof Store.Type;

/** The store before drafted cards: a closing question was an ask filed at the end of the turn. */
const StoreV1 = Schema.Struct({
  v: Schema.Literal(1),
  since: Schema.String,
  threads: Schema.Record(
    Schema.String,
    Schema.Struct({
      runId: Schema.String,
      ask: Schema.optionalKey(
        Schema.Struct({ id: Schema.String, project: Schema.optionalKey(Schema.String) }),
      ),
      waits: Schema.optionalKey(Schema.String),
      failures: Schema.optionalKey(Schema.Number),
    }),
  ),
});

/** An older store keeps its waits and failed checks; its open asks are followed as filed drafts. */
const fromV1 = (old: typeof StoreV1.Type): Store => {
  const threads: Record<string, Check> = {};
  const drafts: Record<string, Draft> = {};
  for (const [threadId, { ask, ...check }] of Object.entries(old.threads)) {
    threads[threadId] = check;
    if (ask) {
      drafts[`${threadId} ${check.runId}`] = {
        threadId,
        runId: check.runId,
        question: "",
        since: old.since,
        due: old.since,
        ask,
      };
    }
  }
  return { v: 2, since: old.since, threads, drafts };
};

export const closingQuestionStorePath = (home: string) =>
  NodePath.join(NodePath.resolve(home), "zm", "closing-questions.json");

const MAX_ATTEMPTS = 3;
/** Quick tries to draft and file one card (about an hour of backoff); then one every few hours. */
export const MAX_DRAFT_ATTEMPTS = 6;
const RETRY_BASE = Duration.minutes(1);
const RETRY_CAP = Duration.minutes(30);
const RETRY_SLOW = Duration.hours(6);
const retryAfter = (attempts: number) =>
  attempts >= MAX_DRAFT_ATTEMPTS
    ? RETRY_SLOW
    : Duration.min(Duration.times(RETRY_BASE, 2 ** Math.max(0, attempts - 1)), RETRY_CAP);

/** A work item and, when known, the zm project it is in. */
export interface WorkRef {
  readonly id: string;
  readonly project?: string | undefined;
}

/** The settlement fields a hold reads, as upstream's settlement candidate carries them. */
export interface ClosingThread {
  readonly id: string;
  readonly status: string;
  readonly latestRunId: string | null;
  readonly latestRunCompletedAt?: DateTime.Utc | null | undefined;
}

export interface ClosingQuestionsOptions {
  readonly home: string;
  /** How long the thread has to get a card of its own before Z3 files the drafted one. */
  readonly delay: Duration.Duration;
  /** Every ask this machine may see, any status (`zm ask ls --json`). */
  readonly listAsks: Effect.Effect<ReadonlyArray<ZmAsk>, ZmError>;
  /** The asks zm lists in the thread's project, which `listAsks` may leave out. */
  readonly threadAsks: (threadId: string) => Effect.Effect<ReadonlyArray<ZmAsk>, ZmError>;
  /** One ask by id, for a card that dropped off zm's list; undefined when zm cannot show it. */
  readonly showAsk: (input: {
    readonly threadId: string;
    readonly id: string;
  }) => Effect.Effect<ZmAsk | undefined>;
  /** The thread whose agent filed the ask, or that Z3 linked it to; undefined when none. */
  readonly threadOf: (ask: ZmAsk) => Effect.Effect<string | undefined>;
  /** What the model reads for this run, or undefined when there is nothing to check. */
  readonly closing: (input: {
    readonly threadId: string;
    readonly runId: string;
  }) => Effect.Effect<ClosingInput | undefined, ZmError>;
  readonly classify: (
    input: ClosingInput,
    threadId: string,
  ) => Effect.Effect<ClosingVerdict, ZmError>;
  /** What the drafting model reads, or undefined when the thread is gone. */
  readonly draftInput: (input: {
    readonly threadId: string;
    readonly runId: string;
    readonly question: string;
    readonly refusal?: string | undefined;
  }) => Effect.Effect<ClosingDraftInput | undefined, ZmError>;
  readonly draft: (
    input: ClosingDraftInput,
    threadId: string,
  ) => Effect.Effect<ClosingDraft, ZmError>;
  /**
   * The work item the thread's session holds, else one filed for the question in the thread's
   * project; undefined leaves newAsk to find one. Fails with `no_project` when no project takes it.
   */
  readonly ensureWork: (input: {
    readonly threadId: string;
    readonly ask: QuestionAsk;
  }) => Effect.Effect<WorkRef | undefined, ZmError>;
  /** zm's similar-ask search for the card's question, in the thread's project, open or answered. */
  readonly similarAsks: (input: {
    readonly threadId: string;
    readonly words: string;
  }) => Effect.Effect<ReadonlyArray<SimilarAsk>, ZmError>;
  /** The owner-worthiness judge (closingOwner.ts); a failure holds the question. */
  readonly judgeOwner: (
    input: ClosingOwnerInput,
    threadId: string,
  ) => Effect.Effect<ClosingOwnerVerdict, ZmError>;
  /**
   * Writes the agent's own decision on the work item the thread's session holds (never one filed
   * for it); false when it holds none.
   */
  readonly recordDecision: (input: {
    readonly threadId: string;
    readonly text: string;
  }) => Effect.Effect<boolean, ZmError>;
  /**
   * Files the card on `work`, else on the work item the thread's session holds: for the project's
   * owners, or only for the thread's person when the judge called it private to them.
   */
  readonly newAsk: (input: {
    readonly threadId: string;
    readonly ask: QuestionAsk;
    readonly work?: WorkRef | undefined;
    readonly private: boolean;
  }) => Effect.Effect<
    {
      readonly id: string;
      readonly project?: string | undefined;
      readonly note?: string | undefined;
    },
    ZmError
  >;
  /** Takes back a card Z3 filed, once the thread answered it. */
  readonly withdrawAsk: (input: {
    readonly threadId: string;
    readonly id: string;
    readonly project?: string | undefined;
  }) => Effect.Effect<void, ZmError>;
  /** Links the ask to the thread so its answer is sent there (askThreads.ts). */
  readonly link: (input: {
    readonly askId: string;
    readonly threadId: string;
  }) => Effect.Effect<void, ZmError>;
  /**
   * Shows a line in the run's transcript for the person, never sent to the agent. One line per
   * run: a later call replaces it.
   */
  readonly show: (input: {
    readonly threadId: string;
    readonly runId: string;
    readonly message: string;
  }) => Effect.Effect<void, ZmError>;
}

const draftKey = (threadId: string, runId: string) => `${threadId} ${runId}`;

const withWork = (draft: Draft, work: WorkRef): Draft => ({
  ...draft,
  work: work.id,
  ...(work.project ? { workProject: work.project } : {}),
});

export const makeClosingQuestions = Effect.fn("zm.makeClosingQuestions")(function* (
  options: ClosingQuestionsOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = closingQuestionStorePath(options.home);
  const lock = yield* Semaphore.make(1);
  // One look at a time: two looks would file one draft twice.
  const looking = yield* Semaphore.make(1);
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Store));
  const decodeV1 = Schema.decodeUnknownEffect(Schema.fromJsonString(StoreV1));
  const encode = Schema.encodeEffect(Schema.fromJsonString(Store));
  const fileError = (cause: { readonly message: string }) =>
    new ZmError({
      reason: "command_failed",
      message: `Mezze's closing question file: ${cause.message}`,
    });

  const fresh = (): Effect.Effect<Store> =>
    DateTime.now.pipe(
      Effect.map((now): Store => ({
        v: 2,
        since: DateTime.formatIso(now),
        threads: {},
        drafts: {},
      })),
    );
  // A file this version cannot read starts over from now rather than holding history.
  let store: Store = (yield* fs.exists(path).pipe(Effect.orElseSucceed(() => false)))
    ? yield* fs.readFileString(path).pipe(
        Effect.flatMap((text) =>
          decode(text).pipe(Effect.catch(() => decodeV1(text).pipe(Effect.map(fromV1)))),
        ),
        Effect.catchCause(() => fresh()),
      )
    : yield* fresh();
  // A joined draft's ask is shared with other askers: following it could withdraw theirs.
  if (Object.values(store.drafts).some((draft) => draft.joinedTo !== undefined)) {
    store = {
      ...store,
      drafts: Object.fromEntries(
        Object.entries(store.drafts).filter(([, draft]) => draft.joinedTo === undefined),
      ),
    };
  }
  const sinceMs = Date.parse(store.since);
  // Settling a scheduled run waits here for its check (settleRunThread.ts).
  const checked = new Map<string, Deferred.Deferred<void>>();
  // One info line per boot when the model's CLI is missing, not one per run.
  let toldMissing = false;

  const save = Effect.fn("zm.closingQuestions.save")(function* (next: Store) {
    const temp = `${path}.${process.pid}.tmp`;
    yield* fs.makeDirectory(NodePath.dirname(path), { recursive: true, mode: 0o700 });
    yield* fs.writeFileString(temp, `${yield* encode(next)}\n`, { mode: 0o600 });
    yield* fs.rename(temp, path);
    store = next;
  }, Effect.mapError(fileError));

  // Looks run outside the check's lock while models answer, so each write takes it.
  const setDraft = (key: string, draft: Draft | undefined) =>
    lock.withPermits(1)(
      Effect.suspend(() => {
        const { [key]: _old, ...rest } = store.drafts;
        return save({ ...store, drafts: draft ? { ...rest, [key]: draft } : rest });
      }),
    );

  /** Changes the draft as the store holds it now, which a check may have marked meanwhile. */
  const updateDraft = (key: string, change: (draft: Draft) => Draft) =>
    lock.withPermits(1)(
      Effect.suspend(() => {
        const current = store.drafts[key];
        return current === undefined
          ? Effect.void
          : save({ ...store, drafts: { ...store.drafts, [key]: change(current) } });
      }),
    );

  const show = (draft: Pick<Draft, "threadId" | "runId">, message: string) =>
    options.show({ threadId: draft.threadId, runId: draft.runId, message }).pipe(
      Effect.catchTags({
        ZmError: (error) =>
          Effect.logWarning("zm closing question: showing a line in the thread failed", {
            threadId: draft.threadId,
            error: error.message,
          }),
      }),
    );

  const markDone = (threadId: string, runId: string) =>
    Effect.suspend(() => {
      const key = draftKey(threadId, runId);
      const deferred = checked.get(key);
      checked.delete(key);
      return deferred ? Deferred.succeed(deferred, undefined) : Effect.void;
    });

  /**
   * Whether the thread must not auto-settle: its latest completed run is not checked yet, its
   * check failed, it ended promising a wait, or a question it ended on has no answered card yet.
   */
  const holds = (thread: ClosingThread): boolean => {
    if (thread.status !== "completed" || thread.latestRunId === null) return false;
    const completedAt = thread.latestRunCompletedAt;
    if (completedAt == null || DateTime.toEpochMillis(completedAt) < sinceMs) return false;
    if (Object.values(store.drafts).some((draft) => draft.threadId === thread.id)) return true;
    const check = store.threads[thread.id];
    if (check === undefined || check.runId !== thread.latestRunId) return true;
    return check.failures !== undefined || check.waits !== undefined;
  };

  /** An earlier run's card still followed, for a store written before threads kept their card. */
  const followedCard = (threadId: string, runId: string) =>
    Object.values(store.drafts)
      .filter((draft) => draft.threadId === threadId && draft.runId !== runId)
      .sort((left, right) => Date.parse(right.since) - Date.parse(left.since))
      .flatMap((draft) => (draft.ask ? [{ id: draft.ask.id, question: draft.question }] : []))[0];

  /** Remembers the card a thread's draft filed or followed, so later runs can join it. */
  const noteCard = (threadId: string, card: { readonly id: string; readonly question: string }) =>
    lock.withPermits(1)(
      Effect.suspend(() => {
        const entry = store.threads[threadId];
        return entry === undefined
          ? Effect.void
          : save({ ...store, threads: { ...store.threads, [threadId]: { ...entry, card } } });
      }),
    );

  /** A card that ended unanswered or was withdrawn is no card to join: a later run files anew. */
  const forgetCard = (threadId: string, askId: string) =>
    lock.withPermits(1)(
      Effect.suspend(() => {
        const entry = store.threads[threadId];
        if (entry?.card?.id !== askId) return Effect.void;
        const { card: _card, ...rest } = entry;
        return save({ ...store, threads: { ...store.threads, [threadId]: rest } });
      }),
    );

  const check = Effect.fn("zm.closingQuestions.check")(function* (threadId: string, runId: string) {
    const previous = store.threads[threadId];
    if (previous?.runId === runId && previous.failures === undefined) return;
    const earlier = previous?.card ?? followedCard(threadId, runId);
    const kept = earlier ? { card: earlier } : {};
    const outcome = yield* Effect.gen(function* (): Effect.fn.Return<Checked, ZmError> {
      const input = yield* options.closing({ threadId, runId });
      if (input === undefined || input.agentText.trim() === "") return {};
      const verdict = yield* options.classify(
        { ...input, earlierCard: earlier?.question },
        threadId,
      );
      const waits = input.scheduled ? undefined : verdict.waitsOn?.trim();
      const same = verdict.asksOwner && verdict.sameNeed === true ? earlier : undefined;
      return {
        waits: waits ? line(waits) : undefined,
        same,
        ...(verdict.asksOwner && same === undefined
          ? { question: line(verdict.question), since: input.startedAt }
          : {}),
      };
    }).pipe(Effect.result);
    // The person may have answered an earlier run's open card in this one.
    const rechecked = Object.fromEntries(
      Object.entries(store.drafts).map(([key, draft]) => [
        key,
        draft.threadId === threadId && draft.runId !== runId && draft.ask !== undefined
          ? { ...draft, recheck: runId }
          : draft,
      ]),
    );
    if (outcome._tag === "Failure" && outcome.failure.reason === "not_installed") {
      // Without the model's CLI no check can ever run; holding for one would never end.
      if (!toldMissing) {
        toldMissing = true;
        yield* Effect.logInfo(
          "zm closing question: finished runs settle unchecked, the model cannot run here",
          { error: outcome.failure.message },
        );
      }
      yield* save({
        ...store,
        threads: { ...store.threads, [threadId]: { runId, ...kept } },
        drafts: rechecked,
      });
    } else if (outcome._tag === "Failure") {
      const failures = previous?.runId === runId ? (previous.failures ?? 0) + 1 : 1;
      yield* Effect.logWarning("zm closing question: checking a finished run failed", {
        threadId,
        runId,
        failures,
        error: outcome.failure.message,
      });
      yield* save({
        ...store,
        threads: { ...store.threads, [threadId]: { runId, failures, ...kept } },
        drafts: rechecked,
      });
      yield* show(
        { threadId, runId },
        `Mezze could not check whether this turn ended on a question for you (${line(outcome.failure.message)}). The thread stays in your list until it can.`,
      );
    } else {
      const { waits, question, since, same } = outcome.success;
      const now = yield* DateTime.now;
      const drafts = { ...rechecked };
      if (question) {
        drafts[draftKey(threadId, runId)] = {
          threadId,
          runId,
          question,
          since: since ?? DateTime.formatIso(now),
          due: DateTime.formatIso(DateTime.addDuration(now, options.delay)),
        };
      }
      yield* save({
        ...store,
        threads: { ...store.threads, [threadId]: { runId, ...(waits ? { waits } : {}), ...kept } },
        drafts,
      });
      if (same !== undefined) {
        yield* show(
          { threadId, runId },
          `This turn still waits on what this thread's Decision card asked, so Mezze filed no new card: "${same.question}".`,
        );
      }
    }
    yield* markDone(threadId, runId);
  });

  /** A run of the thread changed; only a completed one is checked. A new run files nothing early. */
  const runUpdated = (input: {
    readonly threadId: string;
    readonly runId: string;
    readonly completed: boolean;
  }) => (input.completed ? lock.withPermits(1)(check(input.threadId, input.runId)) : Effect.void);

  /** Checks the threads whose finished run was never checked (a restart mid-check) or failed. */
  const catchUp = (threads: ReadonlyArray<ClosingThread>) =>
    Effect.forEach(
      threads.filter((thread) => {
        if (!holds(thread)) return false;
        const entry = store.threads[thread.id];
        if (entry?.runId === thread.latestRunId && entry.failures === undefined) return false;
        return (entry?.failures ?? 0) < MAX_ATTEMPTS;
      }),
      (thread) =>
        runUpdated({ threadId: thread.id, runId: thread.latestRunId!, completed: true }).pipe(
          Effect.ignoreCause({ log: true }),
        ),
      { discard: true },
    );

  const cardText = (ask: QuestionAsk | undefined, question: string) =>
    ask
      ? `"${ask.question}" (choices: ${ask.choices.map((choice) => choice.split(" | ")[0]).join("; ")})`
      : `"${question}"`;

  /**
   * The card this draft must not file again: its own, which a try whose answer was lost (a
   * timeout) filed on whatever work item it had, open or already answered. An earlier run's card
   * on the same need is joined when the run is checked (`sameNeed`).
   */
  const heldCard = Effect.fn("zm.closingQuestions.heldCard")(function* (
    draft: Draft,
    asks: ReadonlyArray<ZmAsk>,
  ) {
    const closing = [...asks, ...(yield* options.threadAsks(draft.threadId))].filter(
      isClosingQuestionAsk,
    );
    const open = closing.filter((ask) => ask.status === "open");
    const topic = closingTopic(draft);
    const own =
      open.find((ask) => ask.topic === topic) ??
      closing.find((ask) => ask.topic === topic && ask.status !== "withdrawn");
    if (own === undefined) return undefined;
    return { id: own.id, question: own.card?.question, open: own.status === "open" };
  });

  /** Drafts the card and files it; what happened, for the draft's next state. */
  const file = Effect.fn("zm.closingQuestions.file")(function* (
    draft: Draft,
    asks: ReadonlyArray<ZmAsk>,
  ) {
    let card: QuestionAsk | undefined;
    let work: WorkRef | undefined = draft.work
      ? { id: draft.work, project: draft.workProject }
      : undefined;
    const outcome = yield* Effect.gen(function* () {
      const held = yield* heldCard(draft, asks);
      if (held !== undefined) {
        // Linked again: a card whose filing timed out was never linked, so its answer had no thread.
        yield* options.link({ askId: held.id, threadId: draft.threadId });
        return { kind: "held" as const, held };
      }
      const input = yield* options.draftInput({
        threadId: draft.threadId,
        runId: draft.runId,
        question: draft.question,
        refusal: draft.refusal,
      });
      if (input === undefined) return { kind: "gone" as const };
      const drafted = yield* options.draft(input, draft.threadId);
      if (drafted.answered) return { kind: "answered" as const };
      const cardDraft = closingDraftAsk(draft, drafted);
      card = cardDraft;
      if (cardDraft === undefined) {
        return yield* new ZmError({
          reason: "unexpected_output",
          message:
            "the drafted card had fewer than two choices, an empty field or a recommendation naming no choice",
        });
      }
      const similar = yield* options.similarAsks({
        threadId: draft.threadId,
        words: cardDraft.question,
      });
      const labels = cardDraft.choices.map((choice) => choice.split(" | ")[0]!);
      const leaned = labels[CHOICE_KEYS.indexOf(cardDraft.recommend)] ?? labels[0]!;
      const judged = yield* options
        .judgeOwner(
          {
            ...input,
            card: { question: cardDraft.question, choices: labels, recommend: leaned },
            similar,
          },
          draft.threadId,
        )
        .pipe(Effect.result);
      if (judged._tag === "Failure") {
        return {
          kind: "hold" as const,
          why: "judge_failed" as const,
          reason: line(judged.failure.message),
        };
      }
      const verdict = judged.success;
      const route = closingOwnerRoute(verdict, similar);
      const reason = line(verdict.reason);
      if (route.kind === "hold") return { kind: "hold" as const, why: "unclear" as const, reason };
      if (route.kind === "agent" || route.kind === "covered") {
        const text =
          route.kind === "covered"
            ? `AGENT DECISION: no owner card for "${cardDraft.question}": already asked as ${route.id}, not filed again.`
            : route.stale
              ? `AGENT DECISION: no owner card for "${cardDraft.question}": it is already settled. ${reason}`
              : `AGENT DECISION: ${leaned}. ${cardDraft.why} No owner card: ${reason}`;
        const recorded = yield* options.recordDecision({ threadId: draft.threadId, text }).pipe(
          Effect.map((wrote) => (wrote ? "written" : "no_item") as "written" | "no_item" | string),
          Effect.catchTags({
            ZmError: (error) =>
              Effect.logWarning("zm closing question: recording the agent's decision failed", {
                threadId: draft.threadId,
                error: error.message,
              }).pipe(Effect.as(line(error.message))),
          }),
        );
        return route.kind === "covered"
          ? { kind: "covered" as const, id: route.id, recorded }
          : { kind: "agent" as const, stale: route.stale, leaned, reason, recorded };
      }
      if (work === undefined) {
        work = yield* options.ensureWork({ threadId: draft.threadId, ask: cardDraft });
        // Saved before the card is filed, so a retry after a crash reuses the item.
        if (work !== undefined)
          yield* setDraft(draftKey(draft.threadId, draft.runId), withWork(draft, work));
      }
      // Saved once linked: a try cut off before this finds its ask again (zm refuses a repeat on the
      // item, and the retry follows the ask it already made), so it never asks twice.
      const keep = (made: { readonly id: string; readonly project?: string | undefined }) =>
        updateDraft(draftKey(draft.threadId, draft.runId), (current) => ({
          ...(work ? withWork(current, work) : current),
          ask: made.project ? { id: made.id, project: made.project } : { id: made.id },
        }));
      const made = yield* options.newAsk({
        threadId: draft.threadId,
        ask: cardDraft,
        work,
        private: route.private,
      });
      yield* options.link({ askId: made.id, threadId: draft.threadId });
      yield* keep(made);
      return { kind: "filed" as const, made };
    }).pipe(Effect.result);
    return { outcome, card, work };
  });

  /**
   * A later run finished while the card was open: when the drafter says the thread answered the
   * question, the card is withdrawn with every open copy of it, and the drafts following it end.
   */
  const answeredInThread = Effect.fn("zm.closingQuestions.answeredInThread")(function* (
    key: string,
    draft: Draft & { readonly ask: NonNullable<Draft["ask"]> },
    asks: ReadonlyArray<ZmAsk>,
  ) {
    if (!draft.settled) {
      const judged = yield* Effect.gen(function* () {
        const input = yield* options.draftInput({
          threadId: draft.threadId,
          runId: draft.runId,
          question: draft.question,
        });
        return input === undefined ? false : (yield* options.draft(input, draft.threadId)).answered;
      }).pipe(Effect.result);
      if (judged._tag === "Failure") {
        yield* Effect.logWarning(
          "zm closing question: checking for an answer in the thread failed",
          {
            threadId: draft.threadId,
            error: judged.failure.message,
          },
        );
      }
      if (judged._tag === "Failure" || !judged.success) {
        // A run that finished during the judgment marked it again; that mark stays for the next look.
        return yield* updateDraft(key, (fresh) => {
          if (fresh.recheck !== draft.recheck) return fresh;
          const { recheck: _recheck, ...rest } = fresh;
          return rest;
        });
      }
    }
    const topic = closingTopic(draft);
    const copies = [...asks, ...(yield* options.threadAsks(draft.threadId))].filter(
      (entry) => entry.status === "open" && entry.topic === topic && entry.id !== draft.ask.id,
    );
    const targets = new Map<string, string | undefined>([[draft.ask.id, draft.ask.project]]);
    for (const copy of copies) if (!targets.has(copy.id)) targets.set(copy.id, copy.project);
    const withdrawn = yield* Effect.forEach(targets, ([id, project]) =>
      options.withdrawAsk({ threadId: draft.threadId, id, project }).pipe(
        Effect.as(true),
        Effect.catchTags({
          ZmError: (error) =>
            Effect.logWarning("zm closing question: withdrawing an answered card failed", {
              askId: id,
              error: error.message,
            }).pipe(Effect.as(false)),
        }),
      ),
    );
    if (!withdrawn[0]) {
      return yield* updateDraft(key, ({ recheck: _recheck, ...rest }) => ({
        ...rest,
        settled: true,
      }));
    }
    yield* lock.withPermits(1)(
      Effect.suspend(() =>
        save({
          ...store,
          drafts: Object.fromEntries(
            Object.entries(store.drafts).filter(
              ([other, entry]) => other !== key && entry.ask?.id !== draft.ask.id,
            ),
          ),
        }),
      ),
    );
    yield* forgetCard(draft.threadId, draft.ask.id);
    const quoted = draft.question ? `: "${draft.question}"` : "";
    yield* show(
      draft,
      `You answered the question this turn ended on in the thread, so Mezze withdrew its Decision card${quoted}.`,
    );
  });

  const step = Effect.fn("zm.closingQuestions.step")(function* (
    key: string,
    asks: ReadonlyArray<ZmAsk>,
    now: DateTime.Utc,
  ) {
    const current = store.drafts[key];
    if (current === undefined) return;
    let draft = current;
    const nowMs = DateTime.toEpochMillis(now);
    if (draft.ask) {
      const id = draft.ask.id;
      // zm lists only its newest asks: one off the list is looked up, and holds if zm cannot say.
      const ask =
        asks.find((entry) => entry.id === id) ??
        (yield* options.showAsk({ threadId: draft.threadId, id }));
      if (ask?.status === "open" && (draft.recheck || draft.settled)) {
        return yield* answeredInThread(key, { ...draft, ask: draft.ask }, asks);
      }
      if (ask === undefined || ask.status === "open") return;
      if (ask.decision === undefined) {
        yield* forgetCard(draft.threadId, id);
        const quoted = draft.question ? `: "${draft.question}"` : "";
        yield* show(
          draft,
          `The Decision card for the question this turn ended on ended without an answer${quoted}. Answer it in the thread if it still matters.`,
        );
      }
      return yield* setDraft(key, undefined);
    }
    if (nowMs < Date.parse(draft.due)) return;
    if (draft.nextTry !== undefined && nowMs < Date.parse(draft.nextTry)) return;
    // A card made on the thread since the run began is this question's. Z3's own drafted cards
    // are other questions' (this one's own is found again by its topic when filed).
    const sinceMs = Date.parse(draft.since);
    const candidates = asks.filter(
      (ask) => !isClosingQuestionAsk(ask) && Date.parse(ask.created) >= sinceMs,
    );
    for (const ask of candidates) {
      if ((yield* options.threadOf(ask)) === draft.threadId) return yield* setDraft(key, undefined);
    }

    const filed = yield* file(draft, asks);
    const { outcome, card } = filed;
    if (filed.work !== undefined) draft = withWork(draft, filed.work);
    if (outcome._tag === "Success") {
      const result = outcome.success;
      if (result.kind === "held") {
        const { id, question, open } = result.held;
        // Followed like a filed card: an answered one closes this draft on the next look, and
        // its answer reaches the thread through the link.
        yield* setDraft(key, { ...draft, ask: { id } });
        yield* noteCard(draft.threadId, { id, question: question ?? draft.question });
        const text = cardText(undefined, question ?? draft.question);
        return yield* show(
          draft,
          open
            ? `Nobody filed the question this turn ended on, so Mezze drafted a Decision card for it: ${text}.`
            : `Mezze's Decision card for the question this turn ended on was filed after all and is already closed: ${text}.`,
        );
      }
      if (result.kind === "agent" || result.kind === "covered") {
        yield* setDraft(key, undefined);
        const where =
          result.recorded === "written"
            ? " It is written on the work item as an AGENT DECISION."
            : result.recorded === "no_item"
              ? ""
              : ` Mezze could not write it on the work item as an AGENT DECISION (${result.recorded}).`;
        if (result.kind === "covered") {
          return yield* show(
            draft,
            `Mezze filed no Decision card for the question this turn ended on: already asked as ${result.id}, not filed again.${where}`,
          );
        }
        return yield* show(
          draft,
          result.stale
            ? `Mezze filed no Decision card for the question this turn ended on, because it is already settled: ${result.reason}${where}`
            : `Mezze filed no Decision card: this is the agent's call, not an owner's (${result.reason}). Its own choice was "${result.leaned}".${where} The agent does not act on it by itself: tell it in the thread to go on, or to do otherwise.`,
        );
      }
      if (result.kind === "hold") {
        const attempts = (draft.attempts ?? 0) + 1;
        yield* setDraft(key, {
          ...draft,
          attempts,
          holdReason: result.why,
          nextTry: DateTime.formatIso(DateTime.addDuration(now, retryAfter(attempts))),
        });
        // Held again for the same reason: the line already in the thread says so.
        if (draft.holdReason === result.why) return;
        return yield* show(
          draft,
          `Mezze is holding the question this turn ended on, with no Decision card yet: it could not yet tell whether only an owner can answer it (${result.reason}). It looks again later; answer it in the thread if it matters: ${cardText(card, draft.question)}.`,
        );
      }
      if (result.kind !== "filed") return yield* setDraft(key, undefined);
      const { made } = result;
      yield* setDraft(key, {
        ...draft,
        ask: made.project ? { id: made.id, project: made.project } : { id: made.id },
      });
      yield* noteCard(draft.threadId, { id: made.id, question: card?.question ?? draft.question });
      return yield* show(
        draft,
        `Nobody filed the question this turn ended on, so Mezze drafted a Decision card for it: ${cardText(card, draft.question)}.${made.note ? ` zm: ${line(made.note)}` : ""}`,
      );
    }
    if (outcome.failure.reason === "no_project") {
      // Nothing Z3 can retry changes this; the person fixes the mapping or answers here.
      yield* setDraft(key, undefined);
      return yield* show(
        draft,
        `Mezze could not file a Decision card: ${line(outcome.failure.message)} Answer the question this turn ended on in the thread: ${cardText(card, draft.question)}.`,
      );
    }
    const attempts = (draft.attempts ?? 0) + 1;
    const refusal = line(outcome.failure.message);
    const slow = attempts >= MAX_DRAFT_ATTEMPTS;
    yield* Effect.logWarning("zm closing question: drafting or filing a card failed", {
      threadId: draft.threadId,
      attempts,
      error: refusal,
    });
    yield* setDraft(key, {
      ...draft,
      attempts,
      refusal,
      nextTry: DateTime.formatIso(DateTime.addDuration(now, retryAfter(attempts))),
    });
    // The row shows one line: the reason leads so it is not cut off.
    yield* show(
      draft,
      `Mezze could not file its Decision card (${refusal}). ${slow ? "Mezze tries again every few hours; answer it in the thread if it is urgent." : "Mezze tries again shortly."} Draft for the question this turn ended on: ${cardText(card, draft.question)}.`,
    );
  });

  /** Ends each due draft with a line in its thread, when the card would have been filed. */
  const withoutZm = (now: DateTime.Utc) =>
    Effect.forEach(
      Object.entries(store.drafts).filter(
        ([, draft]) => DateTime.toEpochMillis(now) >= Date.parse(draft.due),
      ),
      ([key, draft]) => {
        const quoted = draft.question ? `: "${draft.question}"` : "";
        const message = draft.ask
          ? `zm is not installed, so Mezze can no longer follow the Decision card for the question this turn ended on${quoted}.`
          : `zm is not installed, so Mezze could not file a Decision card for the question this turn ended on${quoted}. Answer it in the thread if it still matters.`;
        return setDraft(key, undefined).pipe(
          Effect.andThen(show(draft, message)),
          Effect.ignoreCause({ log: true }),
        );
      },
      { discard: true },
    );

  /** One look: end drafts whose card closed, and draft and file the ones that are due. */
  const tick = Effect.fn("zm.closingQuestions.tick")(function* () {
    if (Object.keys(store.drafts).length === 0) return;
    yield* looking.withPermits(1)(
      Effect.gen(function* () {
        const asks = yield* options.listAsks.pipe(
          Effect.catchIf(
            (error) => error.reason === "not_installed",
            () => Effect.undefined,
          ),
        );
        const now = yield* DateTime.now;
        // Without zm no card can ever be filed; holding the thread for one would never end.
        if (asks === undefined) return yield* withoutZm(now);
        yield* Effect.forEach(
          Object.keys(store.drafts),
          // One draft that cannot be saved must not hold up the others.
          (key) => step(key, asks, now).pipe(Effect.ignoreCause({ log: true })),
          { discard: true },
        );
      }),
    );
  });

  /** Waits until this run's check is recorded; returns at once when it already is. */
  const whenChecked = (threadId: string, runId: string) =>
    Effect.suspend(() => {
      if (store.threads[threadId]?.runId === runId) return Effect.void;
      const key = draftKey(threadId, runId);
      let deferred = checked.get(key);
      if (deferred === undefined) {
        deferred = Deferred.makeUnsafe<void>();
        checked.set(key, deferred);
      }
      return Deferred.await(deferred);
    });

  return { holds, runUpdated, catchUp, tick, whenChecked };
});

export type ClosingQuestions = Effect.Success<ReturnType<typeof makeClosingQuestions>>;
