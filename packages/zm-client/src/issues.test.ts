import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import {
  assembleBoard,
  BOARD_ISSUE_LIMIT,
  type BoardIssueRow,
  boardIssuesSql,
  lastDates,
  localDate,
  readIssueBoard,
} from "./issues.ts";
import { ZmError } from "./schema.ts";

const row = (id: string, extra: Partial<BoardIssueRow> = {}): BoardIssueRow => ({
  id,
  title: id,
  status: "open",
  priority: null,
  assignee: null,
  updated_at: "2026-11-04T10:00:00Z",
  started_at: null,
  closed_at: null,
  parent: null,
  labels: null,
  ...extra,
});

describe("reader's day", () => {
  it("turns UTC into the reader's date and lists days oldest first", () => {
    const at = Date.parse("2026-11-05T05:00:00Z");
    assert.strictEqual(localDate(at, -480), "2026-11-04");
    assert.strictEqual(localDate(at, 60), "2026-11-05");
    assert.deepStrictEqual(lastDates("2026-11-02", 3), ["2026-10-31", "2026-11-01", "2026-11-02"]);
  });

  it("writes the offset as a signed SQLite modifier", () => {
    assert.include(boardIssuesSql(-480), "'-480 minutes'");
    assert.include(boardIssuesSql(330), "'+330 minutes'");
  });
});

describe("assembleBoard", () => {
  const project = (slug: string, issues: ReadonlyArray<BoardIssueRow>) => ({
    slug,
    issues,
    groups: [],
    days: [{ day: "2026-11-04", n: 2 }],
  });

  it("names lease holders, adds leased items bd did not list, and skips other projects", () => {
    const board = assembleBoard({
      today: "2026-11-04",
      utcOffset: -480,
      projects: [project("zm", [row("zm-1", { assignee: "", labels: "ui t3-skin" })])],
      slugById: new Map([
        ["P-ZM", "zm"],
        ["P-SENGI", "sengi"],
      ]),
      inflight: [
        { item: { id: "bd:zm-1", title: "zm-1" }, lease: { holder: "mac/1" } },
        {
          item: { id: "local:abc", title: "Provision", project: "P-ZM" },
          lease: { holder: "mac/2", claimed: "2026-11-04T09:00:00Z" },
        },
        {
          item: { id: "local:def", title: "Elsewhere", project: "P-SENGI" },
          lease: { holder: "x" },
        },
        { item: { id: "bd:zm-9", title: "Unleased", project: "P-ZM" } },
      ],
    });
    assert.deepStrictEqual(
      board.issues.map((issue) => [issue.id, issue.holder, issue.status]),
      [
        ["zm-1", "mac/1", "open"],
        ["local:abc", "mac/2", "in_progress"],
      ],
    );
    assert.deepStrictEqual(board.issues[0]?.labels, ["ui", "t3-skin"]);
    assert.strictEqual(board.closed.length, 30);
    assert.strictEqual(board.closed.at(-1), 2);
    assert.isFalse(board.truncated);
  });

  it("sums closures per day across projects and flags a project past the limit", () => {
    const many = Array.from({ length: BOARD_ISSUE_LIMIT + 1 }, (_, index) => row(`oc-${index}`));
    const board = assembleBoard({
      today: "2026-11-04",
      utcOffset: -480,
      projects: [project("harbor", many), project("zm", [])],
      slugById: new Map(),
      inflight: [],
    });
    assert.strictEqual(board.closed.at(-1), 4);
    assert.strictEqual(board.issues.length, BOARD_ISSUE_LIMIT);
    assert.isTrue(board.truncated);
  });
});

describe("readIssueBoard", () => {
  it.effect("keeps the board when one project or zm inflight fails", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-05T05:00:00Z"));
      const board = yield* readIssueBoard(
        { utcOffset: -480 },
        {
          projects: Effect.succeed([
            { id: "A", slug: "zm" },
            { id: "B", slug: "legacy" },
          ]),
          inflight: Effect.fail(new ZmError({ reason: "command_failed", message: "down" })),
          sql: (slug, sql) =>
            slug === "legacy"
              ? Effect.fail(new ZmError({ reason: "command_failed", message: "no issues" }))
              : Effect.succeed(sql.includes("FROM issues i") ? [row("zm-1")] : []),
        },
      );
      assert.strictEqual(board.today, "2026-11-04");
      assert.deepStrictEqual(
        board.issues.map((issue) => [issue.id, issue.project]),
        [["zm-1", "zm"]],
      );
    }),
  );
});
