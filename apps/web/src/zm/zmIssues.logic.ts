import type { BdIssue, ZmIssueDetail } from "@t3tools/zm-client/schema";

/** What a one-line row shows, whichever list it came from. Ids carry no `bd:` prefix. */
export interface IssueRowModel {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly priority?: number | undefined;
  readonly holder?: string | undefined;
  readonly at?: string | undefined;
  readonly labels?: ReadonlyArray<string> | undefined;
  readonly progress?: { readonly done: number; readonly total: number } | undefined;
}

/** Only bd issues open in a tab; zm's own `local:` items have no record to show. */
export const opensInTab = (row: IssueRowModel) => !row.id.includes(":");

export const issueRow = (issue: BdIssue): IssueRowModel => ({
  id: issue.id,
  title: issue.title,
  status: issue.status,
  priority: issue.priority,
  holder: issue.assignee,
  at: issue.closed_at ?? issue.updated_at,
  labels: issue.labels,
  progress:
    issue.child_count === undefined
      ? undefined
      : { done: issue.closed_children ?? 0, total: issue.child_count },
});

const PULL_REQUEST = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/g;

/** GitHub pull requests the issue or its comments link, first mention first. */
export function pullRequestLinks(detail: ZmIssueDetail) {
  const texts = [
    detail.issue.external_ref,
    detail.issue.description,
    detail.issue.notes,
    detail.issue.close_reason,
    ...detail.comments.map((comment) => comment.text),
  ];
  const seen = new Map<string, string>();
  for (const text of texts) {
    for (const match of text?.matchAll(PULL_REQUEST) ?? []) {
      if (!seen.has(match[0])) seen.set(match[0], `${match[2]}#${match[3]}`);
    }
  }
  return [...seen].map(([url, label]) => ({ url, label }));
}

/** zm's error, reduced to the sentence bd or zm refused with. */
export function refusalText(message: string): string {
  if (/did not answer within/.test(message)) return "zm did not answer in time. Nothing changed.";
  if (/schema validation failed/i.test(message))
    return "That value is not allowed. Nothing changed.";
  const detail = message
    .replace(/^(bd|zm) [\w-]+ exited \d+:?\s*/, "")
    .replace(/^error:\s*/i, "")
    .trim();
  return detail.replace(/^\W+$/, "") || "zm refused the change.";
}

/** Labels typed as one line, split on spaces or commas. */
export const parseLabels = (text: string) => [
  ...new Set(text.split(/[\s,]+/).filter((label) => label.length > 0)),
];

const LABEL = /^[A-Za-z0-9][A-Za-z0-9:._/-]{0,99}$/;

/** Why bd would refuse these labels, or null. */
export function labelProblem(labels: ReadonlyArray<string>): string | null {
  const bad = labels.find((label) => !LABEL.test(label));
  return bad === undefined
    ? null
    : `"${bad}" is not a valid label. Use letters, numbers and - _ . : /`;
}

export function labelChanges(before: ReadonlyArray<string>, after: ReadonlyArray<string>) {
  return {
    addLabels: after.filter((label) => !before.includes(label)),
    removeLabels: before.filter((label) => !after.includes(label)),
  };
}

export const STATUS_LABELS: Readonly<Record<string, string>> = {
  open: "Open",
  in_progress: "In progress",
  in_review: "In review",
  blocked: "Blocked",
  deferred: "Deferred",
  closed: "Closed",
};
