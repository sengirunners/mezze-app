import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ProcessRunner from "../../processRunner.ts";
import * as AgentReadiness from "./AgentReadiness.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";

const baseFacts: AgentReadiness.AgentReadinessFacts = {
  repository: { owner: "acme", name: "app" },
  setupEntries: ["scripts/agent-setup.sh"],
  allowlists: [{ path: ".claude/settings.json", entries: 3 }],
  repoBytes: 10 * 1024 * 1024,
  ownerType: "Organization",
  appInstallations: [{ id: 7, slug: "claude", repositorySelection: "all" }],
  dependencies: [{ repo: "acme/shared", isPrivate: false }],
};

const statusOf = (
  facts: Partial<AgentReadiness.AgentReadinessFacts>,
  id: AgentReadiness.AgentReadinessCheckId,
) =>
  AgentReadiness.evaluateAgentReadiness({ ...baseFacts, ...facts }).checks.find(
    (check) => check.id === id,
  )?.status;

describe("evaluateAgentReadiness", () => {
  it("is ready only when every check is ready", () => {
    expect(AgentReadiness.evaluateAgentReadiness(baseFacts).ready).toBe(true);
    expect(AgentReadiness.evaluateAgentReadiness({ ...baseFacts, setupEntries: [] }).ready).toBe(
      false,
    );
  });

  it.each([
    ["installed on all repos", {}, "ready"],
    ["not installed", { appInstallations: [] }, "needs-fix"],
    [
      "installed on selected repos",
      { appInstallations: [{ id: 7, slug: "claude", repositorySelection: "selected" as const }] },
      "unknown",
    ],
    ["installations unreadable", { appInstallations: null }, "unknown"],
    ["GitHub unreachable", { ownerType: null, appInstallations: null }, "unknown"],
    ["personal repo", { ownerType: "User" as const, appInstallations: null }, "unknown"],
    ["not on GitHub", { repository: null }, "unknown"],
  ])("app access when %s", (_label, facts, status) => {
    expect(statusOf(facts, "app-access")).toBe(status);
  });

  it.each([
    ["no setup entry", { setupEntries: [] }, "setup-entry", "needs-fix"],
    ["no allowlist", { allowlists: [] }, "allowlist", "needs-fix"],
    [
      "an empty allowlist",
      { allowlists: [{ path: ".claude/settings.json", entries: 0 }] },
      "allowlist",
      "needs-fix",
    ],
    [
      "a repo over the limit",
      { appInstallations: null, repoBytes: AgentReadiness.AGENT_REPO_SIZE_LIMIT_BYTES + 1 },
      "repo-size",
      "needs-fix",
    ],
    [
      "nothing when the app clones a repo over the limit",
      { repoBytes: AgentReadiness.AGENT_REPO_SIZE_LIMIT_BYTES + 1 },
      "repo-size",
      "ready",
    ],
    [
      "a repo at the limit",
      { appInstallations: null, repoBytes: AgentReadiness.AGENT_REPO_SIZE_LIMIT_BYTES },
      "repo-size",
      "ready",
    ],
    [
      "a private dependency",
      {
        dependencies: [
          { repo: "acme/shared", isPrivate: null },
          { repo: "acme/potluck", isPrivate: true },
        ],
      },
      "private-deps",
      "needs-fix",
    ],
    [
      "an unreadable dependency",
      { dependencies: [{ repo: "acme/shared", isPrivate: null }] },
      "private-deps",
      "unknown",
    ],
  ] as const)("flags %s", (_label, facts, id, status) => {
    expect(statusOf(facts, id)).toBe(status);
  });
});

describe("dependencyRepositories", () => {
  it("collects same-owner Go modules and every git dependency in npm and Cargo", () => {
    expect(
      AgentReadiness.dependencyRepositories({
        owner: "Example-Org",
        self: "example-org/site",
        goMod: [
          "module github.com/example-org/site",
          "require (",
          "  github.com/example-org/potluck v0.4.0",
          "  github.com/Example-Org/potluck/v2 v2.0.0",
          "  github.com/spf13/cobra v1.8.0",
          ")",
        ].join("\n"),
        packageJson: JSON.stringify({
          dependencies: {
            effect: "^4.0.0",
            vendored: "github:acme/vendored#main",
            alias: "npm:@scope/thing@1.0.0",
            local: "workspace:*",
            sibling: "../shared",
          },
          devDependencies: { tool: "git+ssh://git@github.com/acme/tool.git#v1" },
        }),
        cargoToml: 'monitor = { git = "https://github.com/acme/monitor.git", branch = "main" }',
        lockfiles: [
          [
            "  /nested@git+https://github.com/acme/nested.git#abc:",
            "    resolution: {tarball: https://codeload.github.com/acme/tarred/tar.gz/abc}",
            "    resolution: {repo: git@github.com:acme/pinned.git, type: git}",
            '  "funding": { "url": "https://github.com/sponsors/someone" }',
          ].join("\n"),
          'source = "git+https://github.com/acme/crate?branch=main#abc"',
        ],
      }),
    ).toEqual([
      "acme/crate",
      "acme/monitor",
      "acme/nested",
      "acme/pinned",
      "acme/tarred",
      "acme/tool",
      "acme/vendored",
      "example-org/potluck",
    ]);
  });
});

describe("parseCountObjects", () => {
  it("sums loose and packed KiB into bytes", () => {
    expect(
      AgentReadiness.parseCountObjects(
        "count: 2\nsize: 8\nin-pack: 10\npacks: 1\nsize-pack: 1016\nprune-packable: 0\n",
      ),
    ).toBe(1024 * 1024);
    expect(AgentReadiness.parseCountObjects("garbage")).toBeNull();
  });
});

it.layer(NodeServices.layer)("AgentReadiness.check", (it) => {
  it.effect("reads the repo's setup entry, allowlist, size and dependencies", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const processRunner = yield* ProcessRunner.ProcessRunner;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-agent-readiness-" });
      for (const args of [
        ["init"],
        ["remote", "add", "upstream", "https://github.com/upstream/app.git"],
        ["remote", "add", "origin", "git@github.com:acme/app.git"],
      ]) {
        yield* processRunner.run({ command: "git", args: ["-C", cwd, ...args] });
      }
      yield* fileSystem.makeDirectory(path.join(cwd, ".claude"));
      yield* fileSystem.writeFileString(
        path.join(cwd, ".claude/settings.json"),
        JSON.stringify({ permissions: { allow: ["Bash(vp test run:*)"] } }),
      );
      yield* fileSystem.writeFileString(
        path.join(cwd, "go.mod"),
        "module github.com/acme/app\nrequire github.com/acme/potluck v1.0.0\n",
      );

      const queried: Array<string> = [];
      const readiness = yield* AgentReadiness.make({
        github: {
          repository: (fullName) =>
            Effect.sync(() => {
              queried.push(fullName);
              return { isPrivate: true, ownerType: "Organization" };
            }),
          // Unreadable installations make the size check measure the local repo.
          orgAppInstallations: () => Effect.succeed(null),
        },
      });
      const report = yield* readiness.check(cwd);

      expect(queried.toSorted()).toEqual(["acme/app", "acme/potluck"]);
      expect(Object.fromEntries(report.checks.map((check) => [check.id, check.status]))).toEqual({
        "app-access": "unknown",
        "setup-entry": "needs-fix",
        allowlist: "ready",
        "repo-size": "ready",
        "private-deps": "needs-fix",
      });
    }).pipe(Effect.provide(Layer.mergeAll(RepositoryIdentityResolver.layer, ProcessRunner.layer))),
  );
});
