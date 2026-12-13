// oxlint-disable effecttsgo/node-builtin-import -- a throwaway home directory for the store file.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { type ClosingDraft, closingTopic } from "./closingDraft.ts";
import type { ClosingOwnerInput, ClosingOwnerVerdict, SimilarAsk } from "./closingOwner.ts";
import {
  type WorkRef,
  type ClosingQuestionsOptions,
  type ClosingThread,
  type ClosingVerdict,
  closingQuestionStorePath,
  isClosingQuestionAsk,
  MAX_DRAFT_ATTEMPTS,
  makeClosingQuestions,
  namedBead,
} from "./closingQuestions.ts";
import type { QuestionAsk } from "./providerQuestions.ts";
import { ZmError, type ZmAsk } from "./schema.ts";

const START = Date.parse("2026-11-06T22:56:00.000Z");
const DELAY = Duration.minutes(10);
const RUN_STARTED = "2026-11-06T22:50:00.000Z";

const ASKS: ClosingVerdict = {
  asksOwner: true,
  question: "Should I start a lane on the shaky harbour targets before you meet the vendor?",
  choices: ["Yes, start it", "No"],
};
const DONE: ClosingVerdict = { asksOwner: false, question: "", choices: [] };
const CARD: ClosingDraft = {
  answered: false,
  title: "Start a lane on the harbour targets",
  context:
    "The agent found the harbour targets flaky and offered to start a separate lane on them.",
  question: "Should a separate lane work on the harbour targets?",
  choices: [
    { label: "Yes, start it", pros: "They get fixed sooner", cons: "One more lane running" },
    { label: "No", pros: "Nothing new runs", cons: "The targets stay flaky" },
  ],
  recommend: "a",
  why: "Starting it fixes the targets sooner at the cost of one more lane.",
};

const OWNER_ONLY: ClosingOwnerVerdict = {
  owner_only: true,
  category: "spending_money",
  private: false,
  covered_by: "",
  reason: "Starting the lane rents another server.",
};

const thread = (runId: string, overrides: Partial<ClosingThread> = {}): ClosingThread => ({
  id: "thread-1",
  status: "completed",
  latestRunId: runId,
  latestRunCompletedAt: DateTime.makeUnsafe("2026-11-06T22:56:36.012Z"),
  ...overrides,
});

const zmFailure = (message: string) => new ZmError({ reason: "command_failed", message });

/** A zm and two models whose answers the test sets, recording every call. */
const world = () => {
  const state = {
    asks: new Map<string, ZmAsk>(),
    verdict: ASKS as ClosingVerdict,
    draft: CARD as ClosingDraft,
    failClassify: false,
    scheduled: false,
    failDraft: undefined as string | undefined,
    failNewAsk: undefined as string | undefined,
    failWork: undefined as ZmError | undefined,
    note: undefined as string | undefined,
    classified: 0,
    earlierCards: [] as Array<string | undefined>,
    refusals: [] as Array<string | undefined>,
    filed: [] as Array<{ ask: QuestionAsk; work: WorkRef | undefined; private: boolean }>,
    owner: OWNER_ONLY as ClosingOwnerVerdict,
    failOwner: false,
    judged: [] as Array<ClosingOwnerInput>,
    similar: [] as Array<SimilarAsk>,
    decisions: [] as Array<string>,
    failRecord: false,
    works: 0,
    heldWork: false,
    links: [] as Array<{ askId: string; threadId: string }>,
    withdrawn: [] as Array<string>,
    /** When set, the drafter waits for it: a run can finish while it judges. */
    draftGate: undefined as
      | { readonly entered: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void> }
      | undefined,
    failWithdraw: false,
    shown: [] as Array<string>,
    threadOf: new Map<string, string>(),
    /** Asks zm no longer lists but still shows by id. */
    unlisted: new Map<string, ZmAsk>(),
    /** Asks only the thread's project lists (a joined project's, at its authority). */
    projectAsks: new Map<string, ZmAsk>(),
  };
  const options = (home: string): ClosingQuestionsOptions => ({
    home,
    delay: DELAY,
    listAsks: Effect.sync(() => [...state.asks.values()]),
    threadAsks: () => Effect.sync(() => [...state.projectAsks.values()]),
    threadOf: (ask) => Effect.sync(() => state.threadOf.get(ask.id)),
    showAsk: ({ id }) => Effect.sync(() => state.unlisted.get(id)),
    closing: () =>
      Effect.succeed({
        title: "Harbour",
        userText: "Go",
        agentText: "Want me to start a lane?",
        startedAt: RUN_STARTED,
        scheduled: state.scheduled,
      }),
    classify: (input) =>
      Effect.suspend(() => {
        state.classified++;
        state.earlierCards.push(input.earlierCard);
        return state.failClassify
          ? Effect.fail(zmFailure("claude exited 1"))
          : Effect.succeed(state.verdict);
      }),
    draftInput: ({ question, refusal }) =>
      Effect.sync(() => {
        state.refusals.push(refusal);
        return { title: "Harbour", question, agentText: "Want me to start a lane?", later: "" };
      }),
    draft: () =>
      Effect.suspend(() =>
        (state.draftGate
          ? Deferred.succeed(state.draftGate.entered, undefined).pipe(
              Effect.andThen(Deferred.await(state.draftGate.release)),
            )
          : Effect.void
        ).pipe(
          Effect.andThen(() =>
            state.failDraft ? Effect.fail(zmFailure(state.failDraft)) : Effect.succeed(state.draft),
          ),
        ),
      ),
    ensureWork: () =>
      Effect.suspend(() => {
        if (state.failWork) return Effect.fail(state.failWork);
        if (state.heldWork) return Effect.succeed({ id: "bd:held-1", project: "p-zm" });
        state.works++;
        return Effect.succeed({ id: `local:item-${state.works}`, project: "p-zm" });
      }),
    similarAsks: () => Effect.sync(() => state.similar),
    judgeOwner: (input) =>
      Effect.suspend(() => {
        state.judged.push(input);
        return state.failOwner
          ? Effect.fail(zmFailure("claude exited 1"))
          : Effect.succeed(state.owner);
      }),
    recordDecision: ({ text }) =>
      Effect.suspend(() => {
        if (state.failRecord) return Effect.fail(zmFailure("zm could not reach its authority"));
        state.decisions.push(text);
        return Effect.succeed(state.heldWork);
      }),
    newAsk: ({ threadId, ask, work, private: isPrivate }) =>
      Effect.suspend(() => {
        if (state.failNewAsk) return Effect.fail(zmFailure(state.failNewAsk));
        const id = `ask-${state.filed.length + 1}`;
        state.filed.push({ ask, work, private: isPrivate });
        state.threadOf.set(id, threadId);
        state.asks.set(id, {
          id,
          status: "open",
          created: "2026-11-07T00:00:00.000Z",
          topic: ask.topic,
          card: { question: ask.question, choices: [] },
        });
        return Effect.succeed({ id, project: "p1", note: state.note });
      }),
    withdrawAsk: ({ id }) =>
      Effect.suspend(() => {
        if (state.failWithdraw) return Effect.fail(zmFailure("zm could not reach its authority"));
        state.withdrawn.push(id);
        for (const list of [state.asks, state.projectAsks]) {
          const ask = list.get(id);
          if (ask) list.set(id, { ...ask, status: "withdrawn" });
        }
        return Effect.void;
      }),
    link: (input) => Effect.sync(() => void state.links.push(input)),
    show: ({ message }) => Effect.sync(() => void state.shown.push(message)),
  });
  return { state, options };
};

const tempHome = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-closing-"));
const finish = (runId: string) => ({ threadId: "thread-1", runId, completed: true });
const later = (duration: Duration.Input) => TestClock.adjust(duration);

describe("closing questions", () => {
  it.effect("files a drafted card once the delay passes with no card, whatever runs next", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const { state, options } = world();
      const closing = yield* makeClosingQuestions(options(tempHome()));
      // Before its check, a finished run holds: settling then would bury the question.
      assert.isTrue(closing.holds(thread("run-1")));
      yield* closing.runUpdated(finish("run-1"));
      assert.isTrue(closing.holds(thread("run-1")));
      // Nothing is filed at the end of the turn.
      yield* closing.tick();
      assert.strictEqual(state.filed.length, 0);

      // The session goes on with other work; that does not stop the drafted card.
      state.verdict = DONE;
      yield* closing.runUpdated({ threadId: "thread-1", runId: "run-2", completed: false });
      yield* closing.runUpdated(finish("run-2"));
      assert.isTrue(closing.holds(thread("run-2")));
      yield* later(Duration.minutes(9));
      yield* closing.tick();
      assert.strictEqual(state.filed.length, 0);

      yield* later(Duration.minutes(1));
      yield* closing.tick();
      assert.strictEqual(state.filed.length, 1);
      const { ask, work } = state.filed[0]!;
      // No bead held, so one was filed with the question; the card names no action or deadline.
      assert.deepStrictEqual(work, { id: "local:item-1", project: "p-zm" });
      assert.deepStrictEqual(Object.keys(ask).toSorted(), [
        "choices",
        "context",
        "question",
        "recommend",
        "searched",
        "title",
        "topic",
        "why",
      ]);
      assert.notInclude(ask.title, "stopped to ask");
      assert.isTrue(isClosingQuestionAsk(state.asks.get("ask-1")));
      assert.deepStrictEqual(state.links, [{ askId: "ask-1", threadId: "thread-1" }]);
      assert.strictEqual(state.shown.length, 1);
      assert.isTrue(closing.holds(thread("run-2")));

      state.asks.set("ask-1", {
        ...state.asks.get("ask-1")!,
        status: "answered",
        decision: { decision: "a", time: "2026-11-06T23:30:00.000Z" },
      });
      yield* closing.tick();
      assert.isFalse(closing.holds(thread("run-2")));
      // A repeat event for a checked run checks nothing again.
      yield* closing.runUpdated(finish("run-2"));
      assert.strictEqual(state.classified, 2);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("files nothing when the thread got a card of its own in time", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const { state, options } = world();
      const closing = yield* makeClosingQuestions(options(tempHome()));
      yield* closing.runUpdated(finish("run-1"));
      // The agent filed one during the turn (and it was answered already). This thread's old
      // open card does not count, nor another thread's new one.
      state.asks.set("other", { id: "other", status: "open", created: "2026-11-06T22:55:00.000Z" });
      state.threadOf.set("other", "thread-2");
      state.asks.set("old", { id: "old", status: "open", created: "2026-11-01T00:00:00.000Z" });
      state.threadOf.set("old", "thread-1");
      yield* later(DELAY);
      yield* closing.tick();
      assert.strictEqual(state.filed.length, 1);

      yield* closing.runUpdated(finish("run-2"));
      state.asks.set("own", {
        id: "own",
        status: "answered",
        created: "2026-11-06T22:55:00.000Z",
      });
      state.threadOf.set("own", "thread-1");
      state.asks.set("ask-1", {
        ...state.asks.get("ask-1")!,
        status: "answered",
        decision: { decision: "a", time: "2026-11-07T00:00:00.000Z" },
      });
      yield* later(DELAY);
      yield* closing.tick();
      assert.strictEqual(state.filed.length, 1);
      assert.isFalse(closing.holds(thread("run-2")));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("files nothing when the owner already answered in the thread", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const { state, options } = world();
      state.draft = { ...CARD, answered: true };
      const closing = yield* makeClosingQuestions(options(tempHome()));
      yield* closing.runUpdated(finish("run-1"));
      yield* later(DELAY);
      yield* closing.tick();
      assert.strictEqual(state.filed.length, 0);
      assert.isFalse(closing.holds(thread("run-1")));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("files on the work item the thread holds, filing none of its own", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const { state, options } = world();
      state.heldWork = true;
      const closing = yield* makeClosingQuestions(options(tempHome()));
      yield* closing.runUpdated(finish("run-1"));
      yield* later(DELAY);
      yield* closing.tick();
      assert.strictEqual(state.filed.length, 1);
      assert.deepStrictEqual(state.filed[0]!.work, { id: "bd:held-1", project: "p-zm" });
      assert.strictEqual(state.works, 0);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("files a second question even while the first one's drafted card is open", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const { state, options } = world();
      const closing = yield* makeClosingQuestions(options(tempHome()));
      yield* closing.runUpdated(finish("run-1"));
      yield* later(DELAY);
      yield* closing.tick();
      state.verdict = { ...ASKS, question: "Should I also retire the old harbour targets?" };
      yield* closing.runUpdated(finish("run-2"));
      yield* later(DELAY);
      yield* closing.tick();
      assert.strictEqual(state.filed.length, 2);
      assert.notStrictEqual(state.filed[0]!.ask.topic, state.filed[1]!.ask.topic);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("files one card per question: a cut filing or a later turn's repeat reuses it", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const { state, options } = world();
      state.failNewAsk = "zm ask did not answer within 2m.";
      const closing = yield* makeClosingQuestions(options(tempHome()));
      yield* closing.runUpdated(finish("run-1"));
      yield* later(DELAY);
      yield* closing.tick();
      assert.strictEqual(state.works, 1);
      // zm stored the cut card anyway, in the thread's joined project, which the list leaves out.
      const cut: ZmAsk = {
        id: "cut",
        status: "open",
        created: "2026-11-06T23:06:00.000Z",
        topic: closingTopic({ threadId: "thread-1", runId: "run-1" }),
        card: { question: CARD.question, choices: [] },
      };
      state.projectAsks.set("cut", cut);
      state.failNewAsk = undefined;
      yield* later(Duration.minutes(1));
      yield* closing.tick();
      assert.strictEqual(state.filed.length, 0);
      assert.deepStrictEqual(state.links, [{ askId: "cut", threadId: "thread-1" }]);
      assert.include(state.shown.at(-1), "drafted a Decision card");

      // The next turn still waits on the same thing: it files nothing.
      state.verdict = { ...ASKS, question: "Still waiting: start that lane?", sameNeed: true };
      yield* closing.runUpdated(finish("run-2"));
      assert.strictEqual(state.earlierCards.at(-1), CARD.question);
      yield* later(DELAY);
      yield* closing.tick();
      assert.strictEqual(state.filed.length, 0);
      assert.strictEqual(state.links.length, 1);
      assert.include(state.shown.at(-1), "filed no new card");
      assert.isTrue(closing.holds(thread("run-2")));
      state.projectAsks.set("cut", { ...cut, status: "answered" });
      state.unlisted.set("cut", {
        ...cut,
        status: "answered",
        decision: { decision: "a", time: "2026-11-07T00:00:00.000Z" },
      });
      yield* closing.tick();
      assert.isFalse(closing.holds(thread("run-2")));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("files no new card while later turns wait on what an answered card asked", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const { state, options } = world();
      const closing = yield* makeClosingQuestions(options(tempHome()));
      yield* closing.runUpdated(finish("run-1"));
      assert.strictEqual(state.earlierCards.at(-1), undefined);
      yield* later(DELAY);
      yield* closing.tick();
      assert.strictEqual(state.filed.length, 1);
      const filed = state.asks.get("ask-1")!;
      state.asks.set("ask-1", {
        ...filed,
        status: "answered",
        decision: { decision: "a", time: "2026-11-07T00:00:00.000Z" },
      });
      yield* closing.tick();
      assert.isFalse(closing.holds(thread("run-1")));

      // Each later turn still says it waits on that approval, in new words.
      for (const runId of ["run-2", "run-3"]) {
        state.verdict = {
          ...ASKS,
          question: `Waiting on your approval (${runId})`,
          sameNeed: true,
        };
        yield* closing.runUpdated(finish(runId));
        assert.strictEqual(state.earlierCards.at(-1), state.filed[0]!.ask.question);
        yield* later(DELAY);
        yield* closing.tick();
        assert.isFalse(closing.holds(thread(runId)));
      }
      assert.strictEqual(state.filed.length, 1);

      // That card ends unanswered: the next turn waiting on the same thing gets a card again.
      state.verdict = { ...ASKS, question: "Should I also retire the old harbour targets?" };
      yield* closing.runUpdated(finish("run-3b"));
      yield* later(DELAY);
      yield* closing.tick();
      assert.strictEqual(state.filed.length, 2);
      const second = state.asks.get("ask-2")!;
      state.asks.set("ask-2", { ...second, status: "expired" });
      yield* closing.tick();
      state.verdict = { ...ASKS, sameNeed: true };
      yield* closing.runUpdated(finish("run-3c"));
      assert.strictEqual(state.earlierCards.at(-1), undefined);
      yield* later(DELAY);
      yield* closing.tick();
      assert.strictEqual(state.filed.length, 3);

      // A different need on the same thread still gets its own card.
      state.verdict = { ...ASKS, question: "Should I also tidy the harbour logs?" };
      yield* closing.runUpdated(finish("run-4"));
      yield* later(DELAY);
      yield* closing.tick();
      assert.strictEqual(state.filed.length, 4);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("follows a cut filing the owner answered before the retry, filing nothing", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const { state, options } = world();
      state.failNewAsk = "zm ask did not answer within 2m.";
      const closing = yield* makeClosingQuestions(options(tempHome()));
      yield* closing.runUpdated(finish("run-1"));
      yield* later(DELAY);
      yield* closing.tick();
      const answered: ZmAsk = {
        id: "cut",
        status: "answered",
        created: "2026-11-06T23:06:00.000Z",
        topic: closingTopic({ threadId: "thread-1", runId: "run-1" }),
        card: { question: CARD.question, choices: [] },
        decision: { decision: "a", time: "2026-11-06T23:07:00.000Z" },
      };
      state.projectAsks.set("cut", answered);
      state.failNewAsk = undefined;
      yield* later(Duration.minutes(1));
      yield* closing.tick();
      assert.strictEqual(state.filed.length, 0);
      assert.deepStrictEqual(state.links, [{ askId: "cut", threadId: "thread-1" }]);
      assert.include(state.shown.at(-1), "filed after all");
      state.unlisted.set("cut", answered);
      yield* closing.tick();
      assert.isFalse(closing.holds(thread("run-1")));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("follows an older store's open card and keeps its waits", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const { state, options } = world();
      const home = tempHome();
      NodeFS.mkdirSync(NodePath.dirname(closingQuestionStorePath(home)), { recursive: true });
      NodeFS.writeFileSync(
        closingQuestionStorePath(home),
        JSON.stringify({
          v: 1,
          since: "2026-11-01T00:00:00.000Z",
          threads: {
            "thread-1": { runId: "run-1", ask: { id: "old-card" } },
            "thread-2": { runId: "run-9", waits: "the deploy" },
          },
        }),
      );
      state.asks.set("old-card", {
        id: "old-card",
        status: "open",
        created: "2026-11-05T00:00:00.000Z",
      });
      const closing = yield* makeClosingQuestions(options(home));
      assert.isTrue(closing.holds(thread("run-1")));
      assert.isTrue(closing.holds(thread("run-9", { id: "thread-2" })));
      yield* closing.tick();
      assert.isTrue(closing.holds(thread("run-1")));
      state.asks.set("old-card", { ...state.asks.get("old-card")!, status: "withdrawn" });
      yield* closing.tick();
      assert.isFalse(closing.holds(thread("run-1")));
      assert.strictEqual(state.filed.length, 0);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("holds and shows a draft zm refuses, retries with the refusal, never drops it", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const { state, options } = world();
      state.failNewAsk = "card judge: say what each choice changes";
      const home = tempHome();
      const closing = yield* makeClosingQuestions(options(home));
      yield* closing.runUpdated(finish("run-1"));
      yield* later(DELAY);
      yield* closing.tick();
      assert.strictEqual(state.filed.length, 0);
      assert.match(state.shown.at(-1)!, /^Mezze could not file its Decision card \(card judge: /);
      assert.include(state.shown.at(-1), CARD.question);
      // The retry waits its backoff, reads zm's reasons, and reuses the item it filed.
      yield* closing.tick();
      assert.strictEqual(state.refusals.length, 1);
      for (let attempt = 2; attempt <= MAX_DRAFT_ATTEMPTS; attempt++) {
        yield* later(Duration.minutes(30));
        yield* closing.tick();
      }
      assert.strictEqual(state.refusals.length, MAX_DRAFT_ATTEMPTS);
      assert.include(state.refusals[1], "card judge");
      assert.strictEqual(state.works, 1);
      assert.include(state.shown.at(-1), "every few hours");
      // Then it slows down but still holds, across a restart and later runs, and still files.
      yield* later(Duration.hours(2));
      yield* closing.tick();
      assert.strictEqual(state.refusals.length, MAX_DRAFT_ATTEMPTS);
      const restarted = yield* makeClosingQuestions(options(home));
      state.verdict = DONE;
      yield* restarted.runUpdated(finish("run-2"));
      assert.isTrue(restarted.holds(thread("run-2")));
      state.failNewAsk = undefined;
      yield* later(Duration.hours(4));
      yield* restarted.tick();
      assert.strictEqual(state.filed.length, 1);
      // The item's project is kept with it, so a folder zm cannot map still files there.
      assert.deepStrictEqual(state.filed[0]!.work, { id: "local:item-1", project: "p-zm" });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps trying while the drafting model is down, then files", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const { state, options } = world();
      state.failDraft = "claude exited 1";
      const closing = yield* makeClosingQuestions(options(tempHome()));
      yield* closing.runUpdated(finish("run-1"));
      yield* later(DELAY);
      yield* closing.tick();
      assert.include(state.shown.at(-1), "tries again shortly");
      state.failDraft = undefined;
      yield* later(Duration.minutes(1));
      yield* closing.tick();
      assert.strictEqual(state.filed.length, 1);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("says so in the thread when the drafted card is withdrawn unanswered", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const { state, options } = world();
      const closing = yield* makeClosingQuestions(options(tempHome()));
      yield* closing.runUpdated(finish("run-1"));
      yield* later(DELAY);
      yield* closing.tick();
      // Off zm's list but still open: it keeps holding; unseen anywhere, it holds too.
      const filed = state.asks.get("ask-1")!;
      state.asks.delete("ask-1");
      state.unlisted.set("ask-1", filed);
      yield* closing.tick();
      assert.isTrue(closing.holds(thread("run-1")));
      state.unlisted.delete("ask-1");
      yield* closing.tick();
      assert.isTrue(closing.holds(thread("run-1")));
      state.unlisted.set("ask-1", { ...filed, status: "withdrawn" });
      yield* closing.tick();
      assert.include(state.shown.at(-1), "ended without an answer");
      assert.isFalse(closing.holds(thread("run-1")));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("withdraws a filed card and its copies once a later run's thread answers it", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const { state, options } = world();
      const closing = yield* makeClosingQuestions(options(tempHome()));
      yield* closing.runUpdated(finish("run-1"));
      yield* later(DELAY);
      yield* closing.tick();
      assert.strictEqual(state.filed.length, 1);
      // An older Z3 filed the same run's question twice, in the thread's joined project.
      state.projectAsks.set("copy", {
        id: "copy",
        status: "open",
        created: "2026-11-06T23:01:00.000Z",
        topic: closingTopic({ threadId: "thread-1", runId: "run-1" }),
      });
      const drafted = state.refusals.length;

      // A look with no later run asks the drafter nothing.
      yield* closing.tick();
      assert.strictEqual(state.refusals.length, drafted);
      // The person replies with something else: the card stays.
      state.verdict = DONE;
      yield* closing.runUpdated(finish("run-2"));
      yield* closing.tick();
      assert.strictEqual(state.refusals.length, drafted + 1);
      assert.deepStrictEqual(state.withdrawn, []);
      assert.isTrue(closing.holds(thread("run-2")));
      yield* closing.tick();
      assert.strictEqual(state.refusals.length, drafted + 1);

      // They answer it in the thread, and zm is down at first: the card is withdrawn once it is back.
      state.draft = { ...CARD, answered: true };
      state.failWithdraw = true;
      yield* closing.runUpdated(finish("run-3"));
      yield* closing.tick();
      assert.deepStrictEqual(state.withdrawn, []);
      assert.isTrue(closing.holds(thread("run-3")));
      state.failWithdraw = false;
      yield* closing.tick();
      assert.strictEqual(state.refusals.length, drafted + 2);
      assert.deepStrictEqual(state.withdrawn, ["ask-1", "copy"]);
      assert.include(state.shown.at(-1), "answered the question this turn ended on in the thread");
      assert.isFalse(closing.holds(thread("run-3")));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps the mark of a run that finishes while the thread is being judged", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const { state, options } = world();
      const closing = yield* makeClosingQuestions(options(tempHome()));
      yield* closing.runUpdated(finish("run-1"));
      yield* later(DELAY);
      yield* closing.tick();
      state.verdict = DONE;
      yield* closing.runUpdated(finish("run-2"));
      const drafted = state.refusals.length;

      const gate = { entered: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() };
      state.draftGate = gate;
      const looking = yield* Effect.forkChild(closing.tick());
      // run-2's judgment is under way when run-3, which answers it, finishes.
      yield* Deferred.await(gate.entered);
      assert.strictEqual(state.refusals.length, drafted + 1);
      yield* closing.runUpdated(finish("run-3"));
      yield* Deferred.succeed(gate.release, undefined);
      yield* Fiber.join(looking);
      assert.deepStrictEqual(state.withdrawn, []);

      state.draftGate = undefined;
      state.draft = { ...CARD, answered: true };
      yield* closing.tick();
      assert.deepStrictEqual(state.withdrawn, ["ask-1"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("lets a run that asks nothing settle once checked", () =>
    Effect.gen(function* () {
      const { state, options } = world();
      state.verdict = DONE;
      const closing = yield* makeClosingQuestions(options(tempHome()));
      const waiting = yield* closing.whenChecked("thread-1", "run-1").pipe(Effect.forkChild);
      yield* closing.runUpdated(finish("run-1"));
      yield* Fiber.join(waiting);
      assert.isFalse(closing.holds(thread("run-1")));
      assert.strictEqual(state.filed.length, 0);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("on a machine with no zm, ends a due draft with a line in the thread", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const { state, options } = world();
      const closing = yield* makeClosingQuestions({
        ...options(tempHome()),
        listAsks: Effect.fail(new ZmError({ reason: "not_installed", message: "no zm" })),
      });
      yield* closing.runUpdated(finish("run-1"));
      yield* closing.tick();
      assert.isTrue(closing.holds(thread("run-1")));
      yield* later(DELAY);
      yield* closing.tick();
      assert.isFalse(closing.holds(thread("run-1")));
      assert.strictEqual(state.filed.length, 0);
      assert.deepStrictEqual(state.shown.length, 1);
      assert.include(state.shown[0], "could not file a Decision card");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("says once how to fix a folder no zm project takes, never retrying", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const { state, options } = world();
      state.failWork = new ZmError({
        reason: "no_project",
        message: "the thread's folder belongs to no zm project.",
      });
      const closing = yield* makeClosingQuestions(options(tempHome()));
      yield* closing.runUpdated(finish("run-1"));
      yield* later(DELAY);
      yield* closing.tick();
      assert.strictEqual(state.filed.length, 0);
      assert.isFalse(closing.holds(thread("run-1")));
      assert.strictEqual(state.shown.length, 1);
      assert.include(state.shown[0], "belongs to no zm project");
      assert.include(state.shown[0], CARD.question);
      assert.notInclude(state.shown[0], "tries again");
      yield* later(Duration.hours(7));
      yield* closing.tick();
      assert.strictEqual(state.refusals.length, 1);
      assert.strictEqual(state.shown.length, 1);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("holds a run that ends promising a wait until a later run, raising no Decision", () =>
    Effect.gen(function* () {
      const { state, options } = world();
      state.verdict = { ...DONE, waitsOn: "the nightly benchmark run" };
      const home = tempHome();
      const closing = yield* makeClosingQuestions(options(home));
      yield* closing.runUpdated(finish("run-1"));
      assert.isTrue(closing.holds(thread("run-1")));
      const restarted = yield* makeClosingQuestions(options(home));
      assert.isTrue(restarted.holds(thread("run-1")));

      state.verdict = DONE;
      yield* restarted.runUpdated(finish("run-2"));
      assert.isFalse(restarted.holds(thread("run-2")));
      assert.strictEqual(state.filed.length, 0);

      // A scheduled task's run comes back in its next run's thread, never this one.
      state.verdict = { ...DONE, waitsOn: "the review window on two pull requests" };
      state.scheduled = true;
      yield* restarted.runUpdated(finish("run-3"));
      assert.isFalse(restarted.holds(thread("run-3")));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps holding and says so when the check fails, and a catch-up retries it", () =>
    Effect.gen(function* () {
      const { state, options } = world();
      state.failClassify = true;
      const home = tempHome();
      const closing = yield* makeClosingQuestions(options(home));
      yield* closing.runUpdated(finish("run-1"));
      assert.isTrue(closing.holds(thread("run-1")));
      assert.include(state.shown.at(-1), "could not check");

      state.failClassify = false;
      state.verdict = DONE;
      // A restart reads the failure back and checks again.
      const restarted = yield* makeClosingQuestions(options(home));
      assert.isTrue(restarted.holds(thread("run-1")));
      yield* restarted.catchUp([thread("run-1")]);
      assert.isFalse(restarted.holds(thread("run-1")));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("on a machine with no claude, lets finished runs settle unchecked and quietly", () =>
    Effect.gen(function* () {
      const { state, options } = world();
      const home = tempHome();
      const noClaude = (home: string): ClosingQuestionsOptions => ({
        ...options(home),
        classify: () =>
          Effect.sync(() => void state.classified++).pipe(
            Effect.andThen(
              Effect.fail(new ZmError({ reason: "not_installed", message: "no claude" })),
            ),
          ),
      });
      const closing = yield* makeClosingQuestions(noClaude(home));
      yield* closing.runUpdated(finish("run-1"));
      assert.isFalse(closing.holds(thread("run-1")));
      assert.strictEqual(state.shown.length, 0);
      // A restart neither holds it nor checks it again.
      const restarted = yield* makeClosingQuestions(noClaude(home));
      yield* restarted.catchUp([thread("run-1")]);
      assert.isFalse(restarted.holds(thread("run-1")));
      assert.strictEqual(state.classified, 1);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("never holds runs that finished before the store began", () =>
    Effect.gen(function* () {
      const { options } = world();
      const home = tempHome();
      NodeFS.mkdirSync(NodePath.dirname(closingQuestionStorePath(home)), { recursive: true });
      NodeFS.writeFileSync(
        closingQuestionStorePath(home),
        JSON.stringify({ v: 2, since: "2026-11-07T00:00:00.000Z", threads: {}, drafts: {} }),
      );
      const closing = yield* makeClosingQuestions(options(home));
      assert.isFalse(closing.holds(thread("run-1")));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("closing questions: the owner judge", () => {
  const due = (setup: (state: ReturnType<typeof world>["state"]) => void) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const { state, options } = world();
      setup(state);
      const closing = yield* makeClosingQuestions(options(tempHome()));
      yield* closing.runUpdated(finish("run-1"));
      yield* later(DELAY);
      yield* closing.tick();
      return { state, closing };
    });

  it.effect("files an owner-only question for every owner, with the similar asks judged", () =>
    Effect.gen(function* () {
      const similar = { id: "old", open: false, question: "Rent a server?", answer: "b" };
      const { state } = yield* due((state) => void (state.similar = [similar]));
      assert.strictEqual(state.filed.length, 1);
      assert.isFalse(state.filed[0]!.private);
      assert.deepStrictEqual(state.judged[0]!.similar, [similar]);
      assert.deepStrictEqual(state.judged[0]!.card, {
        question: CARD.question,
        choices: ["Yes, start it", "No"],
        recommend: "Yes, start it",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("files a question private to the thread's person for that person alone", () =>
    Effect.gen(function* () {
      const { state } = yield* due((state) => {
        state.owner = { ...OWNER_ONLY, category: "login_or_credential", private: true };
      });
      assert.strictEqual(state.filed.length, 1);
      assert.isTrue(state.filed[0]!.private);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("files no card for the agent's own call and records its choice on the item", () =>
    Effect.gen(function* () {
      const { state, closing } = yield* due((state) => {
        state.heldWork = true;
        state.owner = {
          ...OWNER_ONLY,
          owner_only: false,
          category: "agent_decides",
          reason: "Running the cleanup is the agent's call.",
        };
      });
      assert.strictEqual(state.filed.length, 0);
      assert.strictEqual(state.works, 0);
      assert.deepStrictEqual(state.decisions, [
        `AGENT DECISION: Yes, start it. ${CARD.why} No owner card: Running the cleanup is the agent's call.`,
      ]);
      assert.include(state.shown.at(-1), "AGENT DECISION");
      assert.isFalse(closing.holds(thread("run-1")));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("files no card for a stale question and says so in the thread", () =>
    Effect.gen(function* () {
      const { state, closing } = yield* due((state) => {
        state.owner = {
          ...OWNER_ONLY,
          owner_only: false,
          category: "stale",
          reason: "The change already shipped.",
        };
      });
      assert.strictEqual(state.filed.length, 0);
      assert.include(state.shown.at(-1), "already settled: The change already shipped.");
      assert.notInclude(state.shown.at(-1), "work item");
      assert.isFalse(closing.holds(thread("run-1")));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("holds an unclear or contradictory verdict, and a missing judge, then files", () =>
    Effect.gen(function* () {
      for (const setup of [
        (state: ReturnType<typeof world>["state"]) =>
          void (state.owner = { ...OWNER_ONLY, owner_only: false, category: "unclear" }),
        (state: ReturnType<typeof world>["state"]) =>
          void (state.owner = { ...OWNER_ONLY, owner_only: false }),
        (state: ReturnType<typeof world>["state"]) => void (state.failOwner = true),
      ]) {
        const { state, closing } = yield* due(setup);
        assert.strictEqual(state.filed.length, 0);
        assert.match(state.shown.at(-1)!, /^Mezze is holding the question/);
        assert.isTrue(closing.holds(thread("run-1")));
        state.owner = OWNER_ONLY;
        state.failOwner = false;
        yield* later(Duration.minutes(1));
        yield* closing.tick();
        assert.strictEqual(state.filed.length, 1);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("files nothing for a question an open ask already asks, and says so", () =>
    Effect.gen(function* () {
      const { state, closing } = yield* due((state) => {
        state.heldWork = true;
        state.similar = [{ id: "release", open: true, question: "Release now?" }];
        state.owner = { ...OWNER_ONLY, category: "irreversible_live_step", covered_by: "release" };
      });
      assert.strictEqual(state.filed.length, 0);
      assert.strictEqual(state.works, 0);
      assert.deepStrictEqual(state.links, []);
      assert.include(state.decisions[0], "already asked as release, not filed again");
      assert.include(state.shown.at(-1), "already asked as release, not filed again");
      assert.isFalse(closing.holds(thread("run-1")));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("shows a hold once per kind of hold, however the model words it", () =>
    Effect.gen(function* () {
      const { state, closing } = yield* due((state) => void (state.failOwner = true));
      const lines = state.shown.length;
      for (let attempt = 0; attempt < 3; attempt++) {
        yield* later(Duration.minutes(30));
        yield* closing.tick();
      }
      assert.strictEqual(state.judged.length, 4);
      assert.strictEqual(state.shown.length, lines);
      // Unclear is a new reason: one line. The model's wording changing after that is not.
      state.failOwner = false;
      for (const reason of ["Hard to say.", "Cannot tell from the thread.", "Unsure."]) {
        state.owner = { ...OWNER_ONLY, owner_only: false, category: "unclear", reason };
        yield* later(Duration.hours(6));
        yield* closing.tick();
      }
      assert.strictEqual(state.judged.length, 7);
      assert.strictEqual(state.shown.length, lines + 1);
      assert.include(state.shown.at(-1), "Hard to say.");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("says in the thread when the agent's decision could not be written", () =>
    Effect.gen(function* () {
      const { state } = yield* due((state) => {
        state.failRecord = true;
        state.owner = { ...OWNER_ONLY, owner_only: false, category: "agent_decides" };
      });
      assert.strictEqual(state.filed.length, 0);
      assert.include(state.shown.at(-1), "could not write it on the work item");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "loads an older build's store: free-text hold reasons kept, joined drafts dropped",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(START);
        const home = tempHome();
        const path = closingQuestionStorePath(home);
        NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
        const base = { since: RUN_STARTED, due: RUN_STARTED, question: "Start the lane?" };
        NodeFS.writeFileSync(
          path,
          JSON.stringify({
            v: 2,
            since: "2026-11-01T00:00:00.000Z",
            threads: { "thread-2": { runId: "run-1" } },
            drafts: {
              "thread-1 run-1": {
                ...base,
                threadId: "thread-1",
                runId: "run-1",
                attempts: 1,
                holdReason: "free text",
              },
              "thread-2 run-1": {
                ...base,
                threadId: "thread-2",
                runId: "run-1",
                ask: { id: "joined-1" },
                joinedTo: "shared",
              },
            },
          }),
        );
        const { state, options } = world();
        state.failOwner = true;
        const closing = yield* makeClosingQuestions(options(home));
        assert.isTrue(closing.holds(thread("run-1")));
        assert.isFalse(closing.holds(thread("run-1", { id: "thread-2" })));
        yield* closing.tick();
        // The free text is not a hold kind, so the judge failing is new and shown once.
        assert.strictEqual(state.judged.length, 1);
        assert.match(state.shown.at(-1)!, /^Mezze is holding the question/);
        assert.deepStrictEqual(state.withdrawn, []);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("files anew when the judge names an ask that is not open in the search", () =>
    Effect.gen(function* () {
      const { state } = yield* due((state) => {
        state.similar = [{ id: "old", open: false, question: "Release now?", answer: "a" }];
        state.owner = { ...OWNER_ONLY, covered_by: "old" };
      });
      assert.strictEqual(state.filed.length, 1);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("namedBead", () => {
  it.each([
    ["Work bd:sengi-r0e3s.65 end to end.", "bd:sengi-r0e3s.65"],
    ["dispatch bd:ZM-D9HZ. See bd:zm-d9hz for context.", "bd:zm-d9hz"],
    ["Compare bd:zm-d9hz with bd:zm-d87p.", undefined],
    ["Fix the export (zm-d9hz).", undefined],
  ])("reads %j as %s", (text, bead) => {
    assert.strictEqual(namedBead(text), bead);
  });
});
