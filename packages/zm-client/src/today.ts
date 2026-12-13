import { localDate } from "./issues.ts";
import type { BdIssueRecord, ZmBoardIssue, ZmDecision, ZmIssueBoard } from "./schema.ts";

/** One issue on the phone's Issues list. `why` says, in plain words, why it needs the reader. */
export interface TodayIssue {
  readonly id: string;
  readonly title: string;
  readonly project: string | undefined;
  readonly status: string;
  readonly priority: number | undefined;
  readonly holder: string | undefined;
  readonly at: string | undefined;
  readonly why?: "for-you" | "urgent";
}

export interface TodaySections {
  readonly needsYou: ReadonlyArray<TodayIssue>;
  readonly working: ReadonlyArray<TodayIssue>;
  readonly blocked: ReadonlyArray<TodayIssue>;
  readonly doneToday: ReadonlyArray<TodayIssue>;
}

const CLOSED = new Set(["closed", "deferred"]);
const ACTIVE = new Set(["in_progress", "in_review"]);

/** zm work ids carry a `bd:` prefix; bd's own do not. */
export const bdIssueId = (id: string) => id.replace(/^bd:/, "");

/** Only bd issues open on the phone; `local:` items are zm's own and have no record to show. */
export const opensOnPhone = (id: string) => !id.includes(":");

const localDay = (iso: string, utcOffset: number) => {
  const at = Date.parse(iso);
  return Number.isNaN(at) ? "" : localDate(at, utcOffset);
};

/** "macbook-pro-2/01a1a8f5" reads as its machine. */
const machine = (holder: string | undefined) => holder?.split("/")[0] || holder;

const fromBoard = (issue: ZmBoardIssue): TodayIssue => ({
  id: issue.id,
  title: issue.title,
  project: issue.project || undefined,
  status: issue.status,
  priority: issue.priority,
  holder: machine(issue.holder),
  at: issue.closed_at ?? issue.updated_at,
});

const newestFirst = (a: TodayIssue, b: TodayIssue) => (b.at ?? "").localeCompare(a.at ?? "");

/**
 * The phone's Issues list, in the order a person acts on it. Needs you: work zm labels for the
 * reader (or for nobody in particular) and anything urgent (P0) still open, most urgent then
 * longest waiting. Then what is being worked on, what is stuck, and what finished today. An
 * issue shows once, in its first section.
 */
export function todaySections(input: {
  readonly board: ZmIssueBoard | null;
  readonly decisions: ReadonlyArray<ZmDecision>;
  readonly reader: ReadonlyArray<string>;
  readonly utcOffset: number;
}): TodaySections {
  const boardById = new Map((input.board?.issues ?? []).map((issue) => [issue.id, issue]));
  const needsYou = new Map<string, TodayIssue>();
  for (const entry of input.decisions) {
    const work = entry.work;
    if (!work || (entry.owner_name && !input.reader.includes(entry.owner_name))) continue;
    if (work.status !== undefined && CLOSED.has(work.status)) continue;
    const id = bdIssueId(work.id);
    const onBoard = boardById.get(id);
    needsYou.set(id, {
      ...(onBoard
        ? fromBoard(onBoard)
        : {
            id,
            title: work.title,
            project: entry.project_slug,
            status: work.status ?? "open",
            priority: entry.priority,
            holder: undefined,
            at: work.updated,
          }),
      why: "for-you",
    });
  }
  for (const issue of input.board?.issues ?? []) {
    if (issue.priority === 0 && !CLOSED.has(issue.status) && !needsYou.has(issue.id)) {
      needsYou.set(issue.id, { ...fromBoard(issue), why: "urgent" });
    }
  }
  const rest = (input.board?.issues ?? []).filter((issue) => !needsYou.has(issue.id));
  const today = input.board?.today ?? "";
  return {
    needsYou: [...needsYou.values()].sort(
      (a, b) => (a.priority ?? 9) - (b.priority ?? 9) || (a.at ?? "").localeCompare(b.at ?? ""),
    ),
    working: rest
      .filter((issue) => ACTIVE.has(issue.status))
      .map(fromBoard)
      .sort(newestFirst),
    blocked: rest
      .filter((issue) => issue.status === "blocked")
      .map(fromBoard)
      .sort(newestFirst),
    doneToday: rest
      .filter(
        (issue) =>
          issue.status === "closed" &&
          issue.closed_at !== undefined &&
          localDay(issue.closed_at, input.utcOffset) === today,
      )
      .map(fromBoard)
      .sort(newestFirst),
  };
}

const STATUS_WORDS: Readonly<Record<string, string>> = {
  open: "Not started",
  in_progress: "In progress",
  claimed: "In progress",
  in_review: "In review",
  blocked: "Stuck",
  deferred: "Later",
  closed: "Done",
};

/** A bd status as a person says it. */
export const statusWords = (status: string) => STATUS_WORDS[status] ?? status.replace(/_/g, " ");

/** An issue's long texts after its description, in bd's order; blank ones are left out. */
export function issueTexts(
  issue: Pick<BdIssueRecord, "notes" | "design" | "acceptance_criteria">,
): ReadonlyArray<{ readonly label: string; readonly text: string }> {
  return [
    { label: "Notes", text: issue.notes },
    { label: "Design", text: issue.design },
    { label: "Acceptance criteria", text: issue.acceptance_criteria },
  ].flatMap(({ label, text }) => (text?.trim() ? [{ label, text }] : []));
}

const PRIORITY_WORDS = ["Urgent", "High", "Normal", "Low", "Someday"] as const;

/** A bd priority as a person says it; P2 is the default and goes unsaid. */
export const priorityWords = (priority: number | undefined) =>
  priority === undefined || priority === 2 ? undefined : PRIORITY_WORDS[priority];
