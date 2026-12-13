// oxlint-disable effecttsgo/node-builtin-import -- a throwaway home directory for the reply file.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  makeReportReplies,
  reportReplyStorePath,
  type ReportRepliesOptions,
} from "./reportReplies.ts";
import { ZmError, type ZmMail } from "./schema.ts";

const report = (from: string, to = "owners"): ZmMail => ({
  id: "report-1",
  from,
  to,
  body: "Shipped the fix.",
  created: "2026-11-26T00:00:00.000Z",
  kind: "report",
});

const reply = (id: string): ZmMail => ({
  id,
  from: "human:ivo",
  to: "mac/aaaaaaaa",
  body: "Also bump the docs.",
  created: "2026-11-26T00:01:00.000Z",
  reply_to: "report-1",
});

/** A zm and a T3 whose state the test sets, recording every send. */
const world = () => {
  const state = {
    sessions: new Map<string, string>(),
    threads: new Map<string, string>(),
    lookups: [] as Array<string>,
    threadLookups: [] as Array<string>,
    failSends: false,
    gone: false,
    sent: [] as Array<{ replyId: string; threadId: string; text: string }>,
  };
  const options = (home: string): ReportRepliesOptions => ({
    home,
    sessionState: (address) =>
      Effect.suspend(() => {
        state.lookups.push(address);
        const shown = state.sessions.get(address);
        return shown === "unshown"
          ? Effect.fail(new ZmError({ reason: "command_failed", message: "zm timed out" }))
          : Effect.succeed(shown);
      }),
    threadOfSession: (address) =>
      Effect.sync(() => {
        state.threadLookups.push(address);
        return state.threads.get(address);
      }),
    deliver: (input) =>
      state.failSends
        ? Effect.fail(new ZmError({ reason: "command_failed", message: "busy" }))
        : Effect.sync(() => {
            state.sent.push(input);
            return state.gone ? ("gone" as const) : ("sent" as const);
          }),
  });
  return { state, options };
};

const tempHome = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-report-replies-"));
const pendingOnDisk = (home: string) =>
  Object.keys(
    (
      JSON.parse(NodeFS.readFileSync(reportReplyStorePath(home), "utf8")) as {
        pending: Record<string, unknown>;
      }
    ).pending,
  );

describe("makeReportReplies", () => {
  it.effect.each([
    ["a live session reads its zm mail", "running", "thread-1", "live", 0],
    ["an ended session with a thread here resumes it", "ended", "thread-1", "thread", 1],
    ["zm unable to show the session sends nothing on", "unshown", "thread-1", "mailbox", 0],
    ["an ended session with no thread here keeps only the mail", "ended", undefined, "mailbox", 0],
  ] as const)("%s", ([_name, sessionState, thread, route, sends]) =>
    Effect.gen(function* () {
      const { state, options } = world();
      if (sessionState !== undefined) state.sessions.set("mac/aaaaaaaa", sessionState);
      if (thread !== undefined) state.threads.set("mac/aaaaaaaa", thread);
      const replies = yield* makeReportReplies(options(tempHome()));
      assert.strictEqual(
        yield* replies.send({ report: report("mac/aaaaaaaa"), reply: reply("reply-1") }),
        route,
      );
      assert.strictEqual(state.sent.length, sends);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    ["this machine's session with a thread here", "mac/aaaaaaaa", "here", ["mac/aaaaaaaa"]],
    ["this machine's session with no thread here", "mac/bbbbbbbb", undefined, ["mac/bbbbbbbb"]],
    ["another machine's session", "dev-02/cccccccc", "elsewhere", []],
    ["a person", "human:bea", undefined, []],
  ] as const)("resume: %s", ([_name, from, want, lookups]) =>
    Effect.gen(function* () {
      const { state, options } = world();
      state.threads.set("mac/aaaaaaaa", "thread-1");
      const replies = yield* makeReportReplies(options(tempHome()));
      assert.strictEqual(yield* replies.resume(from, "mac"), want);
      // Whether the session is live is the client's to say, from zm ls.
      assert.deepStrictEqual(state.lookups, []);
      assert.deepStrictEqual(state.threadLookups, [...lookups]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("never looks up a sender that is no agent session", () =>
    Effect.gen(function* () {
      const { state, options } = world();
      const replies = yield* makeReportReplies(options(tempHome()));
      for (const from of ["human:bea", "machine:mac"]) {
        assert.strictEqual(
          yield* replies.send({ report: report(from), reply: reply("reply-1") }),
          "mailbox",
        );
      }
      assert.deepStrictEqual(state.lookups, []);
      assert.deepStrictEqual(state.sent, []);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("frames the reply as Team chat data from the person about the report", () =>
    Effect.gen(function* () {
      const { state, options } = world();
      state.sessions.set("mac/aaaaaaaa", "ended");
      state.threads.set("mac/aaaaaaaa", "thread-1");
      const replies = yield* makeReportReplies(options(tempHome()));
      yield* replies.send({ report: report("mac/aaaaaaaa"), reply: reply("reply-1") });
      const [sent] = state.sent;
      assert.strictEqual(sent?.threadId, "thread-1");
      assert.strictEqual(sent?.replyId, "reply-1");
      assert.match(sent?.text ?? "", /human:ivo replied in Team chat #agents to your report/);
      assert.match(sent?.text ?? "", /report-1/);
      assert.match(sent?.text ?? "", /Also bump the docs\./);
      // Its answer to a person's #agents post is a message, not a report.
      state.sessions.set("mac/bbbbbbbb", "ended");
      state.threads.set("mac/bbbbbbbb", "thread-2");
      yield* replies.send({
        report: { ...report("mac/bbbbbbbb", "human:ivo"), kind: "note" },
        reply: reply("reply-2"),
      });
      assert.match(state.sent[1]?.text ?? "", /replied in Team chat to your message report-1/);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a send that failed goes out once on a later look, also after a restart", () =>
    Effect.gen(function* () {
      const home = tempHome();
      const { state, options } = world();
      state.sessions.set("mac/aaaaaaaa", "ended");
      state.threads.set("mac/aaaaaaaa", "thread-1");
      state.failSends = true;
      const first = yield* makeReportReplies(options(home));
      assert.strictEqual(
        yield* first.send({ report: report("mac/aaaaaaaa"), reply: reply("reply-1") }),
        "thread",
      );
      assert.deepStrictEqual(pendingOnDisk(home), ["reply-1"]);
      yield* first.tick();
      assert.deepStrictEqual(state.sent, []);

      state.failSends = false;
      const restarted = yield* makeReportReplies(options(home));
      yield* restarted.tick();
      yield* restarted.tick();
      assert.deepStrictEqual(
        state.sent.map((entry) => [entry.replyId, entry.threadId]),
        [["reply-1", "thread-1"]],
      );
      assert.deepStrictEqual(pendingOnDisk(home), []);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a thread that is gone drops the send; the reply stays in zm mail", () =>
    Effect.gen(function* () {
      const home = tempHome();
      const { state, options } = world();
      state.sessions.set("mac/aaaaaaaa", "ended");
      state.threads.set("mac/aaaaaaaa", "thread-1");
      state.gone = true;
      const replies = yield* makeReportReplies(options(home));
      yield* replies.send({ report: report("mac/aaaaaaaa"), reply: reply("reply-1") });
      yield* replies.tick();
      assert.strictEqual(state.sent.length, 1);
      assert.deepStrictEqual(pendingOnDisk(home), []);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
