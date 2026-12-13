import type { ZmBoardGroup, ZmBoardIssue } from "@t3tools/zm-client/schema";
import { describe, expect, it } from "vite-plus/test";

import {
  boardSections,
  byWork,
  closureSeries,
  foldedRows,
  isFolded,
  type IssueLens,
  type IssueSort,
  lensCounts,
  localDay,
  parseIssueQuery,
  progressParts,
  sectionHeadings,
  toggleToken,
  withProject,
  workSections,
} from "./zmIssueBoard.logic";

const TODAY = "2026-11-04";
// Pacific: 2026-11-05T05:00Z is the evening of the 4th.
const OFFSET = -480;

const issue = (id: string, extra: Partial<ZmBoardIssue> = {}): ZmBoardIssue => ({
  id,
  title: id,
  status: "open",
  project: "zm",
  updated_at: "2026-11-04T18:00:00Z",
  ...extra,
});

const group = (id: string, extra: Partial<ZmBoardGroup> = {}): ZmBoardGroup => ({
  id,
  title: id,
  status: "open",
  project: "zm",
  total: 4,
  done: 1,
  month: 1,
  week: 1,
  today: 0,
  active_at: "2026-11-04T18:00:00Z",
  ...extra,
});

describe("parseIssueQuery", () => {
  it("reads tokens and leaves the rest as words", () => {
    expect(parseIssueQuery("#UI @mac p1 p0 is:review in:zm in:nope skin", ["zm"])).toEqual({
      words: ["in:nope", "skin"],
      labels: ["ui"],
      holders: ["mac"],
      priorities: [1, 0],
      statuses: ["in_review"],
      project: "zm",
    });
  });

  it("toggles tokens and replaces the project", () => {
    expect(toggleToken("p1 #ui", "#ui")).toBe("p1");
    expect(toggleToken("p1", "#ui")).toBe("p1 #ui");
    expect(withProject("in:zm p1", "harbor")).toBe("p1 in:harbor");
    expect(withProject("in:zm p1", undefined)).toBe("p1");
  });
});

describe("boardSections", () => {
  const sections = (
    issues: ReadonlyArray<ZmBoardIssue>,
    groups: ReadonlyArray<ZmBoardGroup>,
    options: { query?: string; lens?: IssueLens | null; sort?: IssueSort } = {},
  ) =>
    boardSections({
      issues,
      groups,
      filter: parseIssueQuery(options.query ?? "", ["zm", "harbor"]),
      lens: options.lens ?? null,
      sort: options.sort ?? "recent",
      today: TODAY,
      utcOffset: OFFSET,
    }).map((section) => {
      const rows = section.rows.map((row) => row.id);
      if (section.finished) return [`finished:${section.project ?? ""}`, section.key, rows];
      return section.project === undefined
        ? [section.key, rows]
        : [section.project, section.key, rows];
    });

  const issues = [
    issue("zm-1.1", { parent: "zm-1", status: "in_progress", updated_at: "2026-11-04T20:00:00Z" }),
    issue("zm-1.2", {
      parent: "zm-1",
      status: "closed",
      closed_at: "2026-11-05T05:00:00Z",
      priority: 0,
    }),
    issue("zm-2.1", { parent: "zm-2", status: "blocked", priority: 1, labels: ["ui"] }),
    issue("zm-9", { parent: "gone", updated_at: "2026-11-01T00:00:00Z" }),
  ];
  const groups = [
    group("zm-1"),
    group("zm-2", { priority: 1 }),
    group("zm-3", { active_at: "2026-10-20T00:00:00Z" }),
  ];

  it("groups children under their parent, newest work first, idle groups too", () => {
    expect(sections(issues, groups)).toEqual([
      ["zm-1", ["zm-1.2", "zm-1.1"]],
      ["zm-2", ["zm-2.1"]],
      ["other:", ["zm-9"]],
      ["zm-3", []],
    ]);
  });

  it("drops groups with nothing matching once anything narrows", () => {
    expect(sections(issues, groups, { lens: "done" })).toEqual([["zm-1", ["zm-1.2"]]]);
    expect(sections(issues, groups, { query: "#ui" })).toEqual([["zm-2", ["zm-2.1"]]]);
  });

  it("keeps a group whose own title matches, with its children", () => {
    expect(sections(issues, groups, { query: "zm-3" })).toEqual([["zm-3", []]]);
    expect(sections(issues, groups, { query: "zm-1" })).toEqual([["zm-1", ["zm-1.2", "zm-1.1"]]]);
    // A filter never folds or sinks a section: an epic found by id, or only closed rows, stays live.
    expect(sections(issues, groups, { query: "zm-3", sort: "work" })).toEqual([["zm-3", []]]);
    expect(sections(issues, groups, { query: "is:closed", sort: "work" })).toEqual([
      ["zm-1", ["zm-1.2"]],
    ]);
  });

  it("sorts by working order with finished groups last, by priority, and by longest untouched", () => {
    const finished = issue("zm-4.1", {
      parent: "zm-4",
      status: "closed",
      closed_at: "2026-11-05T06:00:00Z",
    });
    // An epic in review ranks with the other in-review rows even when all its children closed.
    const reviewed = issue("zm-8.1", {
      parent: "zm-8",
      status: "closed",
      closed_at: "2026-11-05T06:30:00Z",
    });
    expect(
      sections(
        [...issues, finished, reviewed],
        [
          ...groups,
          group("zm-4"),
          group("zm-5", { done: 4, active_at: "2026-11-04T19:00:00Z" }),
          // Equal rank: the key breaks the tie. An epic in progress is never buried.
          group("zm-7"),
          group("zm-6"),
          group("zm-8", { status: "in_review", total: 0, done: 0 }),
        ],
        { sort: "work" },
      ),
    ).toEqual([
      ["zm-1", ["zm-1.1", "zm-1.2"]],
      ["zm-8", ["zm-8.1"]],
      ["zm-2", ["zm-2.1"]],
      ["other:", ["zm-9"]],
      ["finished:", "zm-6", []],
      ["finished:", "zm-7", []],
      ["finished:", "zm-3", []],
      ["finished:", "zm-4", ["zm-4.1"]],
      ["finished:", "zm-5", []],
    ]);
    expect(sections(issues, groups, { sort: "priority" })).toEqual([
      ["zm-1", ["zm-1.2", "zm-1.1"]],
      ["zm-2", ["zm-2.1"]],
      ["other:", ["zm-9"]],
      ["zm-3", []],
    ]);
    expect(sections(issues, groups, { sort: "waiting" })[0]).toEqual(["other:", ["zm-9"]]);
    expect(sections(issues, groups, { sort: "waiting" }).find(([key]) => key === "zm-1")).toEqual([
      "zm-1",
      ["zm-1.1", "zm-1.2"],
    ]);
  });

  it("splits sections by project, the project with the most pressing work first", () => {
    const harbor = [
      issue("hb-3", { project: "harbor", status: "in_progress" }),
      issue("hb-1", { project: "harbor", status: "in_progress" }),
      issue("hb-2", { project: "harbor", parent: "hb-0", status: "in_review" }),
    ];
    const dock = issue("dk-1", {
      project: "dock",
      status: "closed",
      closed_at: "2026-11-04T19:00:00Z",
    });
    expect(
      sections([...issues, ...harbor, dock], [...groups, group("hb-0", { project: "harbor" })], {
        sort: "work",
      }),
    ).toEqual([
      ["zm", "zm-1", ["zm-1.1", "zm-1.2"]],
      ["zm", "zm-2", ["zm-2.1"]],
      ["zm", "other:zm", ["zm-9"]],
      ["harbor", "other:harbor", ["hb-1", "hb-3"]],
      ["harbor", "hb-0", ["hb-2"]],
      ["finished:zm", "zm-3", []],
      ["finished:dock", "other:dock", ["dk-1"]],
    ]);
    const split = boardSections({
      issues: [...issues, ...harbor, dock],
      groups: [...groups, group("hb-0", { project: "harbor" })],
      filter: parseIssueQuery("", ["zm", "harbor"]),
      lens: null,
      sort: "work",
      today: TODAY,
      utcOffset: OFFSET,
    });
    // One heading per run of a project, one for everything finished; finished folds by its own key.
    expect(sectionHeadings(split)).toEqual([
      "zm",
      undefined,
      undefined,
      "harbor",
      undefined,
      "Finished or idle",
      undefined,
    ]);
    const finished = split.filter((section) => section.finished);
    expect(finished.map((section) => section.foldKey)).toEqual([
      "finished:zm-3",
      "finished:other:dock",
    ]);
    expect(finished.map((section) => isFolded(section, new Set()))).toEqual([true, true]);
    // Opening a finished section does not collapse it once it goes live, and the reverse.
    expect(isFolded(finished[0]!, new Set(["finished:zm-3"]))).toBe(false);
    const live = split[0]!;
    expect(isFolded(live, new Set(["finished:zm-3", live.foldKey]))).toBe(true);
    expect(isFolded(live, new Set(["finished:zm-3"]))).toBe(false);
    expect(sections([...issues, ...harbor], [], { sort: "work", query: "in:harbor" })).toEqual([
      ["other:harbor", ["hb-1", "hb-3", "hb-2"]],
    ]);
    // Narrowed to a project with no epics, the Other bucket draws no fold line, so it stays open.
    const narrowed = boardSections({
      issues: harbor,
      groups: [],
      filter: parseIssueQuery("in:harbor", ["zm", "harbor"]),
      lens: null,
      sort: "work",
      today: TODAY,
      utcOffset: OFFSET,
    })[0]!;
    expect(narrowed.foldable).toBe(false);
    expect(isFolded(narrowed, new Set(["other:harbor"]))).toBe(false);
    expect(
      isFolded(
        split.find((section) => section.key === "other:zm")!,
        new Set(["other:zm"]),
      ),
    ).toBe(true);
  });
});

describe("folding", () => {
  it("folds closed rows under +N more while anything is open", () => {
    const closed = Array.from({ length: 6 }, (_, index) =>
      issue(`zm-c${index}`, { status: "closed", closed_at: "2026-11-04T19:00:00Z" }),
    );
    const open = [issue("zm-o1", { status: "in_progress" }), issue("zm-o2")];
    expect(foldedRows([...closed, ...open], 5).map((row) => row.id)).toEqual(["zm-o1", "zm-o2"]);
    expect(foldedRows(closed, 5)).toHaveLength(5);
  });
});

describe("lensCounts", () => {
  it("counts each slice of today under the filter, by the reader's day", () => {
    const counts = lensCounts({
      issues: [
        issue("a", { status: "closed", closed_at: "2026-11-05T05:00:00Z" }),
        // The 4th in UTC, the 3rd in Pacific.
        issue("b", { status: "closed", closed_at: "2026-11-04T07:00:00Z" }),
        issue("c", { status: "in_review", started_at: "2026-11-04T17:00:00Z" }),
        issue("d", { status: "blocked", project: "harbor" }),
      ],
      ready: [issue("e"), issue("f", { project: "harbor" })],
      filter: parseIssueQuery("in:zm", ["zm", "harbor"]),
      today: TODAY,
      utcOffset: OFFSET,
    });
    expect(counts).toEqual({ done: 1, started: 1, flight: 1, blocked: 0, next: 1 });
  });
});

describe("progress", () => {
  it("splits done children into earlier, 30 days, 7 days and today", () => {
    expect(progressParts({ total: 20, done: 12, month: 9, week: 5, today: 3 })).toEqual({
      earlier: 3,
      month: 4,
      week: 2,
      today: 3,
      open: 8,
    });
  });

  it("counts closures per reader's day and sums the windows", () => {
    const series = closureSeries(
      [
        { status: "closed", closed_at: "2026-11-05T05:00:00Z" },
        { status: "closed", closed_at: "2026-11-01T12:00:00Z" },
        { status: "closed", closed_at: "2026-09-01T12:00:00Z" },
        { status: "open", closed_at: "2026-11-05T05:00:00Z" },
      ],
      TODAY,
      OFFSET,
    );
    expect(series.perDay).toHaveLength(30);
    expect(series.dates.at(-1)).toBe(TODAY);
    expect([series.today, series.week, series.month]).toEqual([1, 2, 2]);
    expect(localDay("2026-11-05T05:00:00Z", OFFSET)).toBe(TODAY);
  });

  it("orders children active first and the newest closures before older ones", () => {
    const children = [
      { id: "a", status: "closed", closed_at: "2026-11-01T00:00:00Z" },
      { id: "b", status: "open", priority: 2 },
      { id: "c", status: "closed", closed_at: "2026-11-03T00:00:00Z" },
      { id: "d", status: "in_progress" },
      { id: "e", status: "open", priority: 0 },
    ];
    expect([...children].sort(byWork).map((child) => child.id)).toEqual(["d", "e", "b", "c", "a"]);
  });
});

describe("workSections", () => {
  const sections = (issues: ReadonlyArray<ZmBoardIssue>, query = "") =>
    workSections({
      issues,
      reader: ["ivo"],
      filter: parseIssueQuery(query, ["zm"]),
      today: TODAY,
      utcOffset: OFFSET,
    });
  const ids = (rows: ReadonlyArray<ZmBoardIssue>) => rows.map((row) => row.id);

  it("puts each issue in one section, work labelled for the reader first", () => {
    const result = sections([
      issue("mine", { labels: ["Owner:Ivo"], status: "blocked" }),
      issue("ask", { labels: ["ask:owner"] }),
      issue("beas", { labels: ["owner:bea"], status: "in_progress" }),
      issue("stuck", { status: "blocked" }),
      issue("review", { status: "in_review" }),
      issue("done", { status: "closed", closed_at: "2026-11-05T05:00:00Z" }),
      issue("yesterday", { status: "closed", closed_at: "2026-11-04T05:00:00Z" }),
      issue("idle"),
      issue("closed-mine", { labels: ["needs-ivo"], status: "closed" }),
    ]);
    expect([
      ids(result.needsYou),
      ids(result.stuck),
      ids(result.working),
      ids(result.doneToday),
    ]).toEqual([["mine", "ask"], ["stuck"], ["beas", "review"], ["done"]]);
  });

  it("filters every section with the one search box", () => {
    const result = sections(
      [
        issue("zm-1", { title: "Fix sign-in", status: "blocked" }),
        issue("zm-2", { status: "blocked" }),
      ],
      "sign",
    );
    expect(ids(result.stuck)).toEqual(["zm-1"]);
  });
});
