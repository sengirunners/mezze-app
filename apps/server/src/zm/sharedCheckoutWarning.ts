import type {
  EnvironmentId,
  NodeId,
  OrchestratorMcpDelegateTaskResult,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

export const SHARED_CHECKOUT_WARNING =
  'Another child of this thread is working in this checkout. If both edit files, cancel this task and delegate it again with isolation "worktree" and a new clientRequestId.';
export const SHARED_ENVIRONMENT_WARNING =
  "Another child of this thread is working in that environment. If both edit the same checkout, cancel this task and delegate it again once the other finishes.";

const WORKING = new Set(["pending", "running", "waiting"]);
const ENDED = new Set(["completed", "failed", "cancelled", "interrupted"]);

/**
 * zm-a38w: two children in one checkout clobber each other's edits. The warning for a new task
 * when a child of the same thread that started before it still works there; whether either edits
 * is the agent's call, so this never refuses, and a failed read warns of nothing.
 */
export const sharedCheckoutWarning = Effect.fn("zm.sharedCheckoutWarning")(function* (
  threads: ThreadManagementService.ThreadManagementService["Service"],
  parentThreadId: ThreadId,
  taskId: NodeId,
  checkout:
    | { readonly worktreePath: string | null; readonly isolation?: "shared" | "worktree" }
    | { readonly environmentId: EnvironmentId },
) {
  if ("isolation" in checkout && checkout.isolation === "worktree") return undefined;
  return yield* Effect.gen(function* () {
    const { subagents } = yield* threads.getThreadRecords(parentThreadId, ["subagents"], {
      omitSettledSubagents: true,
    });
    const startedAt = subagents.find((task) => task.id === taskId)?.startedAt ?? null;
    const before = subagents.filter(
      (task) =>
        task.origin === "app_owned" &&
        task.id !== taskId &&
        WORKING.has(task.status) &&
        (startedAt === null ||
          task.startedAt === null ||
          !DateTime.isGreaterThan(task.startedAt, startedAt)),
    );
    if ("environmentId" in checkout) {
      return before.some((task) => task.remoteChild?.environmentId === checkout.environmentId)
        ? SHARED_ENVIRONMENT_WARNING
        : undefined;
    }
    for (const task of before) {
      if (task.childThreadId === null) continue;
      const shell = yield* threads
        .getThreadShell(task.childThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (shell !== null && shell.worktreePath === checkout.worktreePath) {
        return SHARED_CHECKOUT_WARNING;
      }
    }
    return undefined;
  }).pipe(Effect.orElseSucceed(() => undefined));
});

/** Puts the warning ahead of the result's next step while the task still runs. */
export const withSharedCheckoutWarning = (
  result: OrchestratorMcpDelegateTaskResult,
  warning: string | undefined,
): OrchestratorMcpDelegateTaskResult =>
  warning === undefined || ENDED.has(result.status)
    ? result
    : { ...result, next: result.next === undefined ? warning : `${warning} ${result.next}` };
