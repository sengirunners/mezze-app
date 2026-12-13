// oxlint-disable effecttsgo/node-builtin-import -- a throwaway home directory for the link file.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as TestClock from "effect/testing/TestClock";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  answerMessage,
  askThreadStorePath,
  makeAskThreads,
  type AskSession,
  type AskThreadsOptions,
} from "./askThreads.ts";
import { ZmError, type ZmAsk } from "./schema.ts";

const START = Date.parse("2026-11-05T00:00:00.000Z");

const open = (id: string, askedBy: string): ZmAsk => ({
  id,
  status: "open",
  created: "2026-11-05T00:00:00.000Z",
  asked_by: askedBy,
  card: { question: `Question ${id}?`, choices: [{ key: "a", label: "Yes" }] },
});

const answered = (ask: ZmAsk, time: string): ZmAsk => ({
  ...ask,
  status: "answered",
  decision: { decision: "a", time, approver: "ivo", answer: "A) Yes" },
});

/** A zm and a T3 whose state the test sets, recording every send. */
const world = () => {
  const state = {
    asks: [] as ReadonlyArray<ZmAsk>,
    sessions: new Map<string, AskSession>(),
    threads: new Map<string, string>(),
    failSends: false,
    /** What `zm ask show` says of asks the list leaves out; absent means zm has no such ask. */
    found: new Map<string, ZmAsk | "unreachable">(),
    sent: [] as Array<{ askId: string; threadId: string; text: string }>,
  };
  const options = (home: string): AskThreadsOptions => ({
    home,
    listAsks: Effect.sync(() => state.asks),
    findAsk: ({ askId }) =>
      Effect.suspend(() => {
        const found = state.found.get(askId);
        return found === "unreachable"
          ? Effect.fail(new ZmError({ reason: "command_failed", message: "authority down" }))
          : Effect.succeed(found);
      }),
    session: (address) => Effect.sync(() => state.sessions.get(address)),
    threadForNativeId: (nativeId) => Effect.sync(() => state.threads.get(nativeId)),
    deliver: (input) =>
      state.failSends
        ? Effect.fail(new ZmError({ reason: "command_failed", message: "busy" }))
        : Effect.sync(() => {
            state.sent.push(input);
            return "sent" as const;
          }),
  });
  return { state, options };
};

const tempHome = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-ask-threads-"));

describe("makeAskThreads", () => {
  it.effect("refuses to claim a legacy delivered ask with no known thread", () =>
    Effect.gen(function* () {
      const home = tempHome();
      const path = askThreadStorePath(home);
      NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
      NodeFS.writeFileSync(
        path,
        JSON.stringify({
          v: 1,
          since: "2026-11-05T00:00:00.000Z",
          links: {},
          delivered: ["legacy"],
        }),
      );
      const threads = yield* makeAskThreads(world().options(home));
      yield* threads.link("legacy", "thread-B").pipe(Effect.flip);
      assert.isUndefined(threads.threadOf("legacy"));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "knows the thread of a card Mezze linked after its answer is sent, across a restart",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(START);
        const home = tempHome();
        const { state, options } = world();
        // Filed through Z3 itself: its asking session is no thread's agent.
        const card = open("ask-1", "mac/z3server");
        state.asks = [card];
        const first = yield* makeAskThreads(options(home));
        yield* first.link("ask-1", "thread-1");
        state.asks = [answered(card, "2026-11-05T00:01:00.000Z")];
        yield* first.tick();
        assert.strictEqual(state.sent.length, 1);
        assert.isUndefined(first.threadOf("ask-1"));

        const restarted = yield* makeAskThreads(options(home));
        assert.strictEqual(yield* restarted.threadOfAsk(state.asks[0]!), "thread-1");
        // A partial listing cannot free the original return address for reassignment.
        state.asks = [];
        yield* restarted.tick();
        yield* restarted.link(card.id, "thread-2").pipe(Effect.flip);
        assert.strictEqual(yield* restarted.threadOfAsk(card), "thread-1");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("sends the answer of a linked card zm's list leaves out, read by its id", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const home = tempHome();
      const { state, options } = world();
      // Filed in the thread's joined project: the server's own list never shows it.
      const card = open("ask-1", "mac/z3server");
      const askThreads = yield* makeAskThreads(options(home));
      yield* askThreads.link("ask-1", "thread-1");
      state.found.set("ask-1", card);
      yield* askThreads.tick();
      assert.strictEqual(askThreads.threadOf("ask-1"), "thread-1");

      // While zm cannot be read the link holds, across a restart.
      state.found.set("ask-1", "unreachable");
      yield* askThreads.tick();
      const restarted = yield* makeAskThreads(options(home));
      state.found.set("ask-1", answered(card, "2026-11-05T00:01:00.000Z"));
      yield* restarted.tick();
      yield* restarted.tick();
      assert.deepStrictEqual(
        state.sent.map((send) => [send.askId, send.threadId]),
        [["ask-1", "thread-1"]],
      );

      // A link to an ask zm has no record of is dropped.
      yield* restarted.link("ask-2", "thread-1");
      yield* restarted.tick();
      assert.isUndefined(restarted.threadOf("ask-2"));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("delivers once when the session exists before its native thread mapping", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const home = tempHome();
      const { state, options } = world();
      const card = open("late", "mac/late");
      state.sessions.set("mac/late", { runtime_id: "late-id" });
      const first = yield* makeAskThreads(options(home));
      state.asks = [card];
      yield* first.tick();
      state.asks = [answered(card, "2026-11-05T00:01:00.000Z")];
      yield* first.tick();
      state.threads.set("late-id", "right-thread");
      assert.isUndefined(yield* first.threadOfAsk(card));
      yield* TestClock.adjust("30 seconds");
      yield* first.tick();
      yield* first.tick();
      const restarted = yield* makeAskThreads(options(home));
      yield* restarted.tick();
      assert.deepStrictEqual(
        state.sent.map(({ askId, threadId }) => [askId, threadId]),
        [["late", "right-thread"]],
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each(["retry", "restart"])(
    "recovers the durable pending return link on %s",
    (recovery) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(START);
        const home = tempHome();
        const { state, options } = world();
        const path = askThreadStorePath(home);
        const fs = yield* FileSystem.FileSystem;
        let failRename = true;
        const first = yield* makeAskThreads(options(home)).pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            rename: (from, to) =>
              fs.rename(
                from,
                failRename && to === path ? NodePath.join(home, "missing", "store") : to,
              ),
          }),
        );
        yield* TestClock.adjust("2 minutes");
        yield* first.link("waiting", "original").pipe(Effect.flip);
        assert.isTrue(NodeFS.existsSync(`${path}.pending-link`));
        state.asks = [answered(open("waiting", "mac/server"), "2026-11-05T00:01:00.000Z")];
        failRename = false;
        const service = recovery === "restart" ? yield* makeAskThreads(options(home)) : first;
        if (recovery === "retry") yield* service.link("waiting", "original");
        assert.strictEqual(service.threadOf("waiting"), "original");
        assert.strictEqual(yield* service.threadOfAsk(state.asks[0]!), "original");
        yield* service.tick();
        yield* service.tick();
        assert.deepStrictEqual(
          state.sent.map(({ askId, threadId }) => [askId, threadId]),
          [["waiting", "original"]],
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("links an ask to the thread whose session asked, through a helper's parent", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const { state, options } = world();
      state.sessions.set("mac/aaaa1111", { runtime_id: "aaaa1111-full" });
      // A helper process zm files as a child session, with a shortened id.
      state.sessions.set("mac/bbbb2222", { runtime_id: "aaaa1111", parent: "mac/aaaa1111" });
      state.sessions.set("mac/cccc3333", { runtime_id: "not-a-thread" });
      // A lane the thread's agent started with `zm run`: an agent of its own, not a helper.
      state.sessions.set("mac/dddd4444", { runtime_id: "dddd4444-own", parent: "mac/aaaa1111" });
      state.threads.set("aaaa1111-full", "thread-1");
      state.asks = [
        open("ask-1", "mac/aaaa1111"),
        open("ask-2", "mac/bbbb2222"),
        open("ask-3", "mac/cccc3333"),
        open("ask-4", "mac/unknown"),
        open("ask-5", "mac/dddd4444"),
      ];
      const askThreads = yield* makeAskThreads(options(tempHome()));
      yield* askThreads.tick();
      assert.deepStrictEqual(
        ["ask-1", "ask-2", "ask-3", "ask-4", "ask-5"].map(askThreads.threadOf),
        ["thread-1", "thread-1", undefined, undefined, undefined],
      );
      assert.deepStrictEqual(state.sent, []);
      // A session zm could not show is looked up again: that may have been a zm hiccup.
      yield* TestClock.adjust("30 seconds");
      state.sessions.set("mac/unknown", { runtime_id: "aaaa1111-full" });
      assert.strictEqual(yield* askThreads.threadOfSession("mac/unknown"), "thread-1");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "sends each answer once, across looks and restarts, and never answers from before",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(START);
        const home = tempHome();
        const { state, options } = world();
        state.sessions.set("mac/aaaa1111", { runtime_id: "sess-1" });
        state.threads.set("sess-1", "thread-1");
        const history = answered(open("old", "mac/aaaa1111"), "2026-11-04T23:00:00.000Z");
        state.asks = [history, open("ask-1", "mac/aaaa1111"), open("ask-2", "mac/aaaa1111")];
        const first = yield* makeAskThreads(options(home));
        yield* first.tick();
        assert.deepStrictEqual(state.sent, []);

        state.asks = [
          history,
          answered(open("ask-1", "mac/aaaa1111"), "2026-11-05T00:01:00.000Z"),
          open("ask-2", "mac/aaaa1111"),
        ];
        yield* first.tick();
        yield* first.tick();
        assert.deepStrictEqual(
          state.sent.map((send) => [send.askId, send.threadId]),
          [["ask-1", "thread-1"]],
        );
        assert.include(state.sent[0]!.text, 'ivo answered your zm ask "Question ask-1?"');
        assert.include(state.sent[0]!.text, "A) Yes");

        // Answered while the server was down: the next server sends it, and only it.
        state.asks = [
          ...state.asks.slice(0, 2),
          answered(open("ask-2", "mac/aaaa1111"), "2026-11-05T00:02:00.000Z"),
        ];
        const restarted = yield* makeAskThreads(options(home));
        yield* restarted.tick();
        yield* restarted.tick();
        assert.deepStrictEqual(
          state.sent.map((send) => send.askId),
          ["ask-1", "ask-2"],
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps an answer whose send failed and sends it on a later look", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const home = tempHome();
      const { state, options } = world();
      state.sessions.set("mac/aaaa1111", { runtime_id: "sess-1" });
      state.threads.set("sess-1", "thread-1");
      state.asks = [open("ask-1", "mac/aaaa1111")];
      const askThreads = yield* makeAskThreads(options(home));
      yield* askThreads.tick();

      state.asks = [answered(state.asks[0]!, "2026-11-05T00:01:00.000Z")];
      state.failSends = true;
      yield* askThreads.tick();
      assert.deepStrictEqual(state.sent, []);

      // The session has ended since; the link made while it was open still holds.
      state.sessions.clear();
      state.failSends = false;
      const restarted = yield* makeAskThreads(options(home));
      yield* restarted.tick();
      yield* restarted.tick();
      assert.deepStrictEqual(
        state.sent.map((send) => send.askId),
        ["ask-1"],
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("looks quietly, without failing or writing, on a machine with no zm", () =>
    Effect.gen(function* () {
      const home = tempHome();
      const { options } = world();
      const askThreads = yield* makeAskThreads({
        ...options(home),
        listAsks: Effect.fail(new ZmError({ reason: "not_installed", message: "no zm" })),
      });
      yield* askThreads.tick();
      assert.deepStrictEqual(NodeFS.readdirSync(home), []);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "sends a sent-back ask's note once, labelled as not decided, and asks to be asked again",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(START);
        const { state, options } = world();
        state.sessions.set("mac/aaaa1111", { runtime_id: "sess-1" });
        state.threads.set("sess-1", "thread-1");
        state.asks = [open("ask-1", "mac/aaaa1111")];
        const askThreads = yield* makeAskThreads(options(tempHome()));
        yield* askThreads.tick();

        state.asks = [
          {
            ...state.asks[0]!,
            status: "recorded",
            decision: {
              decision: "needs_context",
              time: "2026-11-05T00:01:00.000Z",
              approver: "ivo",
              answer: "Needs more context: which residents are affected?",
              text: "which residents are affected?",
            },
          },
        ];
        yield* askThreads.tick();
        yield* askThreads.tick();
        assert.strictEqual(state.sent.length, 1);
        const text = state.sent[0]!.text;
        assert.include(text, "SENT BACK, NOT DECIDED");
        assert.include(text, 'ivo sent your zm ask "Question ask-1?" (ask-1) back');
        assert.include(text, "which residents are affected?");
        assert.include(text, 'follows: "ask-1"');
        assert.notInclude(text, "answered your zm ask");
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("answerMessage", () => {
  const card = (
    owner: Partial<ZmAsk>,
    approver: { approver: string; approver_person?: string; not_theirs?: string },
  ) =>
    answerMessage({
      ...open("ask-9", "mac/aaaa1111"),
      ...owner,
      status: "answered",
      decision: { decision: "a", time: "2026-11-05T00:01:00.000Z", answer: "A) Yes", ...approver },
    });

  it("says plainly when zm says someone other than the card's person answered", () => {
    const other = card(
      { owner: "ana", owner_person: "p-ana" },
      { approver: "ben", approver_person: "p-ben", not_theirs: "ana" },
    );
    assert.include(other, "NOT THE PERSON IT WAS FOR: the card was for ana, and ben answered it.");
    assert.include(other, "hold any step that cannot be undone until ana confirms");
    // not_theirs alone is believed, with or without person ids.
    assert.include(
      card({ owner: "ana" }, { approver: "spare-phone", not_theirs: "ana" }),
      "NOT THE PERSON IT WAS FOR",
    );
  });

  it("does not warn when the addressed person answered from their own app key", () => {
    // A key's linked account and the card's directory id are different namespaces: never compared.
    const text = card(
      { owner: "ana", owner_person: "01MXXXXXXXXXXXXXXXXXXXXXXX" },
      { approver: "key-laptop-7", approver_person: "github:12345" },
    );
    assert.notInclude(text, "NOT THE PERSON IT WAS FOR");
    assert.notInclude(text, "hold any step");
    assert.notInclude(text, "could not confirm");
    // The same person from a second account in one namespace is theirs too.
    assert.notInclude(
      card(
        { owner: "ana", owner_person: "p-ana" },
        { approver: "ana-phone", approver_person: "p-ana" },
      ),
      "hold any step",
    );
    // No person ids: an approver's name is often a device's, so a name claims nothing.
    assert.notInclude(card({ owner: "ana" }, { approver: "ana-phone" }), "hold any step");
  });

  it("says it could not confirm when zm gives no verdict and no person for the answerer", () => {
    // Also what an older zm, which never sends not_theirs, produces: unknown, not theirs, not not theirs.
    const text = card({ owner: "ana", owner_person: "p-ana" }, { approver: "spare-phone" });
    assert.include(text, "zm could not confirm that spare-phone is ana");
    assert.notInclude(text, "NOT THE PERSON IT WAS FOR");
  });

  it("says a card for every owner was answered by whichever came first", () => {
    assert.include(
      card({}, { approver: "ben" }),
      "This card went to every owner of the project, and ben answered first.",
    );
  });
});
