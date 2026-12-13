import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type ProjectScript,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import * as ServerConfig from "../config.ts";
import * as GitManager from "../git/GitManager.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as PendingSettleScripts from "../orchestration-v2/PendingSettleScripts.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import { ServerActivation } from "../serverActivation.ts";
import * as Settings from "../serverSettings.ts";
import * as StorageCleanup from "../storageCleanup.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import { zmWorktreeHiddenEditsReason } from "./worktreeHiddenEdits.ts";

const layer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "zm-hidden-edits-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const repoFixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const cwd = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "zm-hidden-edits-" }));
  const command = (args: string[]) => git.execute({ operation: "zm-hidden-edits-test", cwd, args });
  yield* command(["init", "-b", "main"]);
  yield* command(["config", "user.email", "test@example.test"]);
  yield* command(["config", "user.name", "Test"]);
  yield* fs.writeFileString(`${cwd}/tracked.txt`, "original\n");
  yield* fs.writeFileString(`${cwd}/other.txt`, "other\n");
  yield* command(["add", "."]);
  yield* command(["commit", "-m", "initial"]);
  return {
    cwd,
    fs,
    command,
    reason: () => zmWorktreeHiddenEditsReason(git, cwd),
  };
});

describe("zmWorktreeHiddenEditsReason", () => {
  it.live("finds nothing in a plain tree, including one with unstaged edits git status shows", () =>
    Effect.gen(function* () {
      const tree = yield* repoFixture;
      yield* tree.fs.writeFileString(`${tree.cwd}/tracked.txt`, "edited\n");
      expect(yield* tree.reason()).toBeNull();
    }).pipe(Effect.provide(layer), Effect.scoped),
  );

  // Each bit hides the entry from git status whether or not the file differs from the index.
  it.live.each(["--assume-unchanged", "--skip-worktree"] as const)(
    "keeps a tree with a flagged entry, edited or not (%s)",
    (flag) =>
      Effect.gen(function* () {
        const tree = yield* repoFixture;
        yield* tree.command(["update-index", flag, "tracked.txt"]);
        expect(yield* tree.reason()).toBe("has hidden edits (tracked.txt)");
        yield* tree.fs.writeFileString(`${tree.cwd}/tracked.txt`, "hidden edit\n");
        expect((yield* tree.command(["status", "--porcelain"])).stdout).toBe("");
        expect(yield* tree.reason()).toBe("has hidden edits (tracked.txt)");
        yield* tree.fs.remove(`${tree.cwd}/tracked.txt`);
        expect(yield* tree.reason()).toBe("has hidden edits (tracked.txt)");
      }).pipe(Effect.provide(layer), Effect.scoped),
  );

  it.live("keeps the tree when a flagged entry hides among many unflagged files", () =>
    Effect.gen(function* () {
      const tree = yield* repoFixture;
      // Past the 64 KiB output limit, so only streamed lines can find the entry.
      yield* tree.fs.makeDirectory(`${tree.cwd}/many`);
      for (let i = 0; i < 2000; i++)
        yield* tree.fs.writeFileString(`${tree.cwd}/many/file-with-a-long-name-${i}.txt`, "x\n");
      yield* tree.command(["add", "."]);
      yield* tree.command(["commit", "-m", "many"]);
      yield* tree.command(["update-index", "--assume-unchanged", "other.txt"]);
      expect(yield* tree.reason()).toBe("has hidden edits (other.txt)");
    }).pipe(Effect.provide(layer), Effect.scoped),
  );

  it.live("reports a name git quotes as flagged without decoding it", () =>
    Effect.gen(function* () {
      const tree = yield* repoFixture;
      yield* tree.fs.writeFileString(`${tree.cwd}/a\nb.txt`, "x\n");
      yield* tree.command(["add", "."]);
      yield* tree.command(["commit", "-m", "newline name"]);
      yield* tree.command(["update-index", "--assume-unchanged", "--", "a\nb.txt"]);
      expect(yield* tree.reason()).toMatch(/^has hidden edits \(/);
    }).pipe(Effect.provide(layer), Effect.scoped),
  );

  it.live(
    "in a sparse checkout, ignores skip-worktree files outside the cone but not assume-unchanged ones",
    () =>
      Effect.gen(function* () {
        const tree = yield* repoFixture;
        yield* tree.command(["config", "core.sparseCheckout", "true"]);
        yield* tree.command(["update-index", "--skip-worktree", "tracked.txt"]);
        yield* tree.fs.remove(`${tree.cwd}/tracked.txt`);
        expect(yield* tree.reason()).toBeNull();
        yield* tree.command(["update-index", "--assume-unchanged", "other.txt"]);
        expect(yield* tree.reason()).toBe("has hidden edits (other.txt)");
      }).pipe(Effect.provide(layer), Effect.scoped),
  );
});

const NOW_MS = Date.parse("2026-06-10T12:00:00.000Z");
const at = (offsetMs: number) => DateTime.makeUnsafe(NOW_MS + offsetMs);
const TEARDOWN: ProjectScript = {
  id: "teardown",
  name: "Teardown",
  command: "teardown",
  icon: "configure",
  runOnWorktreeCreate: false,
  runOnSettle: true,
};

const settledThread = (worktreePath: string): OrchestrationV2ThreadShell => ({
  id: ThreadId.make("thread-1"),
  projectId: ProjectId.make("project-1"),
  title: "Thread",
  providerInstanceId: ProviderInstanceId.make("codex"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  worktreePath,
  activeProviderThreadId: null,
  lineage: {
    rootThreadId: ThreadId.make("thread-1"),
    parentThreadId: null,
    relationshipToParent: null,
  },
  forkedFrom: null,
  createdBy: "user",
  creationSource: "web",
  activeRunId: null,
  latestVisibleMessage: null,
  hasActionableProposedPlan: false,
  itemCount: 0,
  visibleItemCount: 0,
  lastVisitedAt: null,
  deletedAt: null,
  branch: "feature",
  linkedPullRequest: null,
  status: "idle",
  activityRunStatus: null,
  pendingRuntimeRequest: null,
  pendingBackgroundTasks: [],
  latestRunId: null,
  latestRunRequestedAt: null,
  latestRunStartedAt: null,
  latestRunCompletedAt: null,
  latestUserMessageAt: null,
  createdAt: at(-30 * 24 * 60 * 60 * 1_000),
  updatedAt: at(-10 * 24 * 60 * 60 * 1_000),
  archivedAt: null,
  settledOverride: null,
  settledAt: at(0),
  snoozedUntil: null,
  snoozedAt: null,
  pinnedAt: null,
});

type WorktreeGit = (args: string[]) => Effect.Effect<unknown>;

// A settled worktree the settle rule removes, whose project may carry a trusted settle script.
const settledCleanupFixture = (settle: ((git: WorktreeGit) => Effect.Effect<void>) | null) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW_MS);
    const fs = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig.ServerConfig;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const repo = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "zm-settle-" }));
    const command = (cwd: string, args: string[]) =>
      git.execute({ operation: "zm-settle-test", cwd, args });
    yield* command(repo, ["init", "-b", "main"]);
    yield* command(repo, ["config", "user.email", "test@example.test"]);
    yield* command(repo, ["config", "user.name", "Test"]);
    yield* fs.makeDirectory(`${repo}/stack`);
    yield* fs.writeFileString(`${repo}/stack/config.toml`, "port = 54321\n");
    yield* fs.writeFileString(`${repo}/tracked.txt`, "original\n");
    yield* command(repo, ["add", "."]);
    yield* command(repo, ["commit", "-m", "initial"]);
    yield* fs.makeDirectory(config.worktreesDir, { recursive: true });
    const worktree = `${config.worktreesDir}/feature`;
    yield* command(repo, ["worktree", "add", "-b", "feature", worktree]);
    const threads = [settledThread(worktree)];
    const project = {
      id: ProjectId.make("project-1"),
      workspaceRoot: repo,
      scripts: settle === null ? [] : [TEARDOWN],
    };
    const runs = { started: 0, finished: 0 };
    const context = yield* Layer.build(StorageCleanup.layer).pipe(
      Effect.provideService(GitVcsDriver.GitVcsDriver, git),
      Effect.provideService(Settings.ServerSettingsService, {
        getSettings: Effect.succeed({
          ...DEFAULT_SERVER_SETTINGS,
          storageCleanup: {
            ...DEFAULT_SERVER_SETTINGS.storageCleanup,
            worktreeSettledAfterDays: 0,
          },
        }),
        subscribeChanges: Effect.succeed(Stream.empty),
      } as unknown as Settings.ServerSettingsService["Service"]),
      Effect.provideService(ProjectStore.ProjectStoreV2, {
        list: () => Effect.succeed([project]),
        listShells: () => Effect.succeed([project]),
      } as unknown as ProjectStore.ProjectStoreV2["Service"]),
      Effect.provideService(ProjectionStore.ProjectionStoreV2, {
        getShellSnapshot: () => Effect.succeed({ threads, archivedThreads: [] }),
        getThreadWorktreePaths: () =>
          Effect.succeed([{ threadId: threads[0]!.id, worktreePath: worktree }]),
        getThreadShell: () => Effect.succeed(threads[0]!),
      } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
      Effect.provideService(ThreadManagement.ThreadManagementService, {
        getShellSnapshot: () => Effect.succeed({ threads, archivedThreads: [] }),
        dispatch: () => Effect.succeed({ sequence: 0, storedEvents: [] }),
      } as unknown as ThreadManagement.ThreadManagementService["Service"]),
      Effect.provideService(GitWorkflowService.GitWorkflowService, {
        currentBranch: (cwd: string) =>
          command(cwd, ["branch", "--show-current"]).pipe(
            Effect.map((result) => result.stdout.trim() || null),
          ),
      } as unknown as GitWorkflowService.GitWorkflowService["Service"]),
      Effect.provideService(ProviderSessionManager.ProviderSessionManagerV2, {
        isLive: () => Effect.succeed(false),
      } as unknown as ProviderSessionManager.ProviderSessionManagerV2["Service"]),
      Effect.provideService(Orchestrator.OrchestratorV2, {
        streamDomainEvents: Stream.empty,
      } as unknown as Orchestrator.OrchestratorV2["Service"]),
      Effect.provideService(SqlClient.SqlClient, (() =>
        Effect.succeed([])) as unknown as SqlClient.SqlClient),
      Effect.provideService(GitManager.GitManager, {
        invalidateStatus: () => Effect.void,
        branchPullRequest: () => Effect.succeed(null),
      } as unknown as GitManager.GitManager["Service"]),
      // Mirrors the runner: a project without a runOnSettle script has nothing to run.
      Effect.provideService(ProjectSetupScriptRunner.ProjectSetupScriptRunner, {
        runForThread: (input) =>
          Effect.sync(() => {
            if (input.trigger !== "settle" || settle === null)
              return { status: "no-script" } as const;
            runs.started++;
            return {
              status: "started",
              scriptId: TEARDOWN.id,
              scriptName: TEARDOWN.name,
              scriptCommand: TEARDOWN.command,
              terminalId: "settle-teardown",
              cwd: input.worktreePath,
              async: true,
              completion: settle((args) =>
                command(input.worktreePath, args).pipe(Effect.orDie),
              ).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    runs.finished++;
                  }),
                ),
                Effect.as({ exitCode: 0, durationMs: 0 }),
              ),
            } as const;
          }),
      }),
      Effect.provideService(TerminalManager.TerminalManager, {
        listMetadata: Effect.succeed([]),
        close: () => Effect.void,
      } as unknown as TerminalManager.TerminalManager["Service"]),
      Effect.provideService(PendingSettleScripts.PendingSettleScripts, {
        has: () => false,
        track: () => (effect) => effect,
        unstarted: [],
        enqueue: () => Effect.void,
        settle: () => Effect.void,
      }),
      Effect.provideService(ServerActivation, Effect.never),
      Effect.provideService(TaskFolders.TaskFolders, {
        find: () => Effect.succeed(null),
      } as unknown as TaskFolders.TaskFolders["Service"]),
    );
    return {
      service: Context.get(context, StorageCleanup.StorageCleanup),
      fs,
      worktree,
      command,
      runs,
    };
  });

// A stack worktree hides its patched config.toml behind skip-worktree until its settle script
// restores it, so the hidden-edits check must wait for that script.
describe("storage cleanup runs the trusted settle script before the hidden-edits check", () => {
  it.effect("tears down and removes a worktree whose settle script clears the bit it set", () =>
    Effect.gen(function* () {
      const fixture = yield* settledCleanupFixture((git) =>
        Effect.gen(function* () {
          yield* git(["update-index", "--no-skip-worktree", "stack/config.toml"]);
          yield* git(["checkout", "--", "stack/config.toml"]);
        }),
      );
      yield* fixture.fs.writeFileString(`${fixture.worktree}/stack/config.toml`, "port = 1\n");
      yield* fixture.command(fixture.worktree, [
        "update-index",
        "--skip-worktree",
        "stack/config.toml",
      ]);
      expect((yield* fixture.service.runNow).entries[0]).toMatchObject({ outcome: "removed" });
      expect(fixture.runs.finished).toBe(1);
      expect(yield* fixture.fs.exists(fixture.worktree)).toBe(false);
    }).pipe(Effect.provide(layer), Effect.scoped),
  );

  it.effect("keeps a hidden edit the settle script leaves behind its bit", () =>
    Effect.gen(function* () {
      const fixture = yield* settledCleanupFixture(() => Effect.void);
      yield* fixture.fs.writeFileString(`${fixture.worktree}/tracked.txt`, "hidden edit\n");
      yield* fixture.command(fixture.worktree, ["update-index", "--skip-worktree", "tracked.txt"]);
      expect((yield* fixture.service.runNow).entries[0]).toMatchObject({
        outcome: "kept",
        reason: "Has hidden edits (tracked.txt)",
      });
      expect(fixture.runs.finished).toBe(1);
      expect(yield* fixture.fs.readFileString(`${fixture.worktree}/tracked.txt`)).toBe(
        "hidden edit\n",
      );
    }).pipe(Effect.provide(layer), Effect.scoped),
  );

  it.effect("keeps a hidden edit immediately when the project has no settle script", () =>
    Effect.gen(function* () {
      const fixture = yield* settledCleanupFixture(null);
      yield* fixture.fs.writeFileString(`${fixture.worktree}/tracked.txt`, "hidden edit\n");
      yield* fixture.command(fixture.worktree, ["update-index", "--skip-worktree", "tracked.txt"]);
      expect((yield* fixture.service.runNow).entries[0]).toMatchObject({
        outcome: "kept",
        reason: "Has hidden edits (tracked.txt)",
      });
      expect(fixture.runs.started).toBe(0);
      expect(yield* fixture.fs.readFileString(`${fixture.worktree}/tracked.txt`)).toBe(
        "hidden edit\n",
      );
      // The thread's Worktree kept chip shows it too, with no uncommitted files to count.
      expect(
        yield* fixture.service.zmLocalChanges(fixture.worktree, ProjectId.make("project-1")),
      ).toEqual({ files: 0 });
    }).pipe(Effect.provide(layer), Effect.scoped),
  );
});
