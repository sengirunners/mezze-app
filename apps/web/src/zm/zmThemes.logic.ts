import type {
  ZmRollupClaim,
  ZmRollupNode,
  ZmRollupProject,
  ZmWorkRollup,
} from "@t3tools/zm-client/schema";

type Counts = ZmRollupProject["totals"];

/** Themes are named "THEME: Screens: ..." in the tracker; the lens already says they are themes. */
export const themeName = (title: string) => title.replace(/^THEME:\s*/i, "");

/** The issue id a rollup node opens as; `local:` nodes have no issue page. */
export const nodeIssueId = (id: string) => (id.startsWith("bd:") ? id.slice(3) : undefined);

export interface ThemeRow {
  readonly node: ZmRollupNode;
  /** The epics just under it, each with its own. */
  readonly children: ReadonlyArray<ThemeRow>;
  /** A word of the filter matches an epic beneath it, so the lens shows it open. */
  readonly onPath: boolean;
  /** Live leases on its items, its epics' included. */
  readonly claims: ReadonlyArray<ZmRollupClaim>;
}

export interface ThemeSection {
  /** The project's slug; zm leaves it out for a project without one, so its id stands in. */
  readonly slug: string;
  /** zm's top-level nodes: its themes, then the epics no theme holds. */
  readonly rows: ReadonlyArray<ThemeRow>;
  /** Items with no open epic above them (zm's `no_epic`). */
  readonly loose: Counts | null;
}

const matches = (node: ZmRollupNode, words: ReadonlyArray<string>) => {
  const text = `${node.id} ${node.title}`.toLowerCase();
  return words.every((word) => text.includes(word));
};

function themeRows(project: ZmRollupProject, words: ReadonlyArray<string>): Array<ThemeRow> {
  const byId = new Map(project.nodes.map((node) => [node.id, node]));
  const under = new Map<string, Array<ZmRollupNode>>();
  const roots: Array<ZmRollupNode> = [];
  for (const node of project.nodes) {
    // A parent zm did not name (out of sight) leaves the node at the top.
    if (node.parent !== undefined && byId.has(node.parent)) {
      under.set(node.parent, [...(under.get(node.parent) ?? []), node]);
    } else roots.push(node);
  }
  const subtree = (node: ZmRollupNode): Array<ZmRollupNode> => [
    node,
    ...(under.get(node.id) ?? []).flatMap(subtree),
  ];
  const claimsOf = (node: ZmRollupNode) => {
    const ids = new Set(subtree(node).map((entry) => entry.id));
    return project.claimed.filter((claim) => claim.epic !== undefined && ids.has(claim.epic));
  };
  // `.some` over the subtree: a word found in an epic keeps the nodes above it. A node that
  // matches itself shows everything beneath it.
  const build = (node: ZmRollupNode, shown: boolean): Array<ThemeRow> => {
    const own = words.length === 0 || shown || matches(node, words);
    const below =
      words.length > 0 && subtree(node).some((entry) => entry !== node && matches(entry, words));
    if (!own && !below) return [];
    return [
      {
        node,
        onPath: below,
        children: (under.get(node.id) ?? []).flatMap((child) => build(child, own)),
        claims: claimsOf(node),
      },
    ];
  };
  // zm's order (most urgent first) holds within each kind; its themes lead. Any kind but
  // "theme" is an epic to us, so a kind zm adds later still lists.
  const ordered = [
    ...roots.filter((node) => node.kind === "theme"),
    ...roots.filter((node) => node.kind !== "theme"),
  ];
  return ordered.flatMap((node) => build(node, false));
}

/** zm's rollup as the lens lists it; `words` narrow themes by their own or their epics' words. */
export function themeSections(
  rollup: ZmWorkRollup,
  words: ReadonlyArray<string>,
): Array<ThemeSection> {
  return rollup.rollups
    .map((entry) => ({
      slug: entry.slug ?? entry.project,
      rows: themeRows(entry, words),
      loose: words.length === 0 && entry.no_epic.total > 0 ? entry.no_epic : null,
    }))
    .filter((section) => section.rows.length > 0 || section.loose !== null);
}

/** `5 urgent · 2 working · 3 blocked · 192 open · 6 deferred`: what is left, worst first, zeros left out. */
export const countParts = (counts: Counts) =>
  (
    [
      { key: "urgent", n: counts.urgent },
      { key: "blocked", n: counts.blocked },
      { key: "working", n: counts.working },
      { key: "open", n: counts.open },
      { key: "deferred", n: counts.deferred },
    ] as const
  ).filter((part) => part.n > 0);

/** The bar's segments: done, then everything still to do. */
export const doneParts = (counts: Counts) => ({
  earlier: counts.done,
  month: 0,
  week: 0,
  today: 0,
  open: Math.max(counts.total - counts.done, 0),
});
