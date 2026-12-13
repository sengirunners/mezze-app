import { assert, describe, it } from "@effect/vitest";
import {
  ZmAutomationConflict,
  type ZmAutomationRecord,
  ZmAutomationRejected,
} from "@t3tools/zm-client/automationRecords";
import type { FeedPost, RunsPost } from "@t3tools/zm-client/deskBlocks";
import { ZmError } from "@t3tools/zm-client/schema";
import { itemKeyOf } from "@t3tools/zm-client/deskUrl";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as AutomationStore from "./AutomationStore.ts";
import * as RecordLinks from "./RecordLinks.ts";
import { type ForwardRecords, makeForwarder } from "./forward.ts";
import { publishBlocks } from "./publish.ts";

const TASK = "task-a";
const RECORD = "01JREC";
const INSTALL = "install-1";
const stat = (value: number) => ({
  type: "stat",
  title: "S",
  as_of: `2026-11-05T12:0${value}:00Z`,
  value,
});
const block = (title: string) => ({
  type: "text",
  title,
  as_of: "2026-11-05T12:00:00Z",
  markdown: "x",
});

type Call =
  | { readonly op: "runs"; readonly ids: ReadonlyArray<string> }
  | { readonly op: "feed"; readonly keys: ReadonlyArray<string> }
  | { readonly op: "share" | "unshare" | "get" };

/** zm as the forward loop meets it: a sharing switch, a claim, and a daemon that may be down. */
const fakeZm = () => {
  const zm = {
    calls: [] as Array<Call>,
    sharing: "on" as "on" | "off",
    /** When zm's switch went off, as its envelope says. */
    offAt: undefined as string | undefined,
    down: false,
    claimLost: false,
    failing: false,
    unshareFails: false,
    /** A record whose calls time out, alone. */
    slowRecord: null as string | null,
    /** Every call times out. */
    hangs: false,
    /** A block key zm's own check refuses (400 naming it); "" refuses the post as a whole. */
    rejectKey: null as string | null,
    feed: {} as Record<string, unknown>,
  };
  const refuse = (id: string) =>
    Effect.gen(function* () {
      if (zm.hangs || zm.slowRecord === id) {
        return yield* new ZmError({ reason: "timed_out", message: "slow" });
      }
      // As zmSocketRequest fails when the daemon's socket is gone: no HTTP status.
      if (zm.down) return yield* new ZmError({ reason: "command_failed", message: "no socket" });
      if (zm.failing) {
        return yield* new ZmError({ reason: "command_failed", message: "boom", status: 500 });
      }
      if (zm.claimLost) return yield* new ZmAutomationConflict({ message: "another install" });
      if (zm.sharing === "off") {
        return yield* new ZmAutomationConflict({ message: "sharing is off" });
      }
    });
  const rejectFeed = (post: FeedPost) => {
    const bad = Object.entries(post.blocks).find(
      ([key, value]) =>
        key === zm.rejectKey || (value as { title?: string } | null)?.title === "BAD",
    )?.[0];
    return zm.rejectKey === "" || bad !== undefined
      ? Effect.fail(
          new ZmAutomationRejected({
            message: "refused",
            path: zm.rejectKey === "" ? "/as_of" : `/blocks/${bad}/title`,
          }),
        )
      : Effect.void;
  };
  const records: ForwardRecords = {
    get: () =>
      Effect.sync(() => {
        zm.calls.push({ op: "get" });
        const sharing = { state: zm.sharing, ...(zm.offAt === undefined ? {} : { at: zm.offAt }) };
        return { id: RECORD, sharing } as unknown as ZmAutomationRecord;
      }),
    putRuns: (id: string, post: RunsPost) =>
      Effect.sync(() => {
        assert.equal(post.install, INSTALL);
        zm.calls.push({ op: "runs", ids: post.runs.map((run) => run.id) });
      }).pipe(Effect.andThen(refuse(id))),
    putFeed: (id: string, post: FeedPost) =>
      Effect.sync(() => zm.calls.push({ op: "feed", keys: Object.keys(post.blocks) })).pipe(
        Effect.andThen(refuse(id)),
        Effect.andThen(rejectFeed(post)),
        Effect.andThen(
          Effect.sync(() => {
            Object.assign(zm.feed, post.blocks);
            return { ...zm.feed };
          }),
        ),
      ),
    share: () =>
      Effect.sync(() => {
        zm.calls.push({ op: "share" });
        zm.sharing = "on";
      }),
    unshare: () =>
      Effect.sync(() => zm.calls.push({ op: "unshare" })).pipe(
        Effect.andThen(
          zm.unshareFails
            ? Effect.fail(new ZmError({ reason: "command_failed", message: "boom", status: 500 }))
            : Effect.map(DateTime.now, (now) => {
                // A fresh off is dated now; a repeat answers the first off's time.
                if (zm.sharing === "on") zm.offAt = DateTime.formatIso(now);
                zm.sharing = "off";
                zm.feed = {};
                return zm.offAt ?? null;
              }),
        ),
      ),
  };
  return { zm, records };
};

const setup = Effect.fn("forward.test.setup")(function* (options?: { readonly holds?: boolean }) {
  yield* AutomationStore.ensureTables();
  yield* RecordLinks.writeLink(RecordLinks.newLink(TASK, RECORD, "proj"));
  const sql = yield* SqlClient.SqlClient;
  const { zm, records } = fakeZm();
  const fileOffs: Array<string> = [];
  const forwarder = yield* makeForwarder({
    mayWrite: () => Effect.succeed(options?.holds ?? true),
    install: Effect.succeed(INSTALL),
    records,
    // As a definition write would: the file's meta says off, which drops what waits.
    turnOff: (taskId) =>
      AutomationStore.writeMeta(taskId, { ...AutomationStore.DEFAULT_META, share: "off" }).pipe(
        Effect.tap(() => Effect.sync(() => fileOffs.push(taskId))),
        Effect.orDie,
        Effect.provideService(SqlClient.SqlClient, sql),
      ),
  });
  return { zm, fileOffs, pass: forwarder.pass };
});

/** A settled run whose shared row the S2-C pass already queued. */
const settledRun = Effect.fn("forward.test.settledRun")(function* (startedAt: string) {
  yield* AutomationStore.insertRun({
    taskId: TASK,
    createdBy: "user",
    trigger: "report",
    status: "succeeded",
    startedAt,
    endedAt: startedAt,
    result: "ok",
  });
  const id = AutomationStore.runIdOf(TASK, startedAt);
  const run = yield* AutomationStore.getRun(id);
  if (run === null) return yield* Effect.die("the run was not stored");
  const row = {
    id,
    trigger: "report",
    status: "succeeded",
    started_at: startedAt,
    ended_at: startedAt,
  };
  yield* AutomationStore.queueSharedRun({ run, rowJson: JSON.stringify(row), at: startedAt });
  return id;
});

const setShare = (share: "on" | "off") =>
  AutomationStore.writeMeta(TASK, { ...AutomationStore.DEFAULT_META, share });

const ops = (calls: ReadonlyArray<Call>) => calls.map((call) => call.op);

describe("forwarding shared runs and blocks (zm-7amz.5.7)", () => {
  it.effect(
    "sends what waits once, oldest first; each stat point gets a post, a replaced block does not",
    () =>
      Effect.gen(function* () {
        const { zm, pass } = yield* setup();
        const first = yield* settledRun("2026-11-05T10:00:00.000Z");
        const second = yield* settledRun("2026-11-05T11:00:00.000Z");
        yield* publishBlocks({ taskId: TASK, runId: null, blocks: { s: stat(1) } });
        // A key that is also an Object.prototype name merges like any other.
        yield* publishBlocks({ taskId: TASK, runId: null, blocks: { constructor: block("B1") } });
        yield* publishBlocks({ taskId: TASK, runId: null, blocks: { constructor: block("B2") } });
        yield* publishBlocks({ taskId: TASK, runId: null, blocks: { s: stat(2) } });

        yield* pass();
        assert.deepEqual(zm.calls, [
          { op: "runs", ids: [first, second] },
          { op: "feed", keys: ["s", "constructor"] },
        ]);
        assert.equal((zm.feed["constructor"] as { title: string }).title, "B2");
        // The second point waits for its own post, so zm keeps both, in order.
        yield* pass();
        assert.deepEqual(zm.calls.slice(2), [{ op: "feed", keys: ["s"] }]);
        assert.equal((zm.feed["s"] as { value: number }).value, 2);
        yield* pass();
        assert.lengthOf(zm.calls, 3, "nothing is sent twice");
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "a share: off job calls unshare once and never sends; off saved and undone between passes still unshares",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-11-05T12:00:00.000Z"));
        const { zm, pass } = yield* setup();
        const shared = yield* settledRun("2026-11-05T09:00:00.000Z");
        yield* pass();
        zm.calls.length = 0;
        yield* setShare("off");
        yield* settledRun("2026-11-05T10:00:00.000Z");
        yield* publishBlocks({ taskId: TASK, runId: null, blocks: { a: block("A") } });
        yield* pass();
        yield* pass();
        assert.deepEqual(ops(zm.calls), ["unshare"]);

        // An owner turns it on: share, then the runs queued while shared go again; the run that
        // ended while the file said off stays home.
        yield* setShare("on");
        yield* pass();
        assert.deepEqual(zm.calls.slice(1), [{ op: "share" }, { op: "runs", ids: [shared] }]);

        // Off and back on before the loop looks: zm still drops what it held, then shares again.
        zm.calls.length = 0;
        yield* setShare("off");
        yield* setShare("on");
        // Published once the file is on again: it is not lost to the unshare.
        yield* publishBlocks({ taskId: TASK, runId: null, blocks: { late: block("L") } });
        yield* TestClock.adjust("1 second");
        yield* pass();
        assert.deepEqual(ops(zm.calls), ["unshare", "share", "runs", "feed"]);
        assert.deepEqual(zm.calls.at(-1), { op: "feed", keys: ["late"] });
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "zm saying sharing is off drops what waits, writes share: off, and only an owner's on resumes",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const { zm, fileOffs, pass } = yield* setup();
        yield* settledRun("2026-11-05T10:00:00.000Z");
        yield* publishBlocks({ taskId: TASK, runId: null, blocks: { a: block("A") } });
        yield* pass();
        assert.deepEqual(ops(zm.calls), ["runs", "feed"]);

        zm.sharing = "off";
        zm.offAt = "2026-11-05T10:30:00Z";
        zm.calls.length = 0;
        yield* settledRun("2026-11-05T11:00:00.000Z");
        yield* pass();
        assert.deepEqual(ops(zm.calls), ["runs", "get"]);
        const [waiting] = yield* sql<{ readonly n: number }>`
        SELECT COUNT(*) AS n FROM zm_automation_pending_runs`;
        assert.equal(waiting?.n, 0);

        // The file is made to agree; nothing is sent and share is never called.
        yield* pass();
        assert.deepEqual(fileOffs, [TASK]);
        yield* pass();
        assert.deepEqual(ops(zm.calls), ["runs", "get"]);

        // The owner's on: share, then the runs queued while shared and the feed zm held before it
        // dropped them; the run that ended after zm's off stays home.
        yield* setShare("on");
        yield* pass();
        assert.deepEqual(ops(zm.calls), ["runs", "get", "share", "runs", "feed"]);
        assert.deepEqual((zm.calls[3] as { ids: ReadonlyArray<string> }).ids, [
          AutomationStore.runIdOf(TASK, "2026-11-05T10:00:00.000Z"),
        ]);
        assert.deepEqual(zm.calls[4], { op: "feed", keys: ["a"] });
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "sends nothing without the claim, stops the pass on a lost claim or zm down, backs off a failing job",
    () =>
      Effect.gen(function* () {
        const notHolder = yield* setup({ holds: false });
        yield* settledRun("2026-11-05T10:00:00.000Z");
        yield* notHolder.pass();
        assert.lengthOf(notHolder.zm.calls, 0);

        const { zm, pass } = yield* setup();
        zm.claimLost = true;
        yield* pass();
        assert.deepEqual(ops(zm.calls), ["runs", "get"]);
        // The pass waits a minute before it tries again, not every tick.
        yield* pass();
        assert.lengthOf(zm.calls, 2);

        zm.claimLost = false;
        zm.failing = true;
        yield* TestClock.adjust("61 seconds");
        yield* pass();
        assert.deepEqual(ops(zm.calls), ["runs", "get", "runs"]);
        // This job now waits (its second failure: two minutes); its rows stay for the retry.
        yield* pass();
        assert.lengthOf(zm.calls, 3);
        zm.failing = false;
        yield* TestClock.adjust("121 seconds");
        yield* pass();
        assert.deepEqual(ops(zm.calls), ["runs", "get", "runs", "runs"]);

        zm.down = true;
        yield* settledRun("2026-11-05T12:00:00.000Z");
        yield* pass();
        assert.lengthOf(zm.calls, 5);
        yield* pass();
        assert.lengthOf(zm.calls, 5, "zm down stops the pass and waits");
        // Its wait grows while zm stays unreachable: 1, 2, 4 minutes, not one call a minute.
        for (let minute = 0; minute < 10; minute++) {
          yield* TestClock.adjust("61 seconds");
          yield* pass();
        }
        assert.isAtMost(zm.calls.length, 8);
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("a job waiting out a failure still unshares at once when its file says off", () =>
    Effect.gen(function* () {
      const { zm, pass } = yield* setup();
      yield* settledRun("2026-11-05T10:00:00.000Z");
      zm.failing = true;
      yield* pass();
      zm.unshareFails = true;
      yield* setShare("off");
      yield* pass();
      assert.deepEqual(ops(zm.calls), ["runs", "unshare"]);
      // A failed unshare waits its own minute rather than call every pass.
      yield* pass();
      assert.lengthOf(zm.calls, 2);
      zm.unshareFails = false;
      yield* TestClock.adjust("61 seconds");
      yield* pass();
      assert.deepEqual(ops(zm.calls), ["runs", "unshare", "unshare"]);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("zm refusing one block drops that patch alone; refusing the post keeps them all", () =>
    Effect.gen(function* () {
      const { zm, pass } = yield* setup();
      for (const key of ["a", "b", "c"]) {
        yield* publishBlocks({ taskId: TASK, runId: null, blocks: { [key]: block(key) } });
      }
      zm.rejectKey = "";
      yield* pass();
      yield* pass();
      assert.deepEqual(zm.calls, [{ op: "feed", keys: ["a", "b", "c"] }], "it waits");
      zm.rejectKey = "b";
      yield* TestClock.adjust("61 seconds");
      yield* pass();
      yield* pass();
      assert.deepEqual(zm.calls.slice(1), [
        { op: "feed", keys: ["a", "b", "c"] },
        { op: "feed", keys: ["a", "c"] },
      ]);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("a job whose record keeps timing out does not starve the jobs after it", () =>
    Effect.gen(function* () {
      const { zm, pass } = yield* setup();
      yield* RecordLinks.writeLink(RecordLinks.newLink("task-b", "01JRECB", "proj"));
      yield* settledRun("2026-11-05T10:00:00.000Z");
      yield* AutomationStore.queueBlocks({
        taskId: "task-b",
        runId: null,
        blocksJson: JSON.stringify({ b: block("B") }),
        at: "2026-11-05T10:00:00.000Z",
      });
      zm.slowRecord = RECORD;
      yield* pass();
      yield* TestClock.adjust("61 seconds");
      yield* pass();
      // One timeout is that job's own (it waits); the other job is served every minute and the
      // slow one is tried again each time its own wait is over.
      assert.deepEqual(ops(zm.calls), ["runs", "feed", "runs"]);
      for (let minute = 0; minute < 20; minute++) {
        yield* AutomationStore.queueBlocks({
          taskId: "task-b",
          runId: null,
          blocksJson: JSON.stringify({
            s: { ...stat(1), as_of: `2026-11-05T13:${String(minute).padStart(2, "0")}:00Z` },
          }),
          at: "2026-11-05T10:00:00.000Z",
        });
        yield* TestClock.adjust("61 seconds");
        yield* pass();
      }
      assert.equal(
        zm.calls.filter((call) => call.op === "feed").length,
        21,
        "the healthy job posts every minute",
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "a run marked after sharing came back on, that ended while it was off, stays home",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* AutomationStore.ensureTables();
        yield* TestClock.setTime(Date.parse("2026-11-05T10:00:00.000Z"));
        yield* setShare("off");
        yield* TestClock.setTime(Date.parse("2026-11-05T10:10:00.000Z"));
        yield* setShare("on");
        // Off again and back before the late rows are built: the first stretch still counts.
        yield* TestClock.setTime(Date.parse("2026-11-05T10:12:00.000Z"));
        yield* setShare("off");
        yield* TestClock.setTime(Date.parse("2026-11-05T10:14:00.000Z"));
        yield* setShare("on");
        yield* settledRun("2026-11-05T10:05:00.000Z");
        yield* settledRun("2026-11-05T10:13:00.000Z");
        yield* settledRun("2026-11-05T10:15:00.000Z");
        const rows = yield* sql<{ readonly run_id: string }>`
        SELECT run_id FROM zm_automation_pending_runs`;
        assert.deepEqual(
          rows.map((row) => row.run_id),
          [AutomationStore.runIdOf(TASK, "2026-11-05T10:15:00.000Z")],
        );
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("a refused value drops the patch that posted it, not an earlier one for the key", () =>
    Effect.gen(function* () {
      const { zm, pass } = yield* setup();
      yield* publishBlocks({
        taskId: TASK,
        runId: null,
        blocks: { a: block("ok"), x: block("x") },
      });
      yield* publishBlocks({ taskId: TASK, runId: null, blocks: { a: block("BAD") } });
      yield* pass();
      yield* pass();
      assert.deepEqual(zm.calls, [
        { op: "feed", keys: ["a", "x"] },
        { op: "feed", keys: ["a", "x"] },
      ]);
      assert.equal((zm.feed["a"] as { title: string }).title, "ok");
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("a patch queued with a private item link posts without it (zm-7amz.5.16)", () =>
    Effect.gen(function* () {
      const { zm, pass } = yield* setup();
      const item = (url: string) => ({ title: "v", url, at: "2026-11-05T12:00:00Z", kind: "link" });
      yield* AutomationStore.queueBlocks({
        taskId: TASK,
        runId: null,
        blocksJson: JSON.stringify({
          feed: {
            type: "items",
            title: "F",
            as_of: "2026-11-05T12:00:00Z",
            items: [item("https://dev-05.tail1.ts.net/a"), item("https://example.com/b?t=S")],
          },
        }),
        at: "2026-11-05T10:00:00.000Z",
      });
      yield* pass();
      assert.deepEqual((zm.feed["feed"] as { items: unknown }).items, [
        { ...item("https://example.com/b"), key: itemKeyOf("https://example.com/b?t=S") },
      ]);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("two timeouts in a row with no answer stop the pass, and it waits", () =>
    Effect.gen(function* () {
      const { zm, pass } = yield* setup();
      yield* RecordLinks.writeLink(RecordLinks.newLink("task-b", "01JRECB", "proj"));
      yield* RecordLinks.writeLink(RecordLinks.newLink("task-c", "01JRECC", "proj"));
      for (const taskId of [TASK, "task-b", "task-c"]) {
        yield* AutomationStore.queueBlocks({
          taskId,
          runId: null,
          blocksJson: JSON.stringify({ b: block("B") }),
          at: "2026-11-05T10:00:00.000Z",
        });
      }
      zm.hangs = true;
      yield* pass();
      assert.lengthOf(zm.calls, 2, "the third job is not tried");
      yield* TestClock.adjust("30 seconds");
      yield* pass();
      assert.lengthOf(zm.calls, 2);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("one slow record never holds a job that had nothing to send", () =>
    Effect.gen(function* () {
      const { zm, pass } = yield* setup();
      yield* RecordLinks.writeLink(RecordLinks.newLink("task-b", "01JRECB", "proj"));
      yield* settledRun("2026-11-05T10:00:00.000Z");
      zm.slowRecord = RECORD;
      for (let minute = 0; minute < 10; minute++) {
        yield* pass();
        yield* TestClock.adjust("61 seconds");
      }
      yield* AutomationStore.queueBlocks({
        taskId: "task-b",
        runId: null,
        blocksJson: JSON.stringify({ b: block("B") }),
        at: "2026-11-05T10:00:00.000Z",
      });
      yield* pass();
      assert.deepEqual(zm.calls.at(-1), { op: "feed", keys: ["b"] });
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("zm's own off holds runs home until zm shares again, whatever the file saves", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { zm, pass } = yield* setup();
      const pending = () =>
        sql<{ readonly run_id: string }>`SELECT run_id FROM zm_automation_pending_runs`.pipe(
          Effect.map((rows) => rows.map((row) => row.run_id)),
        );
      yield* TestClock.setTime(Date.parse("2026-11-05T10:00:00.000Z"));
      const before = yield* settledRun("2026-11-05T09:55:00.000Z");
      // zm goes off at 10:00; a run at 10:02 is queued before the home learns of it.
      zm.sharing = "off";
      zm.offAt = "2026-11-05T10:00:00Z";
      yield* settledRun("2026-11-05T10:02:00.000Z");
      // The file goes off first: its unshare answers zm's off, which still counts from 10:00.
      yield* setShare("off");
      yield* TestClock.setTime(Date.parse("2026-11-05T10:05:00.000Z"));
      yield* pass();
      // The owner turns it on and an unrelated save says on again: zm's stretch stays open.
      yield* setShare("on");
      yield* setShare("on");
      yield* settledRun("2026-11-05T10:06:00.000Z");
      assert.deepEqual(yield* pending(), []);
      yield* pass();
      // zm shares again: the run from before zm's off goes, those inside it never.
      assert.deepEqual(zm.calls, [
        { op: "unshare" },
        { op: "share" },
        { op: "runs", ids: [before] },
      ]);
      const runs = yield* sql<{ readonly run_id: string; readonly shared: string }>`
        SELECT run_id, shared FROM zm_automation_runs ORDER BY run_id`;
      assert.deepEqual(
        runs.map((run) => run.shared),
        ["queued", "off", "off"],
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("waiting rows a home in z3 mode never sends stay bounded", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* AutomationStore.ensureTables();
      // A rollback to z3 leaves the link stale: nothing forwards for it.
      yield* RecordLinks.writeLink({ ...RecordLinks.newLink(TASK, RECORD, "proj"), stale: true });
      for (let minute = 0; minute < 40; minute++) {
        yield* settledRun(`2026-11-05T10:${String(minute).padStart(2, "0")}:00.000Z`);
      }
      yield* AutomationStore.sweep();
      const [kept] = yield* sql<{ readonly n: number }>`
        SELECT COUNT(*) AS n FROM zm_automation_pending_runs`;
      assert.equal(kept?.n, 30);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});
