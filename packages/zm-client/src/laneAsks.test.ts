// oxlint-disable effecttsgo/node-builtin-import -- a throwaway home directory for the link file.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { type LaneAsksOptions, laneAskStorePath, makeLaneAsks } from "./laneAsks.ts";
import type { ZmChooseResult } from "./schema.ts";
import { ZmError, type ZmAsk } from "./schema.ts";

const suggestion = (title: string) => ({ title, detail: `${title}, as they said it.` });
const thread = { threadId: "thread-1", topic: "Checkout", cwd: "/work/app", said: "words" };

/** A zm that keeps one open ask per topic, and a farm, recording every file. */
const world = () => {
  const state = {
    asks: new Map<string, ZmAsk>(),
    filed: [] as Array<{ title: string; body: string; cwd: string }>,
    failFiles: 0,
  };
  const options = (home: string): LaneAsksOptions => ({
    home,
    listAsks: Effect.sync(() => [...state.asks.values()]),
    newAsk: ({ ask }) =>
      Effect.sync(() => {
        const held = [...state.asks.values()].find(
          (entry) => entry.topic === ask.topic && entry.status === "open",
        );
        if (held) return held;
        const id = `ask-${state.asks.size + 1}`;
        const made: ZmAsk = {
          id,
          status: "open",
          created: "2026-11-06T00:00:00Z",
          topic: ask.topic,
        };
        state.asks.set(id, made);
        return made;
      }),
    file: (input) =>
      state.failFiles-- > 0
        ? Effect.fail(new ZmError({ reason: "command_failed", message: "bd exited 1" }))
        : Effect.sync(() => {
            state.filed.push(input);
            return { issueId: `zm-${state.filed.length}`, dispatched: true };
          }),
  });
  const answer = (id: string, decision: string, text?: string) => {
    const ask = state.asks.get(id)!;
    state.asks.set(id, {
      ...ask,
      status: "answered",
      decision: { decision, time: "2026-11-06T01:00:00Z", ...(text ? { text } : {}) },
    });
  };
  return { state, options, answer };
};

const decided: ZmChooseResult = { _tag: "decided", decision: "a" };
const tempHome = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-lane-asks-"));

describe("makeLaneAsks", () => {
  it.effect("asks once per suggestion; a repeat of an open one is not asked again", () =>
    Effect.gen(function* () {
      const { state, options } = world();
      const lanes = yield* makeLaneAsks(options(tempHome()));
      const first = yield* lanes.ask({
        ...thread,
        suggestions: [suggestion("Fix the login button"), suggestion("Speed up search")],
      });
      const again = yield* lanes.ask({
        ...thread,
        suggestions: [suggestion("fix the login button!")],
      });
      assert.deepStrictEqual(
        first.asked.map((entry) => entry.title),
        ["Fix the login button", "Speed up search"],
      );
      assert.deepStrictEqual(again.asked, []);
      assert.strictEqual(state.asks.size, 2);
      assert.strictEqual(lanes.threadOf("ask-1"), "thread-1");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "files an ask answered Start elsewhere once, with the answer's note; drops the rest",
    () =>
      Effect.gen(function* () {
        const { state, options, answer } = world();
        const lanes = yield* makeLaneAsks(options(tempHome()));
        yield* lanes.ask({
          ...thread,
          suggestions: [suggestion("Fix the login button"), suggestion("Speed up search")],
        });
        answer("ask-1", "a", "only on mobile");
        answer("ask-2", "b");
        yield* lanes.tick();
        yield* lanes.tick();
        assert.strictEqual(state.filed.length, 1);
        assert.strictEqual(state.filed[0]!.title, "Fix the login button");
        assert.strictEqual(state.filed[0]!.cwd, "/work/app");
        assert.match(state.filed[0]!.body, /Note with the answer: only on mobile$/);
        assert.strictEqual(lanes.threadOf("ask-2"), undefined);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "Start from the composer files the steered title and scope; a refusal files nothing",
    () =>
      Effect.gen(function* () {
        const { state, options, answer } = world();
        const lanes = yield* makeLaneAsks(options(tempHome()));
        yield* lanes.ask({
          ...thread,
          suggestions: [suggestion("Fix the login button"), suggestion("Speed up search")],
        });
        const refused = yield* lanes.start({ id: "ask-2" }, () =>
          Effect.succeed({
            _tag: "refused",
            problem: { message: "Only an owner of this project can decide this." },
          }),
        );
        const notes: Array<string | undefined> = [];
        const started = yield* lanes.start(
          { id: "ask-1", title: "Fix the sign-in button", detail: "Only the one in the header." },
          (text) =>
            Effect.sync(() => {
              notes.push(text);
              answer("ask-1", "a", text);
              return decided;
            }),
        );
        // The look after the answer must not file it a second time.
        yield* lanes.tick();
        assert.strictEqual(refused._tag, "refused");
        assert.deepStrictEqual(started, { _tag: "started", issueId: "zm-1", dispatched: true });
        assert.strictEqual(state.filed.length, 1);
        assert.strictEqual(state.filed[0]!.title, "Fix the sign-in button");
        assert.match(state.filed[0]!.body, /^Only the one in the header\./);
        assert.match(notes[0] ?? "", /^Started as: Fix the sign-in button\./);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a file cut off by a crash is never filed again", () =>
    Effect.gen(function* () {
      const { state, options, answer } = world();
      const home = tempHome();
      const lanes = yield* makeLaneAsks(options(home));
      yield* lanes.ask({ ...thread, suggestions: [suggestion("Fix the login button")] });
      const path = laneAskStorePath(home);
      const store = JSON.parse(NodeFS.readFileSync(path, "utf8"));
      store.asks["ask-1"].filing = true;
      NodeFS.writeFileSync(path, JSON.stringify(store));
      answer("ask-1", "a");
      const restarted = yield* makeLaneAsks(options(home));
      yield* restarted.restore();
      yield* restarted.tick();
      yield* restarted.tick();
      assert.strictEqual(state.filed.length, 0);
      assert.strictEqual(restarted.threadOf("ask-1"), undefined);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a failed file is retried on later looks, then given up", () =>
    Effect.gen(function* () {
      const { state, options, answer } = world();
      const lanes = yield* makeLaneAsks(options(tempHome()));
      yield* lanes.ask({ ...thread, suggestions: [suggestion("Fix the login button")] });
      answer("ask-1", "a");
      state.failFiles = 1;
      yield* lanes.tick();
      yield* lanes.tick();
      assert.strictEqual(state.filed.length, 1);

      yield* lanes.ask({ ...thread, suggestions: [suggestion("Speed up search")] });
      answer("ask-2", "a");
      state.failFiles = 9;
      for (let look = 0; look < 5; look++) yield* lanes.tick();
      assert.strictEqual(state.filed.length, 1);
      assert.strictEqual(lanes.threadOf("ask-2"), undefined);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
