// oxlint-disable effecttsgo/global-date -- Stamps fixture times for the synchronous problem log.
import * as NodeEvents from "node:events";

import type { Page } from "playwright-core";
import { describe, expect, it, vi } from "vite-plus/test";

import { PAGE_SIZE, ProblemLog, read, track } from "./problems.ts";

const T = Date.parse("2026-11-06T10:00:00.000Z");
const at = (stamp: number) => new Date(stamp).toISOString();

const fakePage = () => {
  const page = new NodeEvents.EventEmitter();
  const response = (method: string, url: string, status: number) => ({
    status: () => status,
    url: () => url,
    request: () => ({ method: () => method }),
  });
  return {
    page: page as unknown as Page,
    console: (type: string, text: string) =>
      page.emit("console", { type: () => type, text: () => text, args: () => [text] }),
    throws: (error: Error) => page.emit("pageerror", error),
    responds: (method: string, url: string, status: number) =>
      page.emit("response", response(method, url, status)),
    fails: (method: string, url: string, errorText: string) =>
      page.emit("requestfailed", {
        method: () => method,
        url: () => url,
        failure: () => ({ errorText }),
      }),
    close: () => page.emit("close"),
  };
};

describe("zm browser problems", () => {
  it("returns only the exception and the 500 since the given time", () => {
    using now = vi.spyOn(Date, "now").mockReturnValue(T);
    const tab = fakePage();
    track("thread-1", "tab-1", tab.page);
    tab.console("error", "before since");
    now.mockReturnValue(T + 1_000);
    tab.console("log", "rendered");
    tab.console("info", "ready");
    tab.responds("GET", "http://localhost:5173/app.js", 200);
    tab.responds("GET", "http://localhost:5173/login", 302);
    const error = new Error("boom");
    error.stack = "Error: boom\n    at render (http://localhost:5173/app.js:1:1)";
    tab.throws(error);
    tab.responds("POST", "http://localhost:5173/api/save", 500);
    // Chromium's echo of the 500 as a console error.
    tab.console(
      "error",
      "Failed to load resource: the server responded with a status of 500 (Internal Server Error)",
    );

    const result = read("thread-1", "tab-1", T + 500);
    expect(result?.problems).toEqual([
      { at: at(T + 1_000), kind: "exception", text: error.stack },
      { at: at(T + 1_001), kind: "request", text: "500 POST http://localhost:5173/api/save" },
    ]);
    expect(result?.more).toBe(false);
    tab.close();
    expect(read("thread-1", "tab-1")).toBeUndefined();
  });

  it("keeps console errors, warnings, assertions and failed requests", () => {
    using _now = vi.spyOn(Date, "now").mockReturnValue(T);
    const tab = fakePage();
    track("thread-1", "tab-2", tab.page);
    tab.console("warning", "deprecated");
    tab.console("assert", "Assertion failed");
    tab.console("debug", "noise");
    tab.fails("GET", "http://localhost:9/api", "net::ERR_CONNECTION_REFUSED");
    expect(read("thread-1", "tab-2")?.problems.map(({ kind, text }) => [kind, text])).toEqual([
      ["warning", "deprecated"],
      ["error", "Assertion failed"],
      ["request", "failed GET http://localhost:9/api net::ERR_CONNECTION_REFUSED"],
    ]);
    expect(read("thread-2", "tab-2")).toBeUndefined();
    tab.close();
  });

  it("a cursor neither repeats nor skips problems logged in the same millisecond", () => {
    const log = new ProblemLog(T);
    log.push("error", "first", T);
    const first = log.read();
    log.push("error", "second", T);
    const second = log.read(Date.parse(first.cursor));
    expect(first.problems.map((problem) => problem.text)).toEqual(["first"]);
    expect(second.problems.map((problem) => problem.text)).toEqual(["second"]);
    expect(log.read(Date.parse(second.cursor)).problems).toEqual([]);
    expect(log.read(Date.parse(second.cursor)).cursor).toBe(second.cursor);
  });

  it("pages forward with `more` and reports problems the log dropped", () => {
    const log = new ProblemLog(T - 1);
    for (let index = 0; index < 205; index++) log.push("error", `e${index}`, T + index);
    const page = log.read(T + 100);
    expect(page.problems).toHaveLength(PAGE_SIZE);
    expect(page.problems[0]?.text).toBe("e101");
    expect(page.more).toBe(true);
    expect(page.lost).toBeUndefined();
    const next = log.read(Date.parse(page.cursor));
    expect(next.problems[0]?.text).toBe(`e${101 + PAGE_SIZE}`);
    expect(log.read(T + 1).lost).toBe(true);
    expect(log.read(T + 4).lost).toBeUndefined();
  });
});
