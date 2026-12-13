/**
 * Whether a cleanup report's worktree belongs to a finished thread: deleted, archived, settled, or
 * a subagent settled through its parent (`settlementChain` is non-empty then), and not running.
 * Clients count kept worktrees by this flag, never by the report's reason text.
 */
export function zmWorktreeThreadSettled(input: {
  readonly deleted: boolean;
  readonly archivedAt: unknown;
  readonly settlementChain: ReadonlyArray<unknown>;
  readonly idle: boolean;
}): boolean {
  return (
    input.idle && (input.deleted || input.archivedAt != null || input.settlementChain.length > 0)
  );
}
