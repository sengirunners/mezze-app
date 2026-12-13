import { assert, describe, it } from "@effect/vitest";

import { type GhRun, projectRepos, redWorkflows } from "./ci.ts";

let id = 0;
const run = (
  workflowName: string,
  conclusion: string,
  createdAt: string,
  event = "push",
): GhRun => ({
  databaseId: ++id,
  workflowName,
  status: conclusion === "" ? "in_progress" : "completed",
  conclusion,
  createdAt,
  url: `https://github.com/o/r/actions/runs/${id}`,
  event,
});

describe("redWorkflows", () => {
  it("is red only where a workflow's latest finished push run on main failed", () => {
    const red = redWorkflows([
      run("CI", "failure", "2026-11-05T10:00:00Z"),
      // Still running: the failed run before it still says main is red.
      run("CI", "", "2026-11-05T11:00:00Z"),
      run("Deploy", "failure", "2026-11-05T09:00:00Z"),
      run("Deploy", "success", "2026-11-05T10:00:00Z"),
      // A cancel says nothing; the failure under it stands.
      run("Lint", "timed_out", "2026-11-05T08:00:00Z"),
      run("Lint", "cancelled", "2026-11-05T09:00:00Z"),
      run("DB Backup", "failure", "2026-11-05T12:00:00Z", "schedule"),
    ]);
    assert.deepStrictEqual(
      red.map((entry) => entry.workflowName),
      ["CI", "Lint"],
    );
  });
});

describe("projectRepos", () => {
  it("names each GitHub repo once, areas labelled under their project", () => {
    assert.deepStrictEqual(
      projectRepos([
        {
          slug: "harbor",
          remotes: ["github.com/example-org/harbor"],
          areas: [{ name: "solver", remotes: ["github.com/example-org/solver"] }],
        },
        { slug: "dup", remotes: ["github.com/example-org/harbor", "gitlab.com/x/y"] },
        { slug: "none" },
      ]),
      [
        { project: "harbor", repo: "example-org/harbor" },
        { project: "harbor/solver", repo: "example-org/solver" },
      ],
    );
  });
});
