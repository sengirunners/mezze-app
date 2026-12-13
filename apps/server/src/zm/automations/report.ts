/**
 * What a reporting job posts to its task's webhook URL: `{status, summary, url, blocks}`. `exit`
 * and GitHub's `conclusion` are read as status too. A GitHub `workflow_run` webhook (the
 * `github-workflow` preset) reports its run's conclusion, name, branch and link.
 */
import type { AutomationRunStatus } from "@t3tools/zm-client/automations";

export interface Report {
  readonly status: Extract<AutomationRunStatus, "succeeded" | "failed" | "skipped">;
  readonly summary: string | null;
  readonly error: string | null;
  readonly url: string | null;
  /** The body's `blocks`, when it has one. */
  readonly blocks?: unknown;
}

const SUCCEEDED = new Set(["success", "succeeded", "ok", "pass", "passed", "green", "0"]);
const SKIPPED = new Set(["skipped", "skip", "cancelled", "canceled", "neutral", "stale"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** GitHub's `workflow_run` event as a report: its conclusion, one line about the run, its page. */
const workflowRunReport = (run: Record<string, unknown>): Record<string, unknown> => {
  const name = text(run.name) ?? text(run.path) ?? "Workflow";
  const conclusion = text(run.conclusion);
  const branch = text(run.head_branch);
  const number = text(run.run_number);
  return {
    status: conclusion ?? text(run.status),
    summary: [
      `${name}${number === null ? "" : ` #${number}`}`,
      conclusion ?? text(run.status) ?? "reported",
      ...(branch === null ? [] : [`on ${branch}`]),
    ].join(" "),
    url: run.html_url,
  };
};

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : typeof value === "number"
      ? String(value)
      : null;

export const parseReport = (body: string): Report => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { status: "failed", summary: null, error: "The report was not JSON.", url: null };
  }
  if (!isRecord(parsed)) {
    return {
      status: "failed",
      summary: null,
      error: "The report was not a JSON object.",
      url: null,
    };
  }
  const report = isRecord(parsed.workflow_run) ? workflowRunReport(parsed.workflow_run) : parsed;
  const raw =
    text(report.status) ?? text(report.conclusion) ?? text(report.exit) ?? text(report.exit_code);
  const url = text(report.url);
  const summary = text(report.summary);
  if (raw === null) {
    return { status: "failed", summary, error: "The report had no status.", url };
  }
  const word = raw.toLowerCase();
  const status = SUCCEEDED.has(word) ? "succeeded" : SKIPPED.has(word) ? "skipped" : "failed";
  return {
    status,
    summary,
    error: status === "failed" ? (summary ?? `The job reported ${raw}.`) : null,
    url: url !== null && /^https?:\/\//i.test(url) ? url : null,
    ...(report.blocks === undefined ? {} : { blocks: report.blocks }),
  };
};
