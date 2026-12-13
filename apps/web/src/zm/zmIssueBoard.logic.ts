import type { BdIssue, ZmBoardGroup, ZmBoardIssue } from "@t3tools/zm-client/schema";

import type { IssueRowModel } from "./zmIssues.logic";

/** The Today strip: each entry narrows the board to one slice of today's work. */
export type IssueLens = "done" | "started" | "flight" | "blocked" | "next";
export type IssueSort = "work" | "recent" | "priority" | "waiting";

/** The reader's clock minus UTC, in minutes. */
export const readerUtcOffset = () => -new Date().getTimezoneOffset();

/** The reader's date (YYYY-MM-DD) for a UTC timestamp. */
export const localDay = (iso: string, utcOffset: number) => {
  const at = Date.parse(iso);
  return Number.isNaN(at) ? "" : new Date(at + utcOffset * 60_000).toISOString().slice(0, 10);
};

/** The `count` dates ending at `today`, oldest first. */
export function lastDates(today: string, count: number): ReadonlyArray<string> {
  const end = Date.parse(`${today}T00:00:00Z`);
  return Array.from({ length: count }, (_, index) =>
    new Date(end - (count - 1 - index) * 86_400_000).toISOString().slice(0, 10),
  );
}

export interface IssueFilter {
  readonly words: ReadonlyArray<string>;
  readonly labels: ReadonlyArray<string>;
  readonly holders: ReadonlyArray<string>;
  readonly priorities: ReadonlyArray<number>;
  readonly statuses: ReadonlyArray<string>;
  readonly project: string | undefined;
}

const STATUS_WORDS: Readonly<Record<string, string>> = {
  open: "open",
  progress: "in_progress",
  in_progress: "in_progress",
  review: "in_review",
  in_review: "in_review",
  blocked: "blocked",
  deferred: "deferred",
  closed: "closed",
  done: "closed",
};

/**
 * The filter field: `#label`, `@holder`, `p0`–`p4`, `is:blocked`, `in:<project>`; any other
 * word must appear in the id, title, holder or labels. Values of one kind widen (either
 * label), kinds narrow (label and holder). An unknown project stays a plain word.
 */
export function parseIssueQuery(query: string, projects: ReadonlyArray<string>): IssueFilter {
  const words: Array<string> = [];
  const labels: Array<string> = [];
  const holders: Array<string> = [];
  const priorities: Array<number> = [];
  const statuses: Array<string> = [];
  let project: string | undefined;
  for (const token of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    const [, kind, value = ""] = /^(#|@|label:|holder:|is:|in:|project:)(.*)$/.exec(token) ?? [];
    if (/^p[0-4]$/.test(token)) priorities.push(Number(token[1]));
    else if (!value) words.push(token);
    else if (kind === "#" || kind === "label:") labels.push(value);
    else if (kind === "@" || kind === "holder:") holders.push(value);
    else if (kind === "is:" && STATUS_WORDS[value]) statuses.push(STATUS_WORDS[value]);
    else if ((kind === "in:" || kind === "project:") && projects.includes(value)) project = value;
    else words.push(token);
  }
  return { words, labels, holders, priorities, statuses, project };
}

const filterIsEmpty = (filter: IssueFilter) =>
  filter.words.length +
    filter.labels.length +
    filter.holders.length +
    filter.priorities.length +
    filter.statuses.length ===
  0;

/** Adds `token` to the query, or takes it out if it is already there. */
export function toggleToken(query: string, token: string): string {
  const tokens = query.split(/\s+/).filter(Boolean);
  const kept = tokens.filter((entry) => entry.toLowerCase() !== token.toLowerCase());
  return [...kept, ...(kept.length === tokens.length ? [token] : [])].join(" ");
}

/** Sets the project token, replacing any other; `undefined` removes it. */
export function withProject(query: string, project: string | undefined): string {
  const kept = query.split(/\s+/).filter((entry) => entry && !/^(in|project):/i.test(entry));
  return [...kept, ...(project === undefined ? [] : [`in:${project}`])].join(" ");
}

/** "macbook-pro-2/01a1a8f5" reads as its machine. */
export const shortHolder = (holder: string) => holder.split("/")[0] || holder;

function matchesFilter(issue: ZmBoardIssue, filter: IssueFilter, words = true): boolean {
  if (filter.project !== undefined && issue.project !== filter.project) return false;
  const labels = (issue.labels ?? []).map((label) => label.toLowerCase());
  if (filter.labels.length > 0 && !filter.labels.some((label) => labels.includes(label))) {
    return false;
  }
  const holder = issue.holder?.toLowerCase() ?? "";
  if (filter.holders.length > 0 && !filter.holders.some((entry) => holder.includes(entry))) {
    return false;
  }
  if (
    filter.priorities.length > 0 &&
    (issue.priority === undefined || !filter.priorities.includes(issue.priority))
  ) {
    return false;
  }
  if (filter.statuses.length > 0 && !filter.statuses.includes(issue.status)) return false;
  if (!words || filter.words.length === 0) return true;
  const haystack = [issue.id, issue.title, issue.holder, ...labels].join(" ").toLowerCase();
  return filter.words.every((word) => haystack.includes(word));
}

const ACTIVE = new Set(["in_progress", "in_review"]);

/** Whether an issue on the board belongs to a strip entry. `next` rows come from bd ready. */
export function inLens(
  issue: ZmBoardIssue,
  lens: IssueLens,
  today: string,
  utcOffset: number,
): boolean {
  switch (lens) {
    case "done":
      return (
        issue.status === "closed" &&
        issue.closed_at !== undefined &&
        localDay(issue.closed_at, utcOffset) === today
      );
    case "started":
      return issue.started_at !== undefined && localDay(issue.started_at, utcOffset) === today;
    case "flight":
      return ACTIVE.has(issue.status);
    case "blocked":
      return issue.status === "blocked";
    case "next":
      return true;
  }
}

/** A bd ready entry as a board issue. `bd ready` names no project, so the caller says which. */
export const readyIssue = (issue: BdIssue, project = ""): ZmBoardIssue => ({
  id: issue.id,
  title: issue.title,
  status: issue.status,
  project,
  ...(issue.priority === undefined ? {} : { priority: issue.priority }),
  ...(issue.assignee ? { holder: issue.assignee } : {}),
  ...(issue.parent === undefined ? {} : { parent: issue.parent }),
  ...(issue.labels === undefined ? {} : { labels: issue.labels }),
  ...(issue.updated_at === undefined ? {} : { updated_at: issue.updated_at }),
});

const activity = (issue: ZmBoardIssue) => issue.closed_at ?? issue.updated_at ?? "";

const WORK_ORDER: Readonly<Record<string, number>> = {
  in_progress: 0,
  in_review: 1,
  blocked: 2,
  open: 3,
  deferred: 4,
  closed: 5,
};

const workOrder = (status: string) => WORK_ORDER[status] ?? 3;

const rank = (sort: IssueSort, issue: ZmBoardIssue): readonly [number, string] => {
  switch (sort) {
    case "work":
      return [workOrder(issue.status), activity(issue)];
    case "recent":
      return [0, activity(issue)];
    case "priority":
      return [issue.priority ?? 9, activity(issue)];
    case "waiting":
      // Oldest untouched first; done work is not waiting on anyone.
      return [issue.status === "closed" ? 1 : 0, issue.updated_at ?? ""];
  }
};

/** Work, recent and priority put the newest change first among equals; waiting puts the oldest. */
function compareRank(sort: IssueSort, a: readonly [number, string], b: readonly [number, string]) {
  return a[0] - b[0] || (sort === "waiting" ? a[1].localeCompare(b[1]) : b[1].localeCompare(a[1]));
}

export interface BoardSection {
  /** A group's id; for ungrouped issues "other:", or "other:<project>" with an `in:` filter or a split. */
  readonly key: string;
  readonly group: ZmBoardGroup | undefined;
  readonly rows: ReadonlyArray<ZmBoardIssue>;
  /** Its project, when the board is split by project. */
  readonly project: string | undefined;
  /** Nothing open in it: in working order with no lens or filter it waits, folded, last. */
  readonly finished: boolean;
  /** Keys this section's fold toggle: a finished section is folded by default, a live one open. */
  readonly foldKey: string;
  /** Whether its fold line is drawn: a group's, a finished bucket's, or an Other bucket beside groups. */
  readonly foldable: boolean;
}

/** Whether a section's rows are hidden; `flipped` holds the fold keys the reader toggled. */
export const isFolded = (section: BoardSection, flipped: ReadonlySet<string>) =>
  section.foldable && flipped.has(section.foldKey) !== section.finished;

/** Each section's heading, `undefined` where the one above already carries it. */
export function sectionHeadings(sections: ReadonlyArray<BoardSection>) {
  const headings = sections.map((section) =>
    section.finished ? "Finished or idle" : section.project,
  );
  return headings.map((heading, index) => (heading === headings[index - 1] ? undefined : heading));
}

const isOpen = (issue: ZmBoardIssue) => issue.status !== "closed";

/** A section's rows before "+N more": the first open ones; closed rows only when none is open. */
export function foldedRows(rows: ReadonlyArray<ZmBoardIssue>, limit: number) {
  const open = rows.filter(isOpen);
  return (open.length > 0 ? open : rows).slice(0, limit);
}

/**
 * Groups with their matching children, then ungrouped issues; a section ranks by its best row.
 * Unfiltered, every group shows, idle ones too. Filtered, a group shows when a child matches,
 * or when its own title matches the words (then with every child the other filters allow).
 */
export function boardSections(input: {
  readonly issues: ReadonlyArray<ZmBoardIssue>;
  readonly groups: ReadonlyArray<ZmBoardGroup>;
  readonly filter: IssueFilter;
  readonly lens: IssueLens | null;
  readonly sort: IssueSort;
  readonly today: string;
  readonly utcOffset: number;
}): ReadonlyArray<BoardSection> {
  const { filter, lens, sort } = input;
  const groups = input.groups.filter(
    (group) => filter.project === undefined || group.project === filter.project,
  );
  const groupIds = new Set(groups.map((group) => group.id));
  const inSlice = (issue: ZmBoardIssue) =>
    lens === null || inLens(issue, lens, input.today, input.utcOffset);
  const byRank = (a: ZmBoardIssue, b: ZmBoardIssue) =>
    compareRank(sort, rank(sort, a), rank(sort, b)) || a.id.localeCompare(b.id);
  const childrenOf = new Map<string, Array<ZmBoardIssue>>();
  for (const issue of input.issues) {
    if (!inSlice(issue) || !matchesFilter(issue, filter, false)) continue;
    const key = issue.parent !== undefined && groupIds.has(issue.parent) ? issue.parent : "";
    childrenOf.set(key, [...(childrenOf.get(key) ?? []), issue]);
  }
  const words = (issues: ReadonlyArray<ZmBoardIssue>) =>
    issues.filter((issue) => matchesFilter(issue, filter));
  const idle = lens === null && filterIsEmpty(filter);
  const shown: Array<{ group: ZmBoardGroup; rows: ReadonlyArray<ZmBoardIssue> }> = [];
  for (const group of groups) {
    const children = childrenOf.get(group.id) ?? [];
    const titleMatches =
      filter.words.length > 0 &&
      filter.words.every((word) => `${group.id} ${group.title}`.toLowerCase().includes(word));
    const rows = titleMatches ? children : words(children);
    if (idle || rows.length > 0 || titleMatches) shown.push({ group, rows });
  }
  const loose = words(childrenOf.get("") ?? []);
  // `bd ready` rows name no project (""), so a board holding them is not split.
  const projects = new Set([
    ...shown.map((entry) => entry.group.project),
    ...loose.map((issue) => issue.project),
  ]);
  // Split by project, the most pressing first; in working order, finished groups go last.
  const byProject = projects.size > 1 && !projects.has("");
  const trailing = idle && sort === "work";
  const toSection = (
    key: string,
    group: ZmBoardGroup | undefined,
    rows: ReadonlyArray<ZmBoardIssue>,
    project: string | undefined,
  ): BoardSection => {
    // An epic still in progress or review is never buried, whatever its children say.
    const finished =
      trailing && !rows.some(isOpen) && !(group !== undefined && ACTIVE.has(group.status));
    return {
      key,
      group,
      rows: [...rows].sort(byRank),
      project,
      finished,
      foldKey: finished ? `finished:${key}` : key,
      foldable: true,
    };
  };
  const sections = shown.map(({ group, rows }) =>
    toSection(group.id, group, rows, byProject ? group.project : undefined),
  );
  for (const project of byProject ? projects : [undefined]) {
    const rows = loose.filter((issue) => project === undefined || issue.project === project);
    // Keyed by project either way, so narrowing to one project keeps its bucket's folding.
    const key = `other:${project ?? filter.project ?? ""}`;
    if (rows.length > 0) sections.push(toSection(key, undefined, rows, project));
  }
  // An idle group waits on nobody: it goes last by waiting, and after every live row by work.
  const idleRank = (group: ZmBoardGroup | undefined) => {
    switch (sort) {
      case "priority":
        return group?.priority ?? 9;
      case "waiting":
        return 1;
      case "work":
        if (group && ACTIVE.has(group.status)) return workOrder(group.status);
        return workOrder(group && group.done < group.total ? "deferred" : "closed");
      case "recent":
        return 0;
    }
  };
  const sectionRank = (section: BoardSection): readonly [number, string] => {
    const lead = section.rows[0];
    // In working order an epic in progress or review ranks by its own status, not its closed rows.
    const buried =
      sort === "work" && lead && !isOpen(lead) && section.group && ACTIVE.has(section.group.status);
    return lead && !buried
      ? rank(sort, lead)
      : [idleRank(section.group), section.group?.active_at ?? ""];
  };
  sections.sort(
    (a, b) => compareRank(sort, sectionRank(a), sectionRank(b)) || a.key.localeCompare(b.key),
  );
  const firstAt = new Map<string | undefined, number>();
  for (const entry of sections) {
    if (!entry.finished && !firstAt.has(entry.project)) firstAt.set(entry.project, firstAt.size);
  }
  const place = (entry: BoardSection) =>
    entry.finished ? firstAt.size : (firstAt.get(entry.project) ?? 0);
  // A lone Other bucket has no fold line, so it can never be folded away.
  const drawn = sections.some((section) => section.group !== undefined);
  return sections
    .sort((a, b) => place(a) - place(b))
    .map((section) => ({
      ...section,
      foldable: section.group !== undefined || drawn || section.finished,
    }));
}

/** How many issues each strip entry would show under the current filter. */
export function lensCounts(input: {
  readonly issues: ReadonlyArray<ZmBoardIssue>;
  readonly ready: ReadonlyArray<ZmBoardIssue>;
  readonly filter: IssueFilter;
  readonly today: string;
  readonly utcOffset: number;
}): Readonly<Record<IssueLens, number>> {
  const matching = input.issues.filter((issue) => matchesFilter(issue, input.filter));
  const count = (lens: IssueLens) =>
    matching.filter((issue) => inLens(issue, lens, input.today, input.utcOffset)).length;
  return {
    done: count("done"),
    started: count("started"),
    flight: count("flight"),
    blocked: count("blocked"),
    next: input.ready.filter((issue) => matchesFilter(issue, input.filter)).length,
  };
}

/** Values of one facet across `issues`, most common first. */
export function facet(
  issues: ReadonlyArray<ZmBoardIssue>,
  values: (issue: ZmBoardIssue) => ReadonlyArray<string>,
): ReadonlyArray<{ readonly value: string; readonly count: number }> {
  const counts = new Map<string, number>();
  for (const issue of issues) {
    for (const value of new Set(values(issue))) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/** A group's children as bar segments: done before the last 30 days, in it, this week, today. */
export function progressParts(group: {
  readonly total: number;
  readonly done: number;
  readonly month: number;
  readonly week: number;
  readonly today: number;
}) {
  const today = Math.max(group.today, 0);
  const week = Math.max(group.week - group.today, 0);
  const month = Math.max(group.month - group.week, 0);
  const earlier = Math.max(group.done - group.month, 0);
  return { earlier, month, week, today, open: Math.max(group.total - group.done, 0) };
}

/** Closures of `children` per day for `days` days ending today, with today, 7 and 30-day sums. */
export function closureSeries(
  children: ReadonlyArray<{ readonly status: string; readonly closed_at?: string | undefined }>,
  today: string,
  utcOffset: number,
  days = 30,
) {
  const dates = lastDates(today, days);
  const index = new Map(dates.map((date, position) => [date, position]));
  const perDay = dates.map(() => 0);
  for (const child of children) {
    if (child.status !== "closed" || child.closed_at === undefined) continue;
    const position = index.get(localDay(child.closed_at, utcOffset));
    if (position !== undefined) perDay[position] = (perDay[position] ?? 0) + 1;
  }
  const sum = (last: number) => perDay.slice(-last).reduce((total, count) => total + count, 0);
  return { dates, perDay, today: sum(1), week: sum(7), month: sum(days) };
}

/** Children in working order: active, blocked, open by priority, then the newest closures. */
export function byWork(
  a: { status: string; priority?: number | undefined; closed_at?: string | undefined },
  b: { status: string; priority?: number | undefined; closed_at?: string | undefined },
) {
  return (
    workOrder(a.status) - workOrder(b.status) ||
    (b.closed_at ?? "").localeCompare(a.closed_at ?? "") ||
    (a.priority ?? 9) - (b.priority ?? 9)
  );
}

export const boardRow = (issue: ZmBoardIssue): IssueRowModel => ({
  id: issue.id,
  title: issue.title,
  status: issue.status,
  priority: issue.priority,
  holder: issue.holder === undefined ? undefined : shortHolder(issue.holder),
  at: activity(issue) || undefined,
  labels: issue.labels,
});

export interface WorkSections {
  readonly needsYou: ReadonlyArray<ZmBoardIssue>;
  readonly stuck: ReadonlyArray<ZmBoardIssue>;
  readonly working: ReadonlyArray<ZmBoardIssue>;
  readonly doneToday: ReadonlyArray<ZmBoardIssue>;
}

/** A label that puts an item in the reader's inbox, as zm's Decisions reads it (decisions `workAction`). */
const namesReader = (label: string, reader: ReadonlyArray<string>) => {
  const lower = label.toLowerCase();
  return (
    lower === "ask:owner" ||
    reader.some((name) => {
      const who = name.toLowerCase();
      return [`owner:${who}`, `ask:${who}`, `needs-${who}`].includes(lower);
    })
  );
};

/**
 * The Work page's sections (Z3 UX plan 2.1), each issue in one, newest change first: open work
 * labelled for the reader, then blocked work, then work in progress, then work closed today.
 * Other open work waits in `bd ready` and the full board, not here.
 */
export function workSections(input: {
  readonly issues: ReadonlyArray<ZmBoardIssue>;
  readonly reader: ReadonlyArray<string>;
  readonly filter: IssueFilter;
  readonly today: string;
  readonly utcOffset: number;
}): WorkSections {
  const sections = { needsYou: [], stuck: [], working: [], doneToday: [] } as {
    [K in keyof WorkSections]: Array<ZmBoardIssue>;
  };
  for (const issue of input.issues) {
    if (!matchesFilter(issue, input.filter)) continue;
    const open = issue.status !== "closed";
    if (open && (issue.labels ?? []).some((label) => namesReader(label, input.reader))) {
      sections.needsYou.push(issue);
    } else if (inLens(issue, "blocked", input.today, input.utcOffset)) {
      sections.stuck.push(issue);
    } else if (inLens(issue, "flight", input.today, input.utcOffset)) {
      sections.working.push(issue);
    } else if (inLens(issue, "done", input.today, input.utcOffset)) {
      sections.doneToday.push(issue);
    }
  }
  const newest = (a: ZmBoardIssue, b: ZmBoardIssue) => activity(b).localeCompare(activity(a));
  return {
    needsYou: sections.needsYou.sort(newest),
    stuck: sections.stuck.sort(newest),
    working: sections.working.sort(newest),
    doneToday: sections.doneToday.sort(newest),
  };
}
