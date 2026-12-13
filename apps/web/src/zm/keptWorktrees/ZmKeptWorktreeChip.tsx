import type { ScopedThreadRef } from "@t3tools/contracts";
import { keptWorktreeDetail } from "@t3tools/zm-client/keptWorktrees";

import { Badge } from "~/components/ui/badge";

import { useKeptWorktreeFiles } from "./useKeptWorktreeFiles";

/**
 * Sidebar row slot: a settled or archived thread whose worktree cleanup keeps for local changes.
 * The row's own label hides its text, so the row points `aria-describedby` at `id`.
 */
export function ZmKeptWorktreeChip(props: {
  threadRef: ScopedThreadRef;
  finished: boolean;
  id?: string;
}) {
  const files = useKeptWorktreeFiles(props.threadRef, props.finished);
  if (files === null) return null;
  const detail = keptWorktreeDetail(files);
  return (
    <Badge id={props.id} variant="warning" size="sm" title={`Worktree kept · ${detail}`}>
      Worktree kept<span className="sr-only"> · {detail}</span>
    </Badge>
  );
}
