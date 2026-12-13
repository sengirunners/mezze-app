import type { ScopedThreadRef } from "@t3tools/contracts";

import { useEnvironmentQuery } from "~/state/query";

import { zmKeptWorktrees } from "../state";

/**
 * Uncommitted files keeping this finished thread's worktree (cleanup's rule); 0 when kept for
 * files git status does not list, null when not kept or the server cannot say. `recheck` has the
 * server check this thread on each read, so the open thread's line clears after a discard.
 */
export function useKeptWorktreeFiles(
  threadRef: ScopedThreadRef | null,
  finished: boolean,
  options?: { readonly recheck: boolean },
): number | null {
  const query = useEnvironmentQuery(
    threadRef && finished
      ? zmKeptWorktrees({
          environmentId: threadRef.environmentId,
          input: options?.recheck ? { threadId: threadRef.threadId } : {},
        })
      : null,
  );
  if (!threadRef || !finished) return null;
  return query.data?.threads.find((entry) => entry.threadId === threadRef.threadId)?.files ?? null;
}
