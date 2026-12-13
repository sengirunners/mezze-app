import type { ScopedThreadRef } from "@t3tools/contracts";
import { keptWorktreeDetail } from "@t3tools/zm-client/keptWorktrees";

import { Button } from "~/components/ui/button";
import { useDiffPanelStore } from "~/diffPanelStore";

import { useKeptWorktreeFiles } from "./useKeptWorktreeFiles";

/**
 * Thread header slot: one line under the header while cleanup keeps a finished thread's worktree
 * for local changes. Review changes opens the changes panel on Uncommitted, the files the line
 * counts; committing or discarding them lets the next cleanup remove the worktree.
 */
export function ZmKeptWorktreeLine(props: {
  threadRef: ScopedThreadRef | null;
  finished: boolean;
  onReviewChanges: () => void;
}) {
  const files = useKeptWorktreeFiles(props.threadRef, props.finished, { recheck: true });
  if (files === null || props.threadRef === null) return null;
  const threadRef = props.threadRef;
  const reviewChanges = () => {
    // The panel opener picks the branch view; the line counts uncommitted files.
    props.onReviewChanges();
    useDiffPanelStore.getState().selectGitScope(threadRef, "unstaged");
  };
  return (
    <div
      data-kept-worktree-line
      className="flex min-h-9 shrink-0 items-center gap-2 border-b border-border bg-background px-3 text-xs text-muted-foreground sm:px-5"
    >
      <span className="min-w-0 flex-1 truncate">Worktree kept · {keptWorktreeDetail(files)}</span>
      <Button size="xs" variant="outline" onClick={reviewChanges}>
        Review changes
      </Button>
    </div>
  );
}
