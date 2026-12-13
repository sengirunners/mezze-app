import { describe, expect, it } from "vite-plus/test";

import {
  gateIndex,
  inventory,
  tallyJobs,
  workflowJobs,
  type Job,
  type WeightedRun,
} from "./testPruneReport.ts";

const DAY = 86_400_000;
const TODAY = Date.parse("2026-11-11T12:00:00Z");

describe("test prune report", () => {
  it("leaves kept, upstream and young files out of the files to judge", () => {
    const rows = inventory({
      paths: ["a.test.ts", "b.test.ts", "c.test.ts", "d.test.ts", "e.test.ts"],
      read: (path) =>
        path === "e.test.ts"
          ? 'import { readFileSync } from "node:fs";\nreadFileSync("src/x.ts");'
          : "it('x')",
      kept: { "a.test.ts": "guards the auth refusal", "b.test.ts": "kept over upstream" },
      upstream: new Set(["b.test.ts", "c.test.ts"]),
      added: new Map([
        ["c.test.ts", "2026-11-10"],
        ["d.test.ts", "2026-11-01"],
        ["e.test.ts", "2026-10-01"],
      ]),
      churn: new Map([["d.test.ts", 3]]),
      gates: () => [],
      graceDays: 28,
      today: TODAY,
    });
    expect(rows.map((row) => [row.path, row.state, row.age, row.churn, row.shape])).toEqual([
      ["a.test.ts", "kept", null, 0, false],
      ["b.test.ts", "kept", null, 0, false],
      ["c.test.ts", "upstream", 1, 0, false],
      ["d.test.ts", "grace", 10, 3, false],
      ["e.test.ts", "unjudged", 41, 0, true],
    ]);
  });

  it("maps each test file to the CI jobs that run it, and how", () => {
    const ci = `name: ci
on: [pull_request]
jobs:
  check:
    name: gate
    steps:
      - run: vp test run packages/zm-client apps/web/src/zm
      - run: vp run check:changed origin/main
  web:
    steps:
      - run: vp run --filter @t3tools/web test
  go:
    steps:
      - run: go test ./...
      - run: bash packages/zm-fork/ci/factory-watch_test.sh
`;
    const files = new Set([
      "packages/zm-client/src/a.test.ts",
      "apps/web/src/zm/b.test.ts",
      "apps/web/src/c.test.ts",
      "apps/server/src/d.test.ts",
      "cmd/e_test.go",
      "packages/zm-fork/ci/factory-watch_test.sh",
    ]);
    const dirs = new Set(
      [...files].flatMap((file) =>
        file
          .split("/")
          .slice(0, -1)
          .map((_, i, parts) => parts.slice(0, i + 1).join("/")),
      ),
    );
    const index = gateIndex({
      jobs: workflowJobs("ci.yml", ci),
      packageDirs: new Map([["@t3tools/web", "apps/web"]]),
      required: new Set(["gate"]),
      isPath: (arg) => files.has(arg) || dirs.has(arg.replace(/\/$/, "")),
    });
    const gates = (path: string) =>
      index
        .gatesOf(path)
        .map((gate) => `${gate.job} ${gate.mode}${gate.required ? " required" : ""}`);
    expect(gates("packages/zm-client/src/a.test.ts")).toEqual(["ci.yml:gate always required"]);
    expect(gates("apps/web/src/zm/b.test.ts")).toEqual([
      "ci.yml:gate always required",
      "ci.yml:web always",
    ]);
    expect(gates("apps/web/src/c.test.ts")).toEqual([
      "ci.yml:gate changed only required",
      "ci.yml:web always",
    ]);
    expect(gates("apps/server/src/d.test.ts")).toEqual(["ci.yml:gate changed only required"]);
    expect(gates("cmd/e_test.go")).toEqual([
      "ci.yml:gate changed only required",
      "ci.yml:go always",
    ]);
    expect(gates("packages/zm-fork/ci/factory-watch_test.sh")).toEqual([
      "ci.yml:gate changed only required",
      "ci.yml:go always",
    ]);
  });

  it("calls a costly job that never caught anything a demotion, never a protected one", () => {
    const at = (hours: number) => TODAY - 3 * DAY + hours * 3_600_000;
    const run = (
      id: string,
      path: string,
      sha: string,
      conclusion: string,
      created: number,
      attempt = 1,
    ) =>
      ({
        id,
        path: `.github/workflows/${path}`,
        event: "pull_request",
        branch: `pr-${sha.slice(0, 1)}`,
        sha,
        status: "completed",
        conclusion,
        attempt,
        created,
        weight: 1,
      }) satisfies WeightedRun;
    const job = (
      name: string,
      conclusion: string,
      start: number,
      minutes: number,
      attempt = 1,
    ): Job => ({
      name,
      conclusion,
      attempt,
      created: start,
      started: start,
      completed: start + minutes * 60_000,
    });
    const runs = [
      // Branch a: lint was the only red check, then a new commit went green: a catch.
      run("1", "ci.yml", "a1", "failure", at(0)),
      run("2", "ci.yml", "a2", "success", at(1)),
      // Branch b: e2e was the only red check and passed on a rerun of the same commit: a flake.
      run("3", "ci.yml", "b1", "success", at(2), 2),
    ];
    const jobsByRun = new Map<string, ReadonlyArray<Job>>([
      [
        "1",
        [
          job("lint", "failure", at(0), 1),
          job("e2e", "success", at(0), 20),
          job("deploy", "success", at(0), 30),
        ],
      ],
      [
        "2",
        [
          job("lint", "success", at(1), 1),
          job("e2e", "success", at(1), 20),
          job("deploy", "success", at(1), 30),
        ],
      ],
      [
        "3",
        [
          job("e2e", "failure", at(2), 20, 1),
          job("e2e", "success", at(2), 20, 2),
          job("lint", "success", at(2), 1, 2),
          job("deploy", "success", at(2), 30, 2),
        ],
      ],
    ]);
    const src = "jobs:\n  lint:\n  e2e:\n  deploy:\n";
    const calls = (incomplete: boolean) =>
      Object.fromEntries(
        tallyJobs(runs, jobsByRun, {
          now: TODAY,
          workflowSrc: () => src,
          incomplete,
          protect: [/^ci\.yml:deploy$/],
          follower: null,
          demoteMinPerPr: 5,
        }).map((row) => [row.job, [row.call, row.uniqueCatch, row.uniqueFlake]]),
      );
    expect(calls(false)).toEqual({
      "ci.yml:deploy": ["keep (protected)", 0, 0],
      "ci.yml:e2e": ["demote: PR path to nightly", 0, 1],
      "ci.yml:lint": ["keep", 1, 0],
    });
    expect(calls(true)["ci.yml:e2e"]).toEqual(["undecided: red runs unread", 0, 1]);
  });
});
