// oxlint-disable effecttsgo/node-builtin-import -- joins the store path as askThreads.ts does, and hashes topics.
/**
 * Mirrors a provider's blocking question as zm asks, one per question, and sends their answers
 * back once. A recommendation two reviewers both agree with answers it without an ask.
 * See docs/zm/questions.md.
 */
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { PROVIDER_QUESTION_TOPIC_PREFIX, isSentBack } from "./decisions.ts";
import { ZmError, type ZmAsk } from "./schema.ts";

export interface ProviderQuestion {
  readonly id: string;
  readonly header: string;
  readonly question: string;
  readonly options: ReadonlyArray<{
    readonly label: string;
    readonly description?: string | undefined;
  }>;
  readonly multiSelect?: boolean | undefined;
}

export interface PendingQuestions {
  readonly threadId: string;
  readonly requestId: string;
  readonly questions: ReadonlyArray<ProviderQuestion>;
  /** A few lines of the thread, for reviewers. */
  readonly context?: string | undefined;
}

export interface QuestionReviewInput {
  readonly question: ProviderQuestion;
  /** The option label the agent marked as its recommendation. */
  readonly recommended: string;
  readonly context: string;
}

export interface QuestionReviewer {
  /** Shown beside its reason ("Haiku"). */
  readonly name: string;
  readonly review: (
    input: QuestionReviewInput,
  ) => Effect.Effect<{ readonly agree: boolean; readonly reason: string }, ZmError>;
}

/** `zm ask new` arguments for one question, before the subject and project are added. */
export interface QuestionAsk {
  readonly topic: string;
  readonly question: string;
  readonly title: string;
  readonly context: string;
  readonly choices: ReadonlyArray<string>;
  readonly recommend: string;
  readonly why: string;
  readonly searched: string;
  /** Why a person decides after all (the reviewers' reasons). */
  readonly background?: string | undefined;
}

export type RespondOutcome = "sent" | "gone";

export interface ProviderQuestionsOptions {
  readonly home: string;
  readonly listAsks: Effect.Effect<ReadonlyArray<ZmAsk>, ZmError>;
  /** Asks one question for the thread; returns the ask (an existing one with the same topic). */
  readonly newAsk: (input: {
    readonly threadId: string;
    readonly ask: QuestionAsk;
  }) => Effect.Effect<{ readonly id: string; readonly project?: string | undefined }, ZmError>;
  readonly withdrawAsk: (input: {
    readonly id: string;
    readonly project?: string | undefined;
  }) => Effect.Effect<void, ZmError>;
  /** Answers the pending request. Must be idempotent per request (a stable command id). */
  readonly respond: (input: {
    readonly threadId: string;
    readonly requestId: string;
    readonly answers: Readonly<Record<string, string>>;
  }) => Effect.Effect<RespondOutcome, ZmError>;
  /** Argue against the agent's recommendation; fewer than two turns reviewing off. */
  readonly reviewers?: ReadonlyArray<QuestionReviewer> | undefined;
  /** A reviewer slower than this counts as failed. */
  readonly reviewTimeout?: Duration.Input | undefined;
  /** Records a reviewed answer where people read decisions (the thread's work item). */
  readonly recordDecision?:
    | ((input: {
        readonly threadId: string;
        readonly text: string;
      }) => Effect.Effect<void, ZmError>)
    | undefined;
}

const LinkedAsk = Schema.Struct({ id: Schema.String, project: Schema.optionalKey(Schema.String) });
const StoredQuestion = Schema.Struct({
  id: Schema.String,
  header: Schema.String,
  question: Schema.String,
  options: Schema.Array(
    Schema.Struct({ label: Schema.String, description: Schema.optional(Schema.String) }),
  ),
  multiSelect: Schema.optional(Schema.Boolean),
});
const Link = Schema.Struct({
  threadId: Schema.String,
  requestId: Schema.String,
  /** In the request's order; an answer needs each one decided. */
  questions: Schema.Array(
    Schema.Struct({ id: Schema.String, labels: Schema.Array(Schema.String), ask: LinkedAsk }),
  ),
  /** Set while reviewers decide; no asks yet. A boot that finds it asks these at once. */
  reviewing: Schema.optionalKey(Schema.Array(StoredQuestion)),
});
type Link = typeof Link.Type;

const Store = Schema.Struct({
  v: Schema.Literal(1),
  /** `<thread id> <request id>` → its asks. Removed once answered either way. */
  requests: Schema.Record(Schema.String, Link),
});
type Store = typeof Store.Type;

export const providerQuestionStorePath = (home: string) =>
  NodePath.join(NodePath.resolve(home), "zm", "provider-questions.json");

const KEYS = ["a", "b", "c", "d"];
const MAX_FIELD = 1900;
// zm cards take bounded single lines without its own markers; `zm ask new --choice` splits on "|".
const RESERVED = /\(recommended\)|recommended:|owner decision|program decision/gi;
/** One line of card text as zm takes it: no zm markers, one line, bounded. */
export const cardLine = (text: string, max = MAX_FIELD) =>
  text.replace(RESERVED, "").replace(/\s+/g, " ").trim().slice(0, max).trim();
/** A part of a `--choice` argument, which zm splits on "|". */
export const cardCell = (text: string) => cardLine(text).replaceAll("|", "/");
const line = (text: string) => cardLine(text);
const choiceArg = (label: string, pros = "") => `${cardCell(label)} | ${cardCell(pros)}`;
const RECOMMENDED = /\(recommended\)/i;
const DEFAULT_REVIEW_TIMEOUT = Duration.minutes(2);
/** The option label the agent marked as its recommendation, if it marked exactly one. */
const recommendedOption = (question: ProviderQuestion): string | undefined => {
  const marked = question.options.filter((option) => RECOMMENDED.test(option.label));
  return marked.length === 1 ? marked[0]!.label : undefined;
};
const OWN_WORDS = ["Your call: go with your best judgment", "I'll answer in my own words"];

const TOPIC_PREFIX = PROVIDER_QUESTION_TOPIC_PREFIX;
export const isProviderQuestionAsk = (ask: ZmAsk) => ask.topic?.startsWith(TOPIC_PREFIX) === true;

/** True when zm refused a card for its text (ids, paths, markers): ask the plain card instead. */
export const refusedCardText = (error: ZmError) =>
  /a person reads this card|single lines without reserved/.test(error.message);

/**
 * The zm card for one provider question. Free-text questions get two generic choices; a plain
 * card, for text zm will not show a person, sends them to the thread to read it.
 */
export function questionAsk(
  pending: PendingQuestions,
  question: ProviderQuestion,
  plain = false,
  background?: string,
): QuestionAsk {
  const options = plain ? [] : question.options.slice(0, KEYS.length);
  const choices =
    options.length >= 2
      ? options.map((option) => choiceArg(option.label, option.description))
      : OWN_WORDS.map((label) => choiceArg(label));
  const recommended = options.findIndex((option) => RECOMMENDED.test(option.label));
  const more = question.options.length - options.length;
  const notes = [
    "An agent in a Mezze thread stopped to ask this with its own question tool and waits for the answer. Answer here or in the thread.",
    ...(plain
      ? []
      : more > 0
        ? [`The thread shows ${more} more option${more === 1 ? "" : "s"}.`]
        : []),
    ...(question.multiSelect && !plain
      ? ["It takes several choices: name them in your own words."]
      : []),
  ];
  const hash = NodeCrypto.createHash("sha256")
    .update(`${pending.threadId}\0${pending.requestId}\0${question.id}`)
    .digest("hex");
  return {
    // Request ids run long; a hash keeps each question's topic distinct within zm's limit.
    topic: `${TOPIC_PREFIX}${hash.slice(0, 32)}`,
    question: plain
      ? "The agent's question names files or ids; open its thread to read it. What should it do?"
      : line(question.question),
    title: plain ? "An agent waits on a question" : line(question.header),
    context: line(notes.join(" ")),
    choices,
    // zm needs a default; with none marked it is the first choice.
    recommend: KEYS[Math.max(recommended, 0)]!,
    why:
      recommended >= 0
        ? "The agent marked this as its recommendation."
        : "The agent did not say which it prefers, so the first choice is the default.",
    searched: "Mezze copied the agent's question from its thread unchanged.",
    ...(background && !plain ? { background: line(background) } : {}),
  };
}

interface QuestionReview {
  readonly question: ProviderQuestion;
  readonly recommended: string;
  /** One per reviewer; `undefined` when it failed or timed out. */
  readonly verdicts: ReadonlyArray<{
    readonly name: string;
    readonly verdict: { readonly agree: boolean; readonly reason: string } | undefined;
  }>;
}

const reviewsAgree = (reviews: ReadonlyArray<QuestionReview>) =>
  reviews.length > 0 &&
  reviews.every(
    (review) =>
      review.verdicts.length >= 2 && review.verdicts.every((entry) => entry.verdict?.agree),
  );

const reasonsText = (review: QuestionReview) =>
  review.verdicts
    .map(({ name, verdict }) =>
      verdict === undefined
        ? `${name}'s review failed.`
        : `${name} ${verdict.agree ? "agreed" : "disagreed"}: ${verdict.reason.trim()}`,
    )
    .join(" ");

/** The card's background when reviewers did not all agree. */
const reviewBackground = (review: QuestionReview) =>
  `Two reviewers argued against the agent's pick, ${review.recommended.replace(RECOMMENDED, "").trim()}, and did not both agree, so a person decides. ${reasonsText(review)}`;

/** The thread's answer when every reviewer agreed: the recommendation, and why. */
const reviewedAnswer = (review: QuestionReview) =>
  `${review.recommended} (Mezze answered with the agent's recommendation after two adversarial reviews agreed. ${reasonsText(review)})`;

/** The answer a decided ask gives its question: the chosen option's label, and any note. */
export function questionAnswer(labels: ReadonlyArray<string>, ask: ZmAsk): string | undefined {
  const decision = ask.decision;
  if (decision === undefined) return undefined;
  const text = decision.text?.trim();
  if (isSentBack(ask))
    return `Not decided: an owner needs more context first: ${text || "(no note)"}`;
  const index = KEYS.indexOf(decision.decision.toLowerCase());
  const label = labels.length >= 2 ? labels[index] : index === 0 ? OWN_WORDS[0] : undefined;
  if (label !== undefined) return text ? `${label} (${text})` : label;
  return text || decision.answer || decision.decision;
}

/** The store with one request's link replaced, or removed when `link` is undefined. */
const setRequest = (store: Store, key: string, link: Link | undefined): Store => {
  const { [key]: _old, ...rest } = store.requests;
  return { ...store, requests: link === undefined ? rest : { ...rest, [key]: link } };
};

const keyOf = (threadId: string, requestId: string) => `${threadId} ${requestId}`;

export const makeProviderQuestions = Effect.fn("zm.makeProviderQuestions")(function* (
  options: ProviderQuestionsOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = providerQuestionStorePath(options.home);
  const lock = yield* Semaphore.make(1);
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Store));
  const encode = Schema.encodeEffect(Schema.fromJsonString(Store));
  const fileError = (cause: { readonly message: string }) =>
    new ZmError({
      reason: "command_failed",
      message: `Mezze's question link file: ${cause.message}`,
    });
  let threadByAsk = new Map<string, string>();

  const load = Effect.fn("zm.providerQuestions.load")(function* () {
    if (!(yield* fs.exists(path))) return { v: 1, requests: {} } satisfies Store;
    return yield* decode(yield* fs.readFileString(path)).pipe(
      Effect.orElseSucceed((): Store => ({ v: 1, requests: {} })),
    );
  }, Effect.mapError(fileError));

  const save = Effect.fn("zm.providerQuestions.save")(function* (store: Store) {
    const temp = `${path}.${process.pid}.tmp`;
    yield* fs.makeDirectory(NodePath.dirname(path), { recursive: true, mode: 0o700 });
    yield* fs.writeFileString(temp, `${yield* encode(store)}\n`, { mode: 0o600 });
    yield* fs.rename(temp, path);
    threadByAsk = new Map(
      Object.values(store.requests).flatMap((link) =>
        link.questions.map((question) => [question.ask.id, link.threadId] as const),
      ),
    );
  }, Effect.mapError(fileError));

  const withdrawAll = (link: Link, keep: ReadonlySet<string>) =>
    Effect.forEach(
      link.questions.map((question) => question.ask).filter((ask) => !keep.has(ask.id)),
      (ask) =>
        options.withdrawAsk(ask).pipe(
          Effect.catchTags({
            ZmError: (error) =>
              Effect.logWarning("zm question: withdrawing the ask failed", {
                askId: ask.id,
                error: error.message,
              }),
          }),
        ),
      { discard: true },
    );

  /** Ask each question of the request once; `notes` carries a card background per question id. */
  const askAll = Effect.fn("zm.providerQuestions.askAll")(function* (
    pending: PendingQuestions,
    notes?: ReadonlyMap<string, string>,
  ) {
    const key = keyOf(pending.threadId, pending.requestId);
    let store = yield* load();
    const linked = [...(store.requests[key]?.questions ?? [])];
    for (const question of pending.questions) {
      if (linked.some((entry) => entry.id === question.id)) continue;
      let plain = false;
      const made = yield* options
        .newAsk({
          threadId: pending.threadId,
          ask: questionAsk(pending, question, false, notes?.get(question.id)),
        })
        .pipe(
          Effect.catchTags({
            ZmError: (error) => {
              if (!refusedCardText(error)) return Effect.fail(error);
              plain = true;
              return options.newAsk({
                threadId: pending.threadId,
                ask: questionAsk(pending, question, true),
              });
            },
          }),
        );
      linked.push({
        id: question.id,
        labels: plain ? [] : question.options.slice(0, KEYS.length).map((option) => option.label),
        ask: made.project ? { id: made.id, project: made.project } : { id: made.id },
      });
      store = setRequest(store, key, {
        threadId: pending.threadId,
        requestId: pending.requestId,
        questions: [...linked],
      });
      yield* save(store);
    }
  });

  const reviewers = options.reviewers ?? [];
  const reviewTimeout = options.reviewTimeout ?? DEFAULT_REVIEW_TIMEOUT;

  const reviewQuestion = (question: ProviderQuestion, recommended: string, context: string) =>
    Effect.forEach(
      reviewers,
      (reviewer) =>
        reviewer.review({ question, recommended, context }).pipe(
          Effect.timeoutOption(reviewTimeout),
          Effect.map((verdict) => ({
            name: reviewer.name,
            verdict: Option.getOrUndefined(verdict),
          })),
          Effect.catchCause((cause) =>
            Effect.logWarning("zm question: a review failed", {
              reviewer: reviewer.name,
              cause,
            }).pipe(Effect.as({ name: reviewer.name, verdict: undefined })),
          ),
        ),
      { concurrency: "unbounded" },
    ).pipe(Effect.map((verdicts): QuestionReview => ({ question, recommended, verdicts })));

  /** Marks the request as under review; false when it is already linked (seen before). */
  const claimReview = Effect.fn("zm.providerQuestions.claimReview")(function* (
    pending: PendingQuestions,
  ) {
    const key = keyOf(pending.threadId, pending.requestId);
    const store = yield* load();
    if (store.requests[key] !== undefined) return false;
    yield* save(
      setRequest(store, key, {
        threadId: pending.threadId,
        requestId: pending.requestId,
        questions: [],
        reviewing: pending.questions,
      }),
    );
    return true;
  });

  /** Acts on the reviews, unless a person settled the request while they ran. */
  const settleReview = Effect.fn("zm.providerQuestions.settleReview")(function* (
    pending: PendingQuestions,
    reviews: ReadonlyArray<QuestionReview>,
  ) {
    const key = keyOf(pending.threadId, pending.requestId);
    const store = yield* load();
    if (store.requests[key]?.reviewing === undefined) return;
    if (reviewsAgree(reviews)) {
      const answers = Object.fromEntries(
        reviews.map((review) => [review.question.id, reviewedAnswer(review)]),
      );
      const outcome = yield* options
        .respond({ threadId: pending.threadId, requestId: pending.requestId, answers })
        .pipe(
          Effect.catchTags({
            ZmError: (error) =>
              Effect.logWarning("zm question: answering a reviewed request failed", {
                requestId: pending.requestId,
                error: error.message,
              }).pipe(Effect.as(undefined)),
          }),
        );
      if (outcome !== undefined) {
        yield* save(setRequest(store, key, undefined));
        if (outcome === "sent" && options.recordDecision) {
          const text = `AGENT DECISION: ${reviews
            .map(
              (review) =>
                `Mezze answered the agent's question "${line(review.question.question)}" with its recommendation, ${review.recommended}, after two adversarial reviews agreed. ${reasonsText(review)}`,
            )
            .join(" ")}`;
          yield* options.recordDecision({ threadId: pending.threadId, text }).pipe(
            Effect.catchTags({
              ZmError: (error) =>
                Effect.logWarning("zm question: recording the reviewed answer failed", {
                  error: error.message,
                }),
            }),
          );
        }
        return;
      }
    }
    yield* askAll(
      pending,
      new Map(reviews.map((review) => [review.question.id, reviewBackground(review)])),
    );
  });

  /**
   * A pending request arrived: ask it, or, with two reviewers and a recommendation on every
   * question, mark it for `review`. True when the caller should run `review` next.
   */
  const opened = Effect.fn("zm.providerQuestions.opened")(function* (pending: PendingQuestions) {
    if (
      reviewers.length < 2 ||
      pending.questions.length === 0 ||
      pending.questions.some((question) => recommendedOption(question) === undefined)
    ) {
      yield* askAll(pending);
      return false;
    }
    return yield* claimReview(pending);
  });

  /** Runs outside the lock, so a person's answer in T3 (`closed`) is never held up by it. */
  const review = Effect.fn("zm.providerQuestions.review")(function* (pending: PendingQuestions) {
    const reviews = yield* Effect.forEach(
      pending.questions,
      (question) =>
        reviewQuestion(question, recommendedOption(question) ?? "", pending.context ?? ""),
      { concurrency: "unbounded" },
    );
    yield* lock.withPermits(1)(settleReview(pending, reviews));
  });

  /** The server stopped while reviewers decided: ask those questions now. */
  const askUnreviewed = Effect.fn("zm.providerQuestions.askUnreviewed")(function* () {
    const store = yield* load();
    for (const link of Object.values(store.requests)) {
      if (link.reviewing === undefined) continue;
      // askAll replaces the link; one that fails before its first ask is retried next boot.
      yield* askAll({
        threadId: link.threadId,
        requestId: link.requestId,
        questions: link.reviewing,
      }).pipe(
        Effect.catchTags({
          ZmError: (error) =>
            Effect.logWarning("zm question: asking an unreviewed question failed", {
              requestId: link.requestId,
              error: error.message,
            }),
        }),
      );
    }
  });

  /** The request stopped pending in T3 (answered, dismissed, expired): withdraw its open asks. */
  const closed = Effect.fn("zm.providerQuestions.closed")(function* (
    threadId: string,
    requestId: string,
  ) {
    const key = keyOf(threadId, requestId);
    const store = yield* load();
    const link = store.requests[key];
    if (link === undefined) return;
    yield* save(setRequest(store, key, undefined));
    const asks = yield* options.listAsks;
    const done = new Set(asks.filter((ask) => ask.status !== "open").map((ask) => ask.id));
    yield* withdrawAll(link, done);
  });

  /** One look: answer each request whose asks are all decided. */
  const tick = Effect.fn("zm.providerQuestions.tick")(function* () {
    let store = yield* load();
    if (Object.keys(store.requests).length === 0) return;
    const byId = new Map((yield* options.listAsks).map((ask) => [ask.id, ask]));
    for (const [key, link] of Object.entries(store.requests)) {
      // A person withdrew one in zm: the request stays for the thread to answer.
      if (
        link.questions.some((question) => {
          const ask = byId.get(question.ask.id);
          return ask !== undefined && ask.status !== "open" && ask.decision === undefined;
        })
      ) {
        store = setRequest(store, key, undefined);
        yield* save(store);
        yield* withdrawAll(
          link,
          new Set([...byId.values()].filter((ask) => ask.status !== "open").map((ask) => ask.id)),
        );
        continue;
      }
      const answers: Record<string, string> = {};
      for (const question of link.questions) {
        const ask = byId.get(question.ask.id);
        const answer = ask && questionAnswer(question.labels, ask);
        if (answer === undefined) break;
        answers[question.id] = answer;
      }
      if (link.questions.length === 0 || Object.keys(answers).length !== link.questions.length) {
        continue;
      }
      const outcome = yield* options
        .respond({ threadId: link.threadId, requestId: link.requestId, answers })
        .pipe(
          Effect.catchTags({
            // Not recorded: the next look tries again, and the stable command id keeps it single.
            ZmError: (error) =>
              Effect.logWarning("zm question: answering the request failed", {
                requestId: link.requestId,
                error: error.message,
              }).pipe(Effect.as(undefined)),
          }),
        );
      if (outcome === undefined) continue;
      store = setRequest(store, key, undefined);
      yield* save(store);
    }
  });

  return {
    opened: (pending: PendingQuestions) => lock.withPermits(1)(opened(pending)),
    review,
    closed: (threadId: string, requestId: string) =>
      lock.withPermits(1)(closed(threadId, requestId)),
    tick: () => lock.withPermits(1)(tick()),
    /** The thread a mirrored question's ask belongs to. */
    threadOf: (askId: string): string | undefined => threadByAsk.get(askId),
    /** Reads the link file once at boot so `threadOf` answers before the first question. */
    restore: () =>
      lock.withPermits(1)(load().pipe(Effect.flatMap(save), Effect.andThen(askUnreviewed()))),
  };
});

export type ProviderQuestions = Effect.Success<ReturnType<typeof makeProviderQuestions>>;
