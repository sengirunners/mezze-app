// oxlint-disable effecttsgo/node-builtin-import -- a throwaway home directory for the link file.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  makeProviderQuestions,
  questionAnswer,
  questionAsk,
  type PendingQuestions,
  type ProviderQuestionsOptions,
  type QuestionReviewer,
} from "./providerQuestions.ts";
import { ZmError, type ZmAsk } from "./schema.ts";

const pending: PendingQuestions = {
  threadId: "thread-1",
  requestId: "request-1",
  questions: [
    {
      id: "Which database?",
      header: "Database",
      question: "Which database?",
      options: [
        { label: "Postgres (Recommended)", description: "what prod runs" },
        { label: "SQLite", description: "no server" },
      ],
    },
    { id: "Anything else?", header: "Notes", question: "Anything else?", options: [] },
  ],
};

/** A zm and a T3 whose state the test sets, recording every call. */
const world = () => {
  const state = {
    asks: new Map<string, ZmAsk>(),
    made: [] as Array<{ threadId: string; topic: string }>,
    withdrawn: [] as Array<string>,
    responses: [] as Array<{ requestId: string; answers: Readonly<Record<string, string>> }>,
    failResponds: false,
    refuseCards: 0,
    backgrounds: [] as Array<string | undefined>,
    decisions: [] as Array<string>,
  };
  const options = (home: string): ProviderQuestionsOptions => ({
    home,
    listAsks: Effect.sync(() => [...state.asks.values()]),
    newAsk: ({ threadId, ask }) =>
      state.refuseCards-- > 0
        ? Effect.fail(
            new ZmError({
              reason: "command_failed",
              message: "zm ask exited 1: a person reads this card: no ids, hashes or paths",
            }),
          )
        : Effect.sync(() => {
            const id = `ask-${state.made.length + 1}`;
            state.made.push({ threadId, topic: ask.topic });
            state.backgrounds.push(ask.background);
            state.asks.set(id, {
              id,
              status: "open",
              created: "2026-11-05T00:00:00.000Z",
              card: { question: ask.question, choices: [] },
            });
            return { id, project: "p1" };
          }),
    withdrawAsk: ({ id }) =>
      Effect.sync(() => {
        state.withdrawn.push(id);
        const ask = state.asks.get(id);
        if (ask) state.asks.set(id, { ...ask, status: "withdrawn" });
      }),
    respond: ({ requestId, answers }) =>
      state.failResponds
        ? Effect.fail(new ZmError({ reason: "command_failed", message: "busy" }))
        : Effect.sync(() => {
            state.responses.push({ requestId, answers });
            return "sent" as const;
          }),
    recordDecision: ({ text }) => Effect.sync(() => void state.decisions.push(text)),
  });
  const answer = (id: string, decision: string, text?: string) => {
    const ask = state.asks.get(id)!;
    state.asks.set(id, {
      ...ask,
      status: "answered",
      decision: { decision, time: "2026-11-05T01:00:00.000Z", ...(text ? { text } : {}) },
    });
  };
  return { state, options, answer };
};

const reviewer = (
  name: string,
  verdict: { agree: boolean; reason: string } | "fail",
): QuestionReviewer => ({
  name,
  review: () =>
    verdict === "fail"
      ? Effect.fail(new ZmError({ reason: "command_failed", message: "claude exited 1" }))
      : Effect.succeed(verdict),
});
const agrees = (name: string) => reviewer(name, { agree: true, reason: "prod runs it" });
const recommended: PendingQuestions = { ...pending, questions: [pending.questions[0]!] };

const tempHome = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-provider-q-"));

describe("makeProviderQuestions", () => {
  it.effect("asks each question of a request once, however often it is seen", () =>
    Effect.gen(function* () {
      const { state, options } = world();
      const home = tempHome();
      const questions = yield* makeProviderQuestions(options(home));
      yield* questions.opened(pending);
      yield* questions.opened(pending);
      // A restarted server reads the link file and still asks nothing new.
      const restarted = yield* makeProviderQuestions(options(home));
      yield* restarted.restore();
      yield* restarted.opened(pending);
      assert.deepStrictEqual(
        state.made.map((made) => made.threadId),
        ["thread-1", "thread-1"],
      );
      assert.strictEqual(new Set(state.made.map((made) => made.topic)).size, 2);
      assert.strictEqual(restarted.threadOf("ask-1"), "thread-1");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("answers the request once, when every question is decided", () =>
    Effect.gen(function* () {
      const { state, options, answer } = world();
      const questions = yield* makeProviderQuestions(options(tempHome()));
      yield* questions.opened(pending);
      answer("ask-1", "b");
      yield* questions.tick();
      assert.deepStrictEqual(state.responses, []);
      answer("ask-2", "other", "ship it today");
      state.failResponds = true;
      yield* questions.tick();
      state.failResponds = false;
      yield* questions.tick();
      yield* questions.tick();
      assert.deepStrictEqual(state.responses, [
        {
          requestId: "request-1",
          answers: { "Which database?": "SQLite", "Anything else?": "ship it today" },
        },
      ]);
      assert.deepStrictEqual(state.withdrawn, []);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("an answer or dismissal in T3 withdraws the open asks and answers nothing", () =>
    Effect.gen(function* () {
      const { state, options, answer } = world();
      const questions = yield* makeProviderQuestions(options(tempHome()));
      yield* questions.opened(pending);
      answer("ask-1", "a");
      yield* questions.closed("thread-1", "request-1");
      answer("ask-2", "a");
      yield* questions.tick();
      assert.deepStrictEqual(state.withdrawn, ["ask-2"]);
      assert.deepStrictEqual(state.responses, []);
      assert.strictEqual(questions.threadOf("ask-1"), undefined);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("an ask withdrawn in zm leaves the request to the thread", () =>
    Effect.gen(function* () {
      const { state, options, answer } = world();
      const questions = yield* makeProviderQuestions(options(tempHome()));
      yield* questions.opened(pending);
      state.asks.set("ask-1", { ...state.asks.get("ask-1")!, status: "withdrawn" });
      answer("ask-2", "a");
      yield* questions.tick();
      yield* questions.tick();
      assert.deepStrictEqual(state.responses, []);
      assert.deepStrictEqual(state.withdrawn, []);
      assert.strictEqual(questions.threadOf("ask-2"), undefined);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a card zm will not show a person becomes a plain one that still answers", () =>
    Effect.gen(function* () {
      const { state, options, answer } = world();
      const questions = yield* makeProviderQuestions(options(tempHome()));
      state.refuseCards = 1;
      yield* questions.opened({ ...pending, questions: [pending.questions[0]!] });
      assert.strictEqual(state.made.length, 1);
      answer("ask-1", "a");
      yield* questions.tick();
      assert.deepStrictEqual(state.responses, [
        {
          requestId: "request-1",
          answers: { "Which database?": "Your call: go with your best judgment" },
        },
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("reviewed provider questions", () => {
  it.effect("two agreeing reviews answer with the recommendation and ask nobody", () =>
    Effect.gen(function* () {
      const { state, options } = world();
      const questions = yield* makeProviderQuestions({
        ...options(tempHome()),
        reviewers: [agrees("haiku"), agrees("sonnet")],
      });
      yield* questions.opened(recommended);
      yield* questions.review(recommended);
      yield* questions.tick();
      assert.deepStrictEqual(state.made, []);
      assert.strictEqual(state.responses.length, 1);
      assert.match(
        state.responses[0]!.answers["Which database?"]!,
        /^Postgres \(Recommended\) \(Mezze answered .*haiku agreed: prod runs it sonnet agreed/,
      );
      assert.strictEqual(state.decisions.length, 1);
      assert.match(state.decisions[0]!, /^AGENT DECISION: .*Postgres/);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a disagreeing or failed review leaves the ask open, with both reasons on it", () =>
    Effect.gen(function* () {
      for (const second of [
        reviewer("sonnet", { agree: false, reason: "SQLite is enough here" }),
        reviewer("sonnet", "fail"),
      ]) {
        const { state, options, answer } = world();
        const questions = yield* makeProviderQuestions({
          ...options(tempHome()),
          reviewers: [agrees("haiku"), second],
        });
        yield* questions.opened(recommended);
        yield* questions.review(recommended);
        assert.deepStrictEqual(state.responses, []);
        assert.strictEqual(state.made.length, 1);
        assert.match(state.backgrounds[0]!, /haiku agreed: prod runs it/);
        assert.match(
          state.backgrounds[0]!,
          /sonnet disagreed: SQLite is enough here|sonnet's review failed/,
        );
        // The person's answer still goes through as before.
        answer("ask-1", "b");
        yield* questions.tick();
        assert.deepStrictEqual(state.responses, [
          { requestId: "request-1", answers: { "Which database?": "SQLite" } },
        ]);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a question without a recommendation is asked without reviews", () =>
    Effect.gen(function* () {
      const { state, options } = world();
      let reviewed = 0;
      const counting: QuestionReviewer = {
        name: "haiku",
        review: () => Effect.sync(() => (reviewed++, { agree: true, reason: "fine" })),
      };
      const questions = yield* makeProviderQuestions({
        ...options(tempHome()),
        reviewers: [counting, counting],
      });
      yield* questions.opened(pending);
      assert.strictEqual(reviewed, 0);
      assert.strictEqual(state.made.length, 2);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a person's answer in T3 before the reviews finish wins", () =>
    Effect.gen(function* () {
      const { state, options } = world();
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const slow: QuestionReviewer = {
        name: "sonnet",
        review: () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as({ agree: true, reason: "late" }),
          ),
      };
      const questions = yield* makeProviderQuestions({
        ...options(tempHome()),
        reviewers: [agrees("haiku"), slow],
      });
      const reviewing = yield* Effect.forkChild(
        questions.opened(recommended).pipe(Effect.andThen(questions.review(recommended))),
      );
      yield* Deferred.await(started);
      yield* questions.closed("thread-1", "request-1");
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(reviewing);
      yield* questions.tick();
      assert.deepStrictEqual(state.responses, []);
      assert.deepStrictEqual(state.made, []);
      assert.deepStrictEqual(state.decisions, []);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a server that stopped mid-review asks those questions at boot", () =>
    Effect.gen(function* () {
      const { state, options } = world();
      const home = tempHome();
      const started = yield* Deferred.make<void>();
      const never: QuestionReviewer = {
        name: "sonnet",
        review: () => Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
      };
      const questions = yield* makeProviderQuestions({
        ...options(home),
        reviewers: [agrees("haiku"), never],
      });
      const reviewing = yield* Effect.forkChild(
        questions.opened(recommended).pipe(Effect.andThen(questions.review(recommended))),
      );
      yield* Deferred.await(started);
      yield* Fiber.interrupt(reviewing);
      assert.deepStrictEqual(state.made, []);
      const restarted = yield* makeProviderQuestions(options(home));
      yield* restarted.restore();
      assert.strictEqual(state.made.length, 1);
      assert.strictEqual(restarted.threadOf("ask-1"), "thread-1");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("questionAsk", () => {
  it("makes a valid zm card from a provider question", () => {
    const [choice, free] = pending.questions;
    const ask = questionAsk(pending, choice!);
    assert.strictEqual(ask.recommend, "a");
    assert.deepStrictEqual(ask.choices, ["Postgres | what prod runs", "SQLite | no server"]);
    // zm wants 2 to 4 choices; a free-text question gets two generic ones.
    assert.strictEqual(questionAsk(pending, free!).choices.length, 2);
    assert.strictEqual(questionAsk(pending, free!).recommend, "a");
    assert.match(ask.topic, /^[a-z0-9-]{3,80}$/);
  });
});

describe("questionAnswer", () => {
  it("never answers a blocking question with a sent-back note", () => {
    const ask: ZmAsk = {
      id: "ask-1",
      status: "recorded",
      created: "2026-11-05T00:00:00.000Z",
      decision: {
        decision: "needs_context",
        time: "2026-11-05T00:01:00.000Z",
        text: "which environment?",
      },
    };
    const answer = questionAnswer(["Postgres", "SQLite"], ask);
    assert.include(answer, "Not decided");
    assert.include(answer, "which environment?");
  });
});
