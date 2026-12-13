import { describe, expect, it } from "@effect/vitest";
import type { TerminalCloseInput } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";

import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import { zmWorktreeTeardownReason } from "./worktreeTeardown.ts";

const input = { threadId: "thread-1", projectId: "project-1", worktreePath: "/worktrees/feature" };
const started = (
  completion: Effect.Effect<ProjectSetupScriptRunner.ProjectSetupScriptCompletion>,
): ProjectSetupScriptRunner.ProjectSetupScriptRunnerResult => ({
  status: "started",
  scriptId: "teardown",
  scriptName: "Teardown",
  scriptCommand: "teardown",
  terminalId: "settle-teardown",
  cwd: input.worktreePath,
  async: true,
  completion,
});
const withRunner = (
  result: Effect.Effect<
    ProjectSetupScriptRunner.ProjectSetupScriptRunnerResult,
    ProjectSetupScriptRunner.ProjectSetupScriptRunnerError
  >,
  closed: string[] = [],
) =>
  zmWorktreeTeardownReason(input).pipe(
    Effect.provideService(ProjectSetupScriptRunner.ProjectSetupScriptRunner, {
      runForThread: () => result,
    }),
    Effect.provideService(TerminalManager.TerminalManager, {
      close: ({ terminalId }: TerminalCloseInput) =>
        Effect.sync(() => {
          closed.push(terminalId ?? "all");
        }),
    } as unknown as TerminalManager.TerminalManager["Service"]),
  );

describe("zmWorktreeTeardownReason", () => {
  it.effect.each([
    {
      name: "a project that was deleted",
      result: Effect.fail(
        new ProjectSetupScriptRunner.ProjectSetupScriptProjectNotFoundError(input),
      ),
      reason: "teardown unknown",
      closed: [],
    },
    {
      name: "a thread a fenced link started",
      result: Effect.succeed({ status: "skipped-for-link" } as const),
      reason: null,
      closed: [],
    },
    {
      name: "a shell that cannot report an exit code",
      result: Effect.fail(
        new ProjectSetupScriptRunner.ProjectSetupScriptUnsupportedShellError({ shell: "cmd.exe" }),
      ),
      reason: "teardown failed",
      closed: [],
    },
    {
      name: "a terminal that cannot open",
      result: Effect.fail(
        new ProjectSetupScriptRunner.ProjectSetupScriptOperationError({
          ...input,
          operation: "openTerminal",
          cause: new Error("pty"),
        }),
      ),
      reason: "teardown failed",
      closed: [],
    },
    {
      name: "a script that exits 0",
      result: Effect.succeed(started(Effect.succeed({ exitCode: 0, durationMs: 0 }))),
      reason: null,
      closed: [],
    },
    {
      name: "a script that exits 1",
      result: Effect.succeed(started(Effect.succeed({ exitCode: 1, durationMs: 0 }))),
      reason: "teardown failed",
      closed: ["settle-teardown"],
    },
  ])("returns $reason for $name", ({ result, reason, closed }) =>
    Effect.gen(function* () {
      const closedTerminals: string[] = [];
      expect(yield* withRunner(result, closedTerminals)).toBe(reason);
      expect(closedTerminals).toEqual(closed);
    }),
  );

  it.effect("closes the terminal of a script that outlasts the timeout", () =>
    Effect.gen(function* () {
      const closed: string[] = [];
      const run = yield* withRunner(Effect.succeed(started(Effect.never)), closed).pipe(
        Effect.forkChild,
      );
      yield* TestClock.adjust("10 minutes");
      expect(yield* Fiber.join(run)).toBe("teardown failed");
      expect(closed).toEqual(["settle-teardown"]);
    }),
  );
});
