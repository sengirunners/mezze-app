/**
 * The run row a shared job sends its desk (plan 2.3 "Runs"): when, how it ended, the one-line
 * result, the judged reason and the output link. Never the prompt, the transcript (an agent's
 * own words), the thread (it opens the transcript here), a run target's log or the raw error.
 */
import {
  DESK_LIMITS,
  SHARED_RUN_STATUSES,
  type SharedRun,
  validateRun,
} from "@t3tools/zm-client/deskBlocks";

import { isLineBreaking } from "@t3tools/zm-client/automationReason";
import { sharedLink } from "@t3tools/zm-client/deskUrl";

import type { StoredRun } from "./AutomationStore.ts";
import { CLOUD_HANDLE } from "./settleRun.ts";

const encoder = new TextEncoder();

/** One line within `max` bytes, cut on a character boundary; null when nothing is left. */
const fitLine = (text: string | null | undefined, max: number): string | null => {
  if (text == null) return null;
  const line = Array.from(text, (char) => (isLineBreaking(char.charCodeAt(0)) ? " " : char))
    .join("")
    .trim();
  if (line.length === 0) return null;
  if (encoder.encode(line).length <= max) return line;
  let cut = "";
  for (const char of line) {
    if (encoder.encode(`${cut}${char}…`).length > max) break;
    cut += char;
  }
  return `${cut.trimEnd()}…`;
};

/**
 * Hosts whose links a teammate is meant to open. Exact names only: a tailnet or IP host, a
 * webhook URL with its secret in the path and every host not listed here never reaches a desk.
 */
const SHAREABLE_HOSTS: ReadonlySet<string> = new Set([
  "github.com",
  "www.github.com",
  "claude.ai",
  "sengi.run",
  "www.sengi.run",
]);

/** What a teammate opens: a pull request, issue, discussion, commit, release tag or run. */
const GITHUB_PATH =
  /^\/[\w.-]+\/[\w.-]+\/(?:(?:pull|issues|discussions)\/\d+(?:\/(?:files|commits|checks))?|commit\/[0-9a-f]{7,64}|releases\/tag\/[\w.-]+|actions\/runs\/\d+(?:\/job\/\d+)?)$/;

/** claude.ai links a teammate opens: a shared artifact, session, chat or share. */
const CLAUDE_PATH = /^\/(?:artifact|code|share|chat)\/[\w.-]+(?:\/[\w.-]+)*$/;

/**
 * The link a shared run row may carry (syntax only): https, no login, no port, an exact host
 * from SHAREABLE_HOSTS and, on GitHub, a pull request, issue, commit, release or run path.
 * Then the desk-wide deny check (`sharedLink`) drops the query and fragment. Anything else is null:
 * the row stays, without a link.
 */
export const shareableUrl = (value: string | null | undefined): string | null => {
  if (value == null || encoder.encode(value).length > DESK_LIMITS.url) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" || parsed.port !== "") return null;
    if (parsed.username !== "" || parsed.password !== "") return null;
    if (!SHAREABLE_HOSTS.has(parsed.hostname)) return null;
    // An encoded slash, backslash or dot hides a path from the checks above.
    if (/%|\\/.test(parsed.pathname)) return null;
    if (parsed.hostname.endsWith("github.com") && !GITHUB_PATH.test(parsed.pathname)) return null;
    if (parsed.hostname === "claude.ai" && !CLAUDE_PATH.test(parsed.pathname)) return null;
    return sharedLink(parsed.toString());
  } catch {
    return null;
  }
};

/**
 * A run's link for a bead comment, which stays inside the team: kept whole except for a login and
 * a query, which can carry a secret. Not a link at all gives null.
 */
export const teamLink = (value: string | null | undefined): string | null => {
  if (value == null) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    return parsed.toString();
  } catch {
    return null;
  }
};

const isShared = (status: string): status is SharedRun["status"] =>
  (SHARED_RUN_STATUSES as ReadonlyArray<string>).includes(status);

/**
 * The shared row of a settled run, or null for one still running (or one whose id or times do not
 * pass the desk's check). `reason` is the judge's sentence, kept only on a failed run;
 * `reportResult` is its sentence about a reporting job's summary (which can be a raw log line).
 */
export const sharedRunRow = (
  run: StoredRun,
  reason: string | null,
  reportResult: string | null = null,
): SharedRun | null => {
  if (!isShared(run.status) || run.endedAt === null) return null;
  const cloud = run.targetHandle?.startsWith(CLOUD_HANDLE) ?? false;
  // Only judged sentences are the desk's result: about an agent run, or about a reporting job's
  // own summary. An agent's own words (its reply, a cloud run's pull request body), a reporting
  // job's summary, a run target's exit and log line, a skip's or a failure's text never leave.
  const agent = cloud || run.threadId !== null || run.messageId !== null;
  const text = agent ? run.outcomeLine : run.trigger === "report" ? reportResult : null;
  const result =
    run.status === "succeeded" || run.status === "skipped"
      ? fitLine(text, DESK_LIMITS.runLine)
      : null;
  // A cloud run's link is its agent session, which shows the transcript.
  const url = cloud ? null : shareableUrl(run.url);
  const engine = fitLine(run.engine, DESK_LIMITS.engine);
  const row: SharedRun = {
    id: run.id,
    trigger: run.trigger,
    status: run.status,
    started_at: run.startedAt,
    ended_at: run.endedAt,
    ...(result === null ? {} : { result }),
    ...(run.status === "failed" && reason !== null ? { reason } : {}),
    ...(url === null ? {} : { url }),
    ...(run.outcome == null ? {} : { outcome: run.outcome }),
    ...(engine === null || engine.endsWith("…") ? {} : { engine }),
  };
  const checked = validateRun(row);
  if (checked.ok) return checked.value;
  // A free-text field the desk refuses still leaves when, and how, the run ended.
  const bare = validateRun({
    id: row.id,
    trigger: row.trigger,
    status: row.status,
    started_at: row.started_at,
    ended_at: row.ended_at,
    ...(row.outcome === undefined ? {} : { outcome: row.outcome }),
  });
  return bare.ok ? bare.value : null;
};
