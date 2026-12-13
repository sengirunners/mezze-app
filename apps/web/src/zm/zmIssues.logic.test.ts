import { describe, expect, it } from "vite-plus/test";

import {
  labelChanges,
  labelProblem,
  parseLabels,
  pullRequestLinks,
  refusalText,
} from "./zmIssues.logic";

describe("refusalText", () => {
  it.each([
    ["bd close exited 1: Error: zm-1 has 3 open children", "zm-1 has 3 open children"],
    ["zm release exited 2.", "zm refused the change."],
    ["bd update did not answer within 15 seconds.", "zm did not answer in time. Nothing changed."],
    ["zm is not installed on this machine.", "zm is not installed on this machine."],
    ["Schema validation failed", "That value is not allowed. Nothing changed."],
  ])("%s", (message, expected) => {
    expect(refusalText(message)).toBe(expected);
  });
});

describe("pullRequestLinks", () => {
  it("collects each pull request once, from the record and its comments", () => {
    const links = pullRequestLinks({
      issue: {
        id: "zm-1",
        title: "T",
        status: "closed",
        description: "See https://github.com/example-org/t3code/pull/6.",
        close_reason: "Merged https://github.com/example-org/t3code/pull/16",
      },
      children: [],
      comments: [
        { id: "c", text: "dup https://github.com/example-org/t3code/pull/6", created_at: "" },
      ],
    });
    expect(links).toEqual([
      { url: "https://github.com/example-org/t3code/pull/6", label: "t3code#6" },
      { url: "https://github.com/example-org/t3code/pull/16", label: "t3code#16" },
    ]);
  });
});

describe("labels", () => {
  it("diffs a typed label line against the current labels", () => {
    const next = parseLabels("ui, t3-skin  ui");
    expect(next).toEqual(["ui", "t3-skin"]);
    expect(labelChanges(["t3-skin", "icebox"], next)).toEqual({
      addLabels: ["ui"],
      removeLabels: ["icebox"],
    });
    expect(labelProblem(next)).toBeNull();
    expect(labelProblem(["ok", "bad!label"])).toBe(
      '"bad!label" is not a valid label. Use letters, numbers and - _ . : /',
    );
  });
});
