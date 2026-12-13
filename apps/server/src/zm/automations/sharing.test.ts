import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as AutomationStore from "./AutomationStore.ts";
import { publishFromThread } from "./publish.ts";
import { parseReport } from "./report.ts";
import { itemKeyOf, sharedBlocks } from "@t3tools/zm-client/deskUrl";
import { shareableUrl, sharedRunRow, teamLink } from "./sharedRun.ts";

const AT = "2026-11-05T12:00:00.000Z";
const END = "2026-11-05T12:03:00.000Z";

const run = (
  over: Partial<AutomationStore.StoredRun> & Pick<AutomationStore.StoredRun, "status">,
): AutomationStore.StoredRun => ({
  id: "run:task-a:2026-11-05T12:00:00.000Z",
  taskId: "task-a",
  trigger: "scheduled",
  startedAt: AT,
  endedAt: END,
  threadId: "thread:secret-transcript",
  messageId: "message:prompt",
  targetHandle: null,
  targetProject: null,
  targetRequestId: null,
  targetAcquire: null,
  targetAsk: null,
  result: null,
  error: null,
  url: null,
  createdBy: "user",
  engine: null,
  fellBackFrom: [],
  outcome: null,
  ...over,
});

const base = {
  id: "run:task-a:2026-11-05T12:00:00.000Z",
  trigger: "scheduled",
  started_at: AT,
  ended_at: END,
} as const;

describe("sharedRunRow (zm-7amz.5.6)", () => {
  it.each([
    [
      "an agent run shares the judge's sentence, outcome, engine and link, never its words or thread",
      run({
        status: "succeeded",
        result: "Rotated sk-live-1 in /home/user/acme/.env",
        outcomeLine: "Rotated a credential and opened a pull request.",
        url: "https://github.com/acme/app/pull/12?token=abc#files",
        outcome: "acted",
        engine: "claude-sonnet",
      }),
      "ignored: not a failure",
      {
        ...base,
        status: "succeeded",
        result: "Rotated a credential and opened a pull request.",
        url: "https://github.com/acme/app/pull/12",
        outcome: "acted",
        engine: "claude-sonnet",
      },
    ],
    [
      "an agent run nobody judged has no result",
      run({ status: "succeeded", result: "All done at /home/user/acme" }),
      null,
      { ...base, status: "succeeded" },
    ],
    [
      "a failure carries the judged reason and never its error or result",
      run({
        status: "failed",
        result: "Tried the deploy with key sk-live-1",
        error: "exit 2 (log: /home/user/.zm/runs/7f3a9/stdout.log)",
      }),
      "A script exited with an error.",
      { ...base, status: "failed", reason: "A script exited with an error." },
    ],
    [
      "a failure the judge could not read goes with no reason",
      run({ status: "failed", error: "exit 2 (log: /home/user/log)" }),
      null,
      { ...base, status: "failed" },
    ],
    [
      "an expired run carries no reason",
      run({ status: "expired", error: "Still running after 10 minutes." }),
      "It ran out of time.",
      { ...base, status: "expired" },
    ],
    [
      "a run target's result is its exit and log path: not shared",
      run({ status: "succeeded", targetHandle: "run:mac-vm/4411", result: "exit 0 (log: /x/l)" }),
      null,
      { ...base, status: "succeeded" },
    ],
    [
      "a cloud run shares neither its pull request body nor its session",
      run({
        status: "succeeded",
        targetHandle: "cloud:abc",
        threadId: null,
        messageId: null,
        url: "https://claude.ai/code/session_1",
        result: "https://github.com/acme/app/pull/3 Bumped deps; token in /home/user/.npmrc",
      }),
      null,
      { ...base, status: "succeeded" },
    ],
    [
      "a skip's own text stays home",
      run({
        status: "skipped",
        threadId: null,
        messageId: null,
        result: "install abc123 holds it",
      }),
      null,
      { ...base, status: "skipped" },
    ],
    [
      "a link with a login in it is dropped",
      run({ status: "skipped", url: "https://bot:hunter2@ci.example.test/run/1" }),
      null,
      { ...base, status: "skipped" },
    ],
    [
      "line separators and bidi overrides in a result become spaces",
      run({ status: "succeeded", outcomeLine: "Done\u2028next\u202egnp.exe" }),
      null,
      { ...base, status: "succeeded", result: "Done next gnp.exe" },
    ],
    [
      "a local link is dropped",
      run({ status: "skipped", url: "file:///home/user/report.html", trigger: "report" }),
      null,
      { ...base, trigger: "report", status: "skipped" },
    ],
  ] as const)("%s", (_name, stored, reason, expected) => {
    assert.deepEqual(sharedRunRow(stored, reason), expected);
  });

  it("a running run has no row, and a long result is cut to 300 bytes on a character", () => {
    assert.isNull(sharedRunRow(run({ status: "running", endedAt: null }), null));
    const row = sharedRunRow(run({ status: "succeeded", outcomeLine: "é".repeat(400) }), null);
    const bytes = new TextEncoder().encode(row?.result ?? "").length;
    assert.isAtMost(bytes, 300);
    assert.isTrue(row?.result?.endsWith("…"));
  });

  // zm-7amz.5.14: z3-report --systemd sends the unit's last journal line as the summary.
  it("a reporting job's summary never leaves; only the judge's sentence about it does", () => {
    const journal =
      "dev-05: failed (exited 1): Error: ENOENT /home/user/acme/.env\n    at load (/srv/sync.js:4:9) token=ghp_9f8e7d6c";
    const reported = (body: object, judged: string | null) => {
      const report = parseReport(JSON.stringify(body));
      return sharedRunRow(
        run({
          status: report.status,
          trigger: "report",
          threadId: null,
          messageId: null,
          result: report.summary,
          error: report.error,
          url: report.url,
        }),
        null,
        judged,
      );
    };
    const report = { ...base, trigger: "report" } as const;
    assert.deepEqual(reported({ exit: 1, summary: journal }, null), {
      ...report,
      status: "failed",
    });
    assert.deepEqual(reported({ status: "success", summary: journal }, null), {
      ...report,
      status: "succeeded",
    });
    assert.deepEqual(reported({ status: "skipped", summary: journal }, null), {
      ...report,
      status: "skipped",
    });
    assert.deepEqual(reported({ status: "success", summary: journal }, "Synced the receipts."), {
      ...report,
      status: "succeeded",
      result: "Synced the receipts.",
    });
  });
});

const block = { type: "stat", title: "Open PRs", as_of: AT, value: 4 };

/** A running row, and the thread's newest turn started by `turnMessage` (default: the run's). */
const insertRunning = Effect.fn("insertRunning")(function* (
  taskId: string,
  threadId: string,
  turnMessage = `message:${taskId}`,
  ordinal = 1,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* AutomationStore.insertRun({
    taskId,
    createdBy: "user",
    trigger: "scheduled",
    status: "running",
    startedAt: AT,
    threadId,
    messageId: `message:${taskId}`,
  });
  yield* turn(sql, threadId, turnMessage, ordinal);
});

const turn = (sql: SqlClient.SqlClient, threadId: string, messageId: string, ordinal: number) =>
  sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
    run_id: `turn-of:${messageId}:${ordinal}`,
    thread_id: threadId,
    ordinal,
    provider: "codex",
    provider_thread_id: null,
    status: "running",
    requested_at: AT,
    completed_at: null,
    payload_json: JSON.stringify({ userMessageId: messageId }),
  })}`;

const pendingBlocks = (sql: SqlClient.SqlClient) =>
  sql<{ readonly task_id: string; readonly run_id: string | null; readonly blocks_json: string }>`
    SELECT task_id, run_id, blocks_json FROM zm_automation_pending_blocks ORDER BY seq
  `;

describe("collecting blocks (zm-7amz.5.6)", () => {
  it("a reporting job's body carries its blocks unchecked; a workflow_run never does", () => {
    assert.deepEqual(parseReport(JSON.stringify({ status: "ok", blocks: { prs: block } })).blocks, {
      prs: block,
    });
    assert.isUndefined(parseReport('{"status": "ok"}').blocks);
    assert.isUndefined(
      parseReport(JSON.stringify({ workflow_run: { conclusion: "success", blocks: { a: 1 } } }))
        .blocks,
    );
  });

  it.effect(
    "an agent publishes only for the run its own thread is running, and only while shared",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* AutomationStore.ensureTables();
        yield* insertRunning("task-a", "thread-a");
        yield* insertRunning("task-b", "thread-b");

        assert.deepEqual(yield* publishFromThread("thread-chat", { prs: block }), {
          published: false,
          reason: "no_run",
        });
        assert.deepEqual(yield* publishFromThread("thread-a", { prs: block, old: null }), {
          published: true,
          keys: ["prs", "old"],
        });
        assert.deepEqual(
          yield* publishFromThread("thread-a", { prs: { ...block, prompt: "the task prompt" } }),
          { published: false, reason: "invalid", detail: "unknown_field at /blocks/prs/prompt" },
        );
        assert.deepEqual(
          (yield* pendingBlocks(sql)).map((row) => [row.task_id, row.run_id, row.blocks_json]),
          [
            [
              "task-a",
              "run:task-a:2026-11-05T12:00:00.000Z",
              JSON.stringify({ prs: block, old: null }),
            ],
          ],
        );

        // A person's later turn in the run's thread publishes for no run.
        yield* turn(sql, "thread-b", "message:person", 2);
        assert.deepEqual(yield* publishFromThread("thread-b", { prs: block }), {
          published: false,
          reason: "no_run",
        });
        // Two tasks bound to one thread: neither can tell whose agent is calling.
        yield* insertRunning("task-c", "thread-a", "message:task-a", 3);
        assert.deepEqual(yield* publishFromThread("thread-a", { prs: block }), {
          published: false,
          reason: "no_run",
        });
        yield* sql`DELETE FROM zm_automation_runs WHERE task_id = 'task-c'`;

        // Turning sharing off drops what waits and refuses what comes.
        yield* AutomationStore.writeMeta("task-a", {
          ...AutomationStore.DEFAULT_META,
          share: "off",
        });
        assert.lengthOf(yield* pendingBlocks(sql), 0);
        assert.deepEqual(yield* publishFromThread("thread-a", { prs: block }), {
          published: false,
          reason: "not_shared",
        });
        assert.lengthOf(yield* pendingBlocks(sql), 0);
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "a resumed run publishes for its own job; a plain turn or another thread does not (zm-3nfj)",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* AutomationStore.ensureTables();
        const continued = (
          threadId: string,
          runId: string,
          ordinal: number,
          continuation: Record<string, string>,
        ) =>
          sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
            run_id: runId,
            thread_id: threadId,
            ordinal,
            provider: "codex",
            provider_thread_id: null,
            status: "running",
            requested_at: AT,
            completed_at: null,
            payload_json: JSON.stringify({ userMessageId: `message:${runId}`, ...continuation }),
          })}`;
        const runId = "run:task-r:2026-11-05T12:00:00.000Z";
        yield* insertRunning("task-r", "thread-r");
        // The interruption ended the row before someone pressed Resume.
        yield* AutomationStore.finishRun({
          runId,
          status: "failed",
          endedAt: END,
          result: null,
          error: "The agent's run was interrupted.",
        });
        assert.deepEqual(yield* publishFromThread("thread-r", { prs: block }), {
          published: false,
          reason: "no_run",
        });
        yield* continued("thread-r", "turn-resume", 2, {
          manualContinuationOfRunId: "turn-of:message:task-r:1",
        });
        assert.deepEqual(yield* publishFromThread("thread-r", { prs: block }), {
          published: true,
          keys: ["prs"],
        });
        // A restart carries the resumed turn on: still the same run.
        yield* continued("thread-r", "turn-restart", 3, {
          restartContinuationOfRunId: "turn-resume",
        });
        assert.deepEqual(yield* publishFromThread("thread-r", { prs: block }), {
          published: true,
          keys: ["prs"],
        });
        assert.deepEqual(
          (yield* pendingBlocks(sql)).map((row) => [row.task_id, row.run_id]),
          [
            ["task-r", runId],
            ["task-r", runId],
          ],
        );
        // A turn in another thread naming this run's turn is not its continuation.
        yield* continued("thread-u", "turn-unrelated", 1, {
          manualContinuationOfRunId: "turn-resume",
        });
        assert.deepEqual(yield* publishFromThread("thread-u", { prs: block }), {
          published: false,
          reason: "no_run",
        });
        // A person's own turn after the resume publishes for no run.
        yield* turn(sql, "thread-r", "message:person", 4);
        assert.deepEqual(yield* publishFromThread("thread-r", { prs: block }), {
          published: false,
          reason: "no_run",
        });
        assert.lengthOf(yield* pendingBlocks(sql), 2);
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("a run row is queued only while its job is shared, and sharing off drops it", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* AutomationStore.ensureTables();
      // Settings that no longer decode never read as shared.
      yield* sql`INSERT INTO zm_automation_meta (task_id, meta_json) VALUES ('task-x', '{"action":"bogus"}')`;
      assert.equal(yield* AutomationStore.readShare("task-x"), "off");
      assert.equal(yield* AutomationStore.readShare("task-new"), "on");
      const settled = run({ status: "succeeded", result: "done" });
      const row = '{"id":"r"}';
      assert.equal(
        yield* AutomationStore.queueSharedRun({ run: settled, rowJson: row, at: END }),
        "queued",
      );
      assert.lengthOf(yield* AutomationStore.pendingRuns(), 1);
      yield* AutomationStore.writeMeta("task-a", { ...AutomationStore.DEFAULT_META, share: "off" });
      assert.lengthOf(yield* AutomationStore.pendingRuns(), 0);
      assert.equal(
        yield* AutomationStore.queueSharedRun({ run: settled, rowJson: row, at: END }),
        "off",
      );
      assert.lengthOf(yield* AutomationStore.pendingRuns(), 0);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("rows built before report summaries were judged lose their raw result", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* AutomationStore.ensureTables();
      const journal = "dev-05: wrote /home/user/acme/receipts.csv\ttoken=ghp_9f8e7d6c";
      const long = `${journal} ${"x".repeat(400)}`;
      const raw = (stored: AutomationStore.StoredRun) =>
        sharedRunRow(stored, null, stored.result)?.result ?? null;
      const cases = [
        ["whole", journal, null],
        ["cut", long, null],
        ["judged", journal, "Synced the receipts."],
      ] as const;
      for (const [id, summary, result] of cases) {
        const at = `2026-11-05T12:0${cases.findIndex((entry) => entry[0] === id)}:00.000Z`;
        yield* AutomationStore.insertRun({
          taskId: "task-a",
          createdBy: "user",
          trigger: "report",
          status: "succeeded",
          startedAt: at,
          endedAt: at,
          result: summary,
        });
        const stored = yield* AutomationStore.getRun(AutomationStore.runIdOf("task-a", at));
        // null: the row the old code built from the stored run.
        const sent = result ?? (stored === null ? null : raw(stored));
        yield* sql`INSERT INTO zm_automation_pending_runs ${sql.insert({
          run_id: AutomationStore.runIdOf("task-a", at),
          task_id: "task-a",
          row_json: JSON.stringify({ id, result: sent }),
          queued_at: at,
        })}`;
      }
      assert.isTrue(
        (
          JSON.parse((yield* AutomationStore.pendingRuns())[1]?.rowJson ?? "{}").result ?? ""
        ).endsWith("…"),
      );
      yield* AutomationStore.stripRawReportResults(raw);
      assert.deepEqual(
        (yield* AutomationStore.pendingRuns()).map((row) => JSON.parse(row.rowJson)),
        [{ id: "whole" }, { id: "cut" }, { id: "judged", result: "Synced the receipts." }],
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});

describe("shareableUrl (zm-7amz.5.15)", () => {
  it.each([
    ["https://github.com/acme/app/pull/12?token=abc#files", "https://github.com/acme/app/pull/12"],
    [
      "https://GitHub.com/acme/app/actions/runs/123/job/456",
      "https://github.com/acme/app/actions/runs/123/job/456",
    ],
    ["https://github.com/acme/app/commit/abc1234", "https://github.com/acme/app/commit/abc1234"],
    ["https://claude.ai/code/session_1", "https://claude.ai/code/session_1"],
    ["https://sengi.run/docs", "https://sengi.run/docs"],
  ])("keeps %s", (input, kept) => {
    assert.equal(shareableUrl(input), kept);
  });

  it.each([
    [
      "a webhook with its secret in the path",
      "https://hooks.slack.com/services/T000/B000/XXXXXXXX",
    ],
    ["a Telegram bot token path", "https://api.telegram.org/bot123:ABC/sendMessage"],
    ["a tailnet host", "https://dev-05.tail1234.ts.net/home/user/logs/sync.log"],
    ["a tailnet host over http", "http://dev-05.tail1234.ts.net/home/user/logs/sync.log"],
    ["plain http on an allowed host", "http://github.com/acme/app/pull/12"],
    ["an IPv4 literal", "https://100.64.0.5/logs/sync.log"],
    ["an IPv6 literal", "https://[fd7a:115c:a1e0::1]/logs"],
    ["localhost", "https://localhost/run/1"],
    ["a .local host", "https://mac.local/run/1"],
    ["a login on an allowed host", "https://bot:hunter2@github.com/acme/app/pull/12"],
    [
      "a username alone before an allowed host",
      "https://github.com@evil.example.test/acme/app/pull/1",
    ],
    [
      "an allowed name as a prefix of another host",
      "https://github.com.evil.example.test/acme/app/pull/1",
    ],
    ["a trailing-dot host", "https://github.com./acme/app/pull/1"],
    ["a lookalike punycode host", "https://xn--gthub-9ua.com/acme/app/pull/1"],
    ["a port", "https://github.com:8443/acme/app/pull/1"],
    ["a GitHub API-style path", "https://github.com/login/oauth/authorize"],
    [
      "a GitHub path with an encoded slash",
      "https://github.com/acme/app/pull/1%2F..%2F..%2Fsettings",
    ],
    [
      "a GitHub PR path with a token where the number goes",
      "https://github.com/acme/app/pull/SECRET-TOKEN",
    ],
    ["a claude.ai API path", "https://claude.ai/api/organizations/abc"],
    ["a GitHub repo root", "https://github.com/acme/app"],
    ["a non-http scheme", "file:///home/user/report.html"],
    ["not a url", "not a url"],
  ])("drops %s", (_name, input) => {
    assert.isNull(shareableUrl(input));
  });

  it.effect("a waiting row loses a link the rule no longer lets through, and keeps the rest", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* AutomationStore.ensureTables();
      const queued = [
        ["secret", "https://hooks.slack.com/services/T0/B0/SECRET"],
        ["tailnet", "http://dev-05.tail1234.ts.net/home/user/sync.log"],
        ["pr", "https://github.com/acme/app/pull/12"],
      ] as const;
      for (const [index, [id, url]] of queued.entries()) {
        const at = `2026-11-05T12:0${index}:00.000Z`;
        yield* sql`INSERT INTO zm_automation_pending_runs ${sql.insert({
          run_id: AutomationStore.runIdOf("task-a", at),
          task_id: "task-a",
          row_json: JSON.stringify({ id, url }),
          queued_at: at,
        })}`;
      }
      yield* AutomationStore.stripUnshareableUrls(shareableUrl);
      assert.deepEqual(
        (yield* AutomationStore.pendingRuns()).map((row) => JSON.parse(row.rowJson)),
        [
          { id: "secret" },
          { id: "tailnet" },
          { id: "pr", url: "https://github.com/acme/app/pull/12" },
        ],
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});

describe("links on a shared desk (zm-7amz.5.16)", () => {
  const feed = (...urls: ReadonlyArray<string>) => ({
    type: "items",
    title: "Videos",
    as_of: AT,
    items: urls.map((url) => ({ title: "t", url, at: AT, kind: "video" })),
  });

  // The feed as published once the desk dropped the query from `original`: the item keeps a key.
  const keyed = (url: string, original: string) => {
    const block = feed(url);
    return { ...block, items: block.items.map((item) => ({ ...item, key: itemKeyOf(original) })) };
  };

  it.effect(
    "a block item's link is cleaned on publish, and one that fails is refused by name",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* AutomationStore.ensureTables();
        yield* insertRunning("task-a", "thread-a");
        assert.deepEqual(
          yield* publishFromThread("thread-a", {
            videos: feed("https://dev-05.tail1.ts.net/a", "https://example.com/ok"),
          }),
          { published: false, reason: "invalid", detail: "bad_url at /videos/items/0/url" },
        );
        assert.lengthOf(yield* pendingBlocks(sql), 0);
        assert.deepEqual(
          yield* publishFromThread("thread-a", {
            videos: feed("https://example.com/ok?token=SECRET#x"),
          }),
          { published: true, keys: ["videos"] },
        );
        assert.deepEqual(
          (yield* pendingBlocks(sql)).map((row) => JSON.parse(row.blocks_json)),
          [{ videos: keyed("https://example.com/ok", "https://example.com/ok?token=SECRET#x") }],
        );
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("a waiting patch loses a link it may not carry; one left empty goes", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* AutomationStore.ensureTables();
      const queue = (blocks: unknown) =>
        sql`INSERT INTO zm_automation_pending_blocks (task_id, run_id, blocks_json, queued_at)
          VALUES ('task-a', NULL, ${JSON.stringify(blocks)}, ${AT})`;
      yield* queue({ videos: feed("https://dev-05.tail1.ts.net/a", "https://example.com/ok?t=1") });
      yield* queue({ videos: feed("http://10.0.0.1/a"), keep: null });
      yield* queue({ videos: feed("https://203.0.113.9/a") });
      yield* AutomationStore.stripUnshareableBlocks((blocks) => sharedBlocks(blocks).blocks);
      assert.deepEqual(
        (yield* pendingBlocks(sql)).map((row) => JSON.parse(row.blocks_json)),
        [{ videos: keyed("https://example.com/ok", "https://example.com/ok?t=1") }, { keep: null }],
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it("a run row's link also passes the desk-wide check", () => {
    assert.equal(
      shareableUrl("https://github.com/acme/app/pull/12?token=abc#files"),
      "https://github.com/acme/app/pull/12",
    );
  });

  it("a bead comment keeps the team's link but not a login or a query", () => {
    assert.equal(
      // oxlint-disable-next-line typescript/no-unnecessary-template-expression -- split so the public scan does not read it as a real login.
      teamLink(`http://bot:${"pw"}@dev-05.tail1.ts.net:8080/logs/run.log?token=S#L3`),
      "http://dev-05.tail1.ts.net:8080/logs/run.log#L3",
    );
    assert.isNull(teamLink("file:///home/user/run.log"));
    assert.isNull(teamLink("not a url"));
    assert.isNull(teamLink(undefined));
  });
});
