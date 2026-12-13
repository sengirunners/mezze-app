/**
 * Keeps a worktree whose index marks any entry assume-unchanged or skip-worktree: git status and
 * worktree remove both miss edits there. Seam: storageCleanup `localChangesReason`.
 */
import type { ProjectId, ProjectScript, ServerSettings } from "@t3tools/contracts";
import { resolveProjectScripts, settleProjectScript } from "@t3tools/shared/projectScripts";
import * as Effect from "effect/Effect";

import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

/**
 * Whether the first check waits for the removal boundary: the user's runOnSettle script runs
 * before it and may clear a bit it set on a file it patched. Accepted risk: a script
 * that restores a flagged file discards its hidden edit first; any bit left still keeps the tree.
 */
export const zmHiddenEditsAwaitSettle = (
  settings: ServerSettings,
  project: { readonly id: ProjectId; readonly scripts: readonly ProjectScript[] } | undefined,
) =>
  project !== undefined && settleProjectScript(resolveProjectScripts(settings, project)) !== null;

const MAX_FLAGGED_ENTRIES = 10_000;

/** Returns the reason to keep the worktree at `cwd`, or null when no index entry hides edits. */
export const zmWorktreeHiddenEditsReason = Effect.fn("ZmWorktreeHiddenEdits.reason")(function* (
  git: GitVcsDriver.GitVcsDriver["Service"],
  cwd: string,
) {
  const sparse =
    (yield* git.execute({
      operation: "ZmWorktreeHiddenEdits",
      cwd,
      args: ["config", "--type=bool", "--default=false", "core.sparseCheckout"],
    })).stdout.trim() === "true";
  // A sparse checkout flags every file outside its cone skip-worktree, and Git (2.37+) unflags
  // the ones it finds on disk, so there `S` says nothing about edits.
  const hiddenTag = sparse ? /^[a-z]$/ : /^(?:S|[a-z])$/;
  const flagged: string[] = [];
  let overflow = false;
  yield* git.execute({
    operation: "ZmWorktreeHiddenEdits",
    cwd,
    // Not -z: only newline output streams line by line past the output limit; git C-quotes names
    // that hold a newline, and a quoted name still reads as flagged.
    args: ["-c", "core.quotePath=false", "ls-files", "-v"],
    maxOutputBytes: 64 * 1024,
    appendTruncationMarker: true,
    keepLineCallbacksAfterTruncation: true,
    progress: {
      onStdoutLine: (line) =>
        Effect.sync(() => {
          if (!hiddenTag.test(line.charAt(0))) return;
          if (flagged.length < MAX_FLAGGED_ENTRIES) flagged.push(line.slice(2));
          else overflow = true;
        }),
    },
  });
  if (overflow) return "hidden tracked files exceed the inspection limit";
  return flagged[0] === undefined ? null : `has hidden edits (${flagged[0]})`;
});
