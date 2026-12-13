// oxlint-disable effecttsgo/global-date -- Playwright page callbacks stamp problems outside any Effect runtime.
/**
 * Problems a preview tab's page reports: console errors and warnings, uncaught exceptions, and
 * failed or 4xx/5xx requests. Upstream's tab buffer holds every response, so a busy page pushes
 * its problems out within seconds; this log keeps only problems, so they last.
 */
import type { Page } from "playwright-core";

import * as ServerBrowserPage from "../../preview/ServerBrowserPage.ts";

export type ProblemKind = "error" | "warning" | "exception" | "request";

export interface Problem {
  readonly at: string;
  readonly kind: ProblemKind;
  readonly text: string;
}

export interface ProblemsRead {
  readonly problems: ReadonlyArray<Problem>;
  /** Pass back as `since` for only newer problems. */
  readonly cursor: string;
  readonly more: boolean;
  /** Problems newer than `since` that the log no longer holds. */
  readonly lost?: true;
}

const LOG_LIMIT = 200;
const TEXT_CHARS = 1_000;
export const PAGE_SIZE = 30;

const iso = (stamp: number) => new Date(stamp).toISOString();

/** One tab's problems. Stamps rise strictly, so a cursor never repeats or skips one. */
export class ProblemLog {
  private readonly entries: Array<{ readonly stamp: number; readonly problem: Problem }> = [];
  private last: number;
  private evictedThrough = Number.NEGATIVE_INFINITY;

  constructor(now: number) {
    this.last = now;
  }

  push(kind: ProblemKind, text: string, now: number) {
    this.last = Math.max(now, this.last + 1);
    this.entries.push({
      stamp: this.last,
      problem: { at: iso(this.last), kind, text: text.slice(0, TEXT_CHARS) },
    });
    if (this.entries.length > LOG_LIMIT) this.evictedThrough = this.entries.shift()!.stamp;
  }

  read(since?: number): ProblemsRead {
    const after = since ?? Number.NEGATIVE_INFINITY;
    const newer = this.entries.filter((entry) => entry.stamp > after);
    const page = newer.slice(0, PAGE_SIZE);
    const more = page.length < newer.length;
    return {
      problems: page.map((entry) => entry.problem),
      cursor: iso(more ? page.at(-1)!.stamp : Math.max(after, this.last)),
      more,
      ...(this.evictedThrough > after ? { lost: true as const } : {}),
    };
  }
}

/** Chromium repeats every failed load as this console error; the request row already says it. */
const RESOURCE_FAILURE = "Failed to load resource:";

const consoleKind = (type: string, text: string): "error" | "warning" | null => {
  if (text.startsWith(RESOURCE_FAILURE)) return null;
  if (type === "error" || type === "assert") return "error";
  return type === "warning" ? "warning" : null;
};

const requestText = (input: {
  readonly method: string;
  readonly url: string;
  readonly status: number | null;
  readonly errorText?: string | undefined;
}) => {
  const target = `${input.method} ${ServerBrowserPage.withoutDataPayload(input.url)}`;
  return input.status === null
    ? `failed ${target}${input.errorText ? ` ${input.errorText}` : ""}`
    : `${input.status} ${target}`;
};

const tabKey = (threadId: string, tabId: string) => `${threadId}\u0000${tabId}`;

// A module store keeps ServerBrowser's seam to the one `track` call.
const logs = new Map<string, { readonly page: Page; readonly log: ProblemLog }>();

/** Starts logging a tab's page; a reattached tab keeps its log and stops the old page's. */
export const track = (threadId: string, tabId: string, page: Page) => {
  const key = tabKey(threadId, tabId);
  const entry = { page, log: logs.get(key)?.log ?? new ProblemLog(Date.now()) };
  logs.set(key, entry);
  const push = (kind: ProblemKind, text: string) => {
    if (logs.get(key) === entry) entry.log.push(kind, text, Date.now());
  };
  page.on("console", (message) => {
    const kind = consoleKind(message.type(), message.text());
    if (kind) push(kind, ServerBrowserPage.consoleText(message));
  });
  page.on("pageerror", (error) => push("exception", error.stack || error.message));
  page.on("requestfailed", (request) =>
    push(
      "request",
      requestText({
        method: request.method(),
        url: request.url(),
        status: null,
        errorText: request.failure()?.errorText,
      }),
    ),
  );
  page.on("response", (response) => {
    if (response.status() < 400) return;
    push(
      "request",
      requestText({
        method: response.request().method(),
        url: response.url(),
        status: response.status(),
      }),
    );
  });
  page.on("close", () => {
    if (logs.get(key) === entry) logs.delete(key);
  });
};

export const read = (threadId: string, tabId: string, since?: number) =>
  logs.get(tabKey(threadId, tabId))?.log.read(since);
