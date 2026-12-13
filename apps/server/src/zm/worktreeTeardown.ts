/**
 * Z3's teardown before storage cleanup removes a worktree (the seam in storageCleanup.ts): the
 * project's settle script must exit 0 in the worktree, meaning nothing it started there still
 * runs. Upstream runs it only when a thread settles, and never waits for it.
 */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as TerminalManager from "../terminal/Manager.ts";

// Long enough for a container stack to stop; a script still running after this keeps the worktree.
const WORKTREE_TEARDOWN_TIMEOUT = "10 minutes";

/** Runs the settle script and waits for it; returns the reason to keep the worktree, or null. */
export const zmWorktreeTeardownReason = Effect.fn("ZmWorktreeTeardown.run")(
  function* (input: {
    readonly threadId: string;
    readonly projectId: string;
    readonly worktreePath: string;
  }) {
    const scripts = yield* ProjectSetupScriptRunner.ProjectSetupScriptRunner;
    const terminals = yield* TerminalManager.TerminalManager;
    const run = yield* scripts
      .runForThread({ ...input, trigger: "settle", observeCompletion: {} })
      // A deleted project's settle script is unknown, so its stack may still run: keep the worktree.
      .pipe(
        Effect.catchTags({
          ProjectSetupScriptProjectNotFoundError: () =>
            Effect.succeed({ status: "project-not-found" } as const),
        }),
      );
    if (run.status === "project-not-found") return "teardown unknown";
    // A thread a fenced link started never runs project scripts, so it removes as before.
    if (run.status !== "started") return null;
    const completion =
      run.completion === undefined
        ? Option.none()
        : yield* run.completion.pipe(Effect.timeoutOption(WORKTREE_TEARDOWN_TIMEOUT));
    if (Option.isSome(completion) && completion.value.exitCode === 0) return null;
    yield* Effect.logWarning("worktree teardown failed; keeping the worktree", {
      threadId: input.threadId,
      worktreePath: input.worktreePath,
      terminalId: run.terminalId,
      exitCode: Option.isSome(completion) ? completion.value.exitCode : "timed out",
    });
    // Left open, the script's terminal would make later sweeps report "Open terminal" instead.
    yield* terminals
      .close({ threadId: input.threadId, terminalId: run.terminalId })
      .pipe(Effect.ignore);
    return "teardown failed";
  },
  (effect, input) =>
    effect.pipe(
      Effect.catch((error) =>
        Effect.logWarning("worktree teardown could not run; keeping the worktree", {
          threadId: input.threadId,
          worktreePath: input.worktreePath,
          error: error.message,
        }).pipe(Effect.as("teardown failed")),
      ),
    ),
);
