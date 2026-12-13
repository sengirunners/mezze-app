import { describe, expect, it } from "vite-plus/test";

import { batchReady, freshSuggestions, plainWords, unsentText } from "./lanes.ts";

describe("unsentText", () => {
  it.each([
    ["nothing sent yet", "fix the login button", "", "fix the login button"],
    [
      "appended words",
      "fix the login button and the footer",
      "fix the login button",
      "and the footer",
    ],
    ["all sent", "fix the login button", "fix the login button", ""],
    // Cleanup reworded what was sent; the words past its count are the new ones.
    [
      "reworded prefix",
      "Fix the log-in button, and the footer",
      "fix the login button",
      "and the footer",
    ],
  ])("%s", (_name, committed, sent, expected) => {
    expect(unsentText(committed, sent)).toBe(expected);
  });

  it("waits at a pause for a full batch, but a stop sends any words", () => {
    expect(batchReady("fix the footer", "pause")).toBe(false);
    expect(batchReady("fix the footer", "flush")).toBe(true);
    expect(batchReady("", "flush")).toBe(false);
  });
});

describe("freshSuggestions", () => {
  const item = (title: string) => ({ title, detail: `${title}, as they said.` });

  it("never repeats an earlier suggestion or one in the same answer", () => {
    expect(
      freshSuggestions(
        ["Fix the login button"],
        [item("fix the login button!"), item("Speed up search"), item("Speed up  search.")],
      ).map((suggestion) => suggestion.title),
    ).toEqual(["Speed up search"]);
  });

  it("keeps at most three and drops blank ones", () => {
    expect(
      freshSuggestions(
        [],
        [
          item("A one"),
          { title: " ", detail: "x" },
          item("B two"),
          item("C three"),
          item("D four"),
        ],
      ).map((suggestion) => suggestion.title),
    ).toEqual(["A one", "B two", "C three"]);
  });
});

// zm refuses a card a person can't read (internal/approvals/card.go); these are its patterns.
describe("plainWords", () => {
  it.each([
    ["a path", "Fix apps/web/src/ChatView.tsx spacing", "Fix ChatView spacing"],
    ["a rooted path", "Clean ~/work/tmp/cache now", "Clean cache now"],
    ["a file name", "Update the README.md intro", "Update the README intro"],
    ["a link", "See https://example.com/a/b first", "See a link first"],
    ["a PR number", "Rebase #74 onto main", "Rebase number 74 onto main"],
    ["an env var", "Unset Z3_LANE_MODEL in dev", "Unset z3 lane model in dev"],
    ["a work id", "Close zm-eakh.10 today", "Close an item today"],
    ["a commit", "Revert dabbe3088 please", "Revert a commit please"],
    [
      "plain words",
      "Fix the top-10 list and/or the footer",
      "Fix the top-10 list and/or the footer",
    ],
  ])("%s", (_name, text, expected) => {
    expect(plainWords(text, 200)).toBe(expected);
  });

  it("keeps a title within zm's 80 characters", () => {
    expect([...plainWords("word ".repeat(40), 80)].length).toBe(80);
  });
});
