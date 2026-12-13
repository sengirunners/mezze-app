import { assert, describe, it } from "@effect/vitest";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { isZmNotFound, owedForThreadSession, owedView, ZmOwed } from "./owed.ts";

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(ZmOwed));

const list = (items: ZmOwed["items"], unknown: ZmOwed["unknown"] = []): ZmOwed => ({
  for: "session",
  subject: "box/aaaa1111",
  sessions: ["box/aaaa1111"],
  items,
  unknown,
});
const item = (kind: string, ref: string) => ({ kind, ref, title: ref, state: "open" });
const gap = { kind: "not_recorded", name: "cloud_tasks", why: "zm does not record it" };

describe("ZmOwed", () => {
  it("decodes what zm owed --json prints", () => {
    const decoded = decodeJson(
      JSON.stringify({
        for: "person",
        subject: "ada",
        sessions: ["box/aaaa1111"],
        items: [
          {
            kind: "pr",
            ref: "https://example.test/o/r/pull/3",
            title: "make it so",
            state: "open, linked to local:x",
            project: "01J",
            holder: "box/aaaa1111",
            since: "2026-01-02T03:04:05Z",
          },
        ],
        unknown: [{ kind: "not_recorded", name: "cloud_tasks", why: "zm does not record it" }],
      }),
    );
    assert.strictEqual(decoded.items[0]?.kind, "pr");
    assert.strictEqual(decoded.unknown.length, 1);
  });
});

describe("owedForThreadSession", () => {
  const runtime = "aaaa1111-2222-3333-4444-555566667777";
  const run = Effect.fnUntraced(function* (input: {
    nativeId: string | undefined;
    attachedAddress?: string;
    /** Live sessions, as `zm ls` lists them. */
    live?: ReadonlyArray<{ address: string; runtime_id?: string }>;
    /** Ended sessions by name, as `zm session show` finds them. */
    ended?: Record<string, string>;
    /** Every session, ended too, when the thread is one zm launched. */
    all?: ReadonlyArray<{ address: string; runtime_id?: string }>;
  }) {
    const calls: string[][] = [];
    const ended = input.ended ?? {};
    const result = yield* owedForThreadSession({
      nativeId: input.nativeId,
      attachedAddress: input.attachedAddress,
      liveSessions: Effect.succeed({ sessions: input.live ?? [] }),
      allSessions: input.all === undefined ? undefined : Effect.succeed({ sessions: input.all }),
      showSession: (name) =>
        Effect.succeed(ended[name] === undefined ? undefined : { runtime_id: ended[name] }),
      owed: (args) => {
        calls.push([...args]);
        return Effect.succeed(list([]));
      },
    });
    return { result, calls };
  });

  it.effect("asks for the thread's own session only, never the person's", () =>
    Effect.gen(function* () {
      const live = [
        { address: "box/ffff0000", runtime_id: "ffff0000-other" },
        // A session zm launched: its id is unrelated to its runtime id.
        { address: "box/83ba1013", runtime_id: runtime },
      ];
      const { result, calls } = yield* run({ nativeId: runtime, live });
      assert.isDefined(result);
      assert.deepStrictEqual(calls, [["owed", "--json", "--session", "box/83ba1013"]]);
    }),
  );

  it.effect("finds an ended session by its name, confirmed against the full runtime id", () =>
    Effect.gen(function* () {
      const { calls } = yield* run({ nativeId: runtime, ended: { aaaa1111: runtime } });
      assert.deepStrictEqual(calls, [["owed", "--json", "--session", "aaaa1111"]]);
    }),
  );

  it.effect("finds an ended session zm launched by its runtime id", () =>
    Effect.gen(function* () {
      const { calls } = yield* run({
        nativeId: runtime,
        // Its name is unrelated to the runtime id, so the name lookup cannot find it.
        ended: {},
        all: [{ address: "box/83ba1013", runtime_id: runtime }],
      });
      assert.deepStrictEqual(calls, [["owed", "--json", "--session", "box/83ba1013"]]);
    }),
  );

  it.effect("asks nothing when the thread has no zm session", () =>
    Effect.gen(function* () {
      for (const input of [
        { nativeId: undefined, live: [{ address: "box/aaaa1111", runtime_id: runtime }] },
        { nativeId: runtime },
        // Another session shares the first 8 characters: it is not this thread's.
        { nativeId: runtime, ended: { aaaa1111: "aaaa1111-other" } },
      ]) {
        const { result, calls } = yield* run(input);
        assert.isUndefined(result);
        assert.deepStrictEqual(calls, []);
      }
    }),
  );

  it.effect("uses the address of a session zm attached as the thread", () =>
    Effect.gen(function* () {
      const { calls } = yield* run({ nativeId: "attached", attachedAddress: "box/bbbb2222" });
      assert.deepStrictEqual(calls, [["owed", "--json", "--session", "box/bbbb2222"]]);
    }),
  );
});

describe("isZmNotFound", () => {
  it("tells zm's not_found answer from a failure to answer", () => {
    assert.isTrue(
      isZmNotFound({
        message:
          'zm session show x --json exited 1: {"error":{"code":"not_found","message":"no session"}}',
      }),
    );
    assert.isFalse(isZmNotFound({ message: "zm session show x --json timed out" }));
  });
});

describe("owedView", () => {
  it("shows nothing when nothing is owed, whatever zm cannot see", () => {
    assert.deepStrictEqual(owedView(list([], [gap])).rows, []);
    assert.deepStrictEqual(owedView(null).rows, []);
  });

  it("says each thing in one plain sentence with at most one action, questions first", () => {
    const view = owedView(
      list([
        {
          kind: "lane",
          ref: "box/cccc3333",
          title: "zm-dispatch-tracker",
          state: "idle",
        },
        { kind: "pr", ref: "https://example.test/o/r/pull/3", title: "Fix asks", state: "open" },
        { kind: "ask_open", ref: "01ASK", title: "Ship it?", state: "open" },
        { kind: "work", ref: "zm-1", title: "Asks page", state: "held" },
        { kind: "brand_new", ref: "x", title: "Thing", state: "open" },
      ]),
    );
    assert.deepStrictEqual(
      view.rows.map((row) => [row.sentence, row.action?.kind]),
      [
        ["A question is waiting for an answer: “Ship it?”.", "open_decisions"],
        ["A pull request, “Fix asks”, is still open.", "open_url"],
        ["Work on “Asks page” is not finished.", undefined],
        ["A helper this chat started has finished but is still open.", "stop"],
        ["Something else this chat started is still open.", undefined],
      ],
    );
    assert.deepStrictEqual(view.rows[0]?.action, { kind: "open_decisions", askId: "01ASK" });
    // Session names and raw states never reach the owner.
    assert.notInclude(view.rows.map((row) => row.sentence).join(" "), "zm-dispatch-tracker");
    assert.notInclude(view.rows.map((row) => row.sentence).join(" "), "idle");
  });

  it("says it could not check everything only when a source failed or read part", () => {
    const failed = { kind: "source_failed", name: "work", why: "did not answer" };
    const partial = { kind: "partial", name: "asks", why: "capped" };
    for (const unseen of [failed, partial]) {
      assert.strictEqual(owedView(list([item("pr", "p")], [gap, unseen])).incomplete, true);
    }
    assert.strictEqual(owedView(list([item("pr", "p")], [gap])).incomplete, false);
  });
});
