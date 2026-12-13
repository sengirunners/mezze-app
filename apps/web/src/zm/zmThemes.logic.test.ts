import type { ZmWorkRollup } from "@t3tools/zm-client/schema";
import { describe, expect, it } from "vite-plus/test";

import { countParts, themeName, themeSections } from "./zmThemes.logic";

const counts = { total: 10, open: 4, urgent: 0, working: 0, blocked: 0, deferred: 0, done: 6 };
const node = (id: string, title: string, kind: "theme" | "epic", parent?: string) => ({
  id,
  title,
  kind,
  ...(parent === undefined ? {} : { parent }),
  ...counts,
});

const rollup: ZmWorkRollup = {
  rollups: [
    {
      project: "p1",
      slug: "acme",
      totals: counts,
      no_epic: { ...counts, total: 3 },
      nodes: [
        node("bd:e3", "Hidden parent", "epic", "bd:gone"),
        node("bd:t1", "THEME: Screens", "theme"),
        node("bd:e1", "Mobile app", "epic", "bd:t1"),
        node("bd:e2", "Deep epic", "epic", "bd:e1"),
      ],
      claimed: [
        { id: "bd:i1", title: "Work", holder: "dev-02/ab", epic: "bd:e2" },
        { id: "bd:i2", title: "Elsewhere", holder: "dev-01/cd", epic: "bd:e3" },
        { id: "bd:i3", title: "Unowned", holder: "dev-01/ef" },
      ],
    },
    {
      project: "p2",
      slug: "pool",
      totals: counts,
      no_epic: { ...counts, total: 0 },
      nodes: [],
      claimed: [],
    },
  ],
};

describe("themeSections", () => {
  it("lists zm's top-level nodes, themes first, nests every depth with the claims beneath, and drops empty projects", () => {
    const [section, ...rest] = themeSections(rollup, []);
    expect(rest).toEqual([]);
    expect(section?.rows.map((row) => row.node.id)).toEqual(["bd:t1", "bd:e3"]);
    const theme = section?.rows[0];
    expect(theme?.children.map((epic) => epic.node.id)).toEqual(["bd:e1"]);
    expect(theme?.claims.map((claim) => claim.id)).toEqual(["bd:i1"]);
    const epic = theme?.children[0];
    expect(epic?.claims.map((claim) => claim.id)).toEqual(["bd:i1"]);
    expect(epic?.children.map((deep) => deep.node.id)).toEqual(["bd:e2"]);
    expect(epic?.children[0]?.claims.map((claim) => claim.id)).toEqual(["bd:i1"]);
    expect(section?.loose?.total).toBe(3);
  });

  it("keeps the path to a deep match, and leaves out items no epic owns", () => {
    const [section] = themeSections(rollup, ["deep"]);
    expect(section?.rows.map((row) => row.node.id)).toEqual(["bd:t1"]);
    expect(section?.rows[0]?.children.map((epic) => epic.node.id)).toEqual(["bd:e1"]);
    expect(section?.rows[0]?.children[0]?.children.map((epic) => epic.node.id)).toEqual(["bd:e2"]);
    expect(section?.loose).toBeNull();
    // The path to the match is open; the match itself and unfiltered rows are not.
    const [theme, epic] = [section?.rows[0], section?.rows[0]?.children[0]];
    expect([theme?.onPath, epic?.onPath, epic?.children[0]?.onPath]).toEqual([true, true, false]);
    expect(themeSections(rollup, [])[0]?.rows[0]?.onPath).toBe(false);
  });

  it("shows everything under a theme that matches itself, and names a project without a slug by its id", () => {
    const { slug: _slug, ...noSlug } = rollup.rollups[0]!;
    const [section] = themeSections({ rollups: [{ ...noSlug, project: "p9" }] }, ["screens"]);
    expect(section?.slug).toBe("p9");
    expect(section?.rows[0]?.children[0]?.children).toHaveLength(1);
  });
});

describe("theme text", () => {
  it("drops the THEME: prefix and orders counts worst first, deferred last", () => {
    expect(themeName("THEME: Screens: editing")).toBe("Screens: editing");
    expect(
      countParts({ ...counts, open: 4, urgent: 2, blocked: 1, working: 0, deferred: 6 }).map(
        (part) => part.key,
      ),
    ).toEqual(["urgent", "blocked", "open", "deferred"]);
    // Only deferred work left still says so; "Nothing left" is for all zeros.
    expect(countParts({ ...counts, open: 0, done: 4, deferred: 6 }).map((part) => part.n)).toEqual([
      6,
    ]);
    expect(countParts({ ...counts, open: 0, done: 10 })).toEqual([]);
  });
});
