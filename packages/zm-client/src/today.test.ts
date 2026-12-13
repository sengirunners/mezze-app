import { describe, expect, it } from "vite-plus/test";

import type { ZmBoardIssue, ZmDecision, ZmIssueBoard } from "./schema.ts";
import { todaySections } from "./today.ts";

const issue = (id: string, fields: Partial<ZmBoardIssue> = {}): ZmBoardIssue => ({
  id,
  title: id,
  status: "open",
  project: "zm",
  updated_at: "2026-11-05T10:00:00Z",
  ...fields,
});

const board = (issues: ReadonlyArray<ZmBoardIssue>): ZmIssueBoard => ({
  today: "2026-11-05",
  closed: [],
  issues,
  groups: [],
  truncated: false,
});

const work = (id: string, owner?: string, fields: Partial<ZmDecision> = {}): ZmDecision => ({
  kind: "work",
  project_slug: "zm",
  ...(owner ? { owner_name: owner } : {}),
  work: { id: `bd:${id}`, title: `work ${id}`, updated: "2026-11-04T09:00:00Z" },
  ...fields,
});

const ids = (rows: ReadonlyArray<{ readonly id: string }>) => rows.map((row) => row.id);

describe("todaySections", () => {
  it("puts work for the reader and open P0s first, each issue once", () => {
    const sections = todaySections({
      board: board([
        issue("a", { status: "in_progress", priority: 1 }),
        issue("p0", { status: "in_progress", priority: 0 }),
        issue("p0-done", { status: "closed", priority: 0, closed_at: "2026-11-05T09:00:00Z" }),
        issue("stuck", { status: "blocked" }),
      ]),
      decisions: [
        work("a", "ivo"),
        work("someone-else", "bea"),
        work("anyone"),
        work("gone", "ivo", {
          work: { id: "bd:gone", title: "gone", status: "closed" },
        }),
      ],
      reader: ["ivo", "ivo-account"],
      utcOffset: 0,
    });
    expect(ids(sections.needsYou)).toEqual(["p0", "a", "anyone"]);
    expect(sections.needsYou.map((row) => row.why)).toEqual(["urgent", "for-you", "for-you"]);
    expect(ids(sections.working)).toEqual([]);
    expect(ids(sections.blocked)).toEqual(["stuck"]);
    expect(ids(sections.doneToday)).toEqual(["p0-done"]);
  });

  it("counts done today in the reader's day, not UTC's", () => {
    const late = issue("late", { status: "closed", closed_at: "2026-11-06T02:00:00Z" });
    const early = issue("early", { status: "closed", closed_at: "2026-11-05T05:00:00Z" });
    const sections = todaySections({
      board: board([late, early]),
      decisions: [],
      reader: [],
      utcOffset: -480,
    });
    expect(ids(sections.doneToday)).toEqual(["late"]);
  });

  it("still lists work for the reader before the board loads", () => {
    const sections = todaySections({
      board: null,
      decisions: [work("a", "ivo", { priority: 1 })],
      reader: ["ivo"],
      utcOffset: 0,
    });
    expect(sections.needsYou).toEqual([
      {
        id: "a",
        title: "work a",
        project: "zm",
        status: "open",
        priority: 1,
        holder: undefined,
        at: "2026-11-04T09:00:00Z",
        why: "for-you",
      },
    ]);
  });
});
