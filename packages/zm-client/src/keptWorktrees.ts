import * as Schema from "effect/Schema";

/**
 * Settled or archived threads whose worktree storage cleanup keeps for local changes, by cleanup's
 * own rule. `files` is what git status lists; 0 means it keeps the tree for something the changes
 * panel does not list (hidden or ignored files, or more changes than it inspects).
 */
export const ZmKeptWorktrees = Schema.Struct({
  threads: Schema.Array(Schema.Struct({ threadId: Schema.String, files: Schema.Number })),
});
export type ZmKeptWorktrees = typeof ZmKeptWorktrees.Type;

/** With a thread, the server checks that thread again before it answers. */
export const ZmKeptWorktreesInput = Schema.Struct({ threadId: Schema.optional(Schema.String) });
export type ZmKeptWorktreesInput = typeof ZmKeptWorktreesInput.Type;

/** What keeps it, after "Worktree kept": the chip's screen reader text and the header line. */
export const keptWorktreeDetail = (files: number): string =>
  files === 0
    ? "local changes the changes panel may not list"
    : `${files} uncommitted ${files === 1 ? "file" : "files"}`;
