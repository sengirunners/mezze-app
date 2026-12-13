/**
 * Z3's hold on upstream's auto-settlement (the seam in ThreadSettlementService.ts): a finished run
 * still waiting on its owner's answer or a promised wait (`@t3tools/zm-client/closingQuestions`),
 * or on a Monitor the provider reports running, which wakes the thread when it fires.
 */
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import type { ClosingQuestions, ClosingThread } from "@t3tools/zm-client/closingQuestions";
import * as Effect from "effect/Effect";

let closing: ClosingQuestions | undefined;

export const registerClosingQuestions = (value: ClosingQuestions) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      closing = value;
    }),
    () =>
      Effect.sync(() => {
        if (closing === value) closing = undefined;
      }),
  );

// Upstream holds a Monitor only once the agent marks it awaited. A background command still
// settles: it is usually a dev server. Ending the provider session drops either from the roster.
export const zmHoldsSettlement = (
  thread: ClosingThread & Pick<OrchestrationV2ThreadShell, "pendingBackgroundTasks">,
): boolean =>
  (thread.pendingBackgroundTasks ?? []).some((task) => task.kind === "monitor") ||
  closing?.holds(thread) === true;

/** Waits, a few minutes at most, for the closing check of a run that just finished. */
export const whenClosingChecked = (threadId: string, runId: string) =>
  closing === undefined
    ? Effect.void
    : closing.whenChecked(threadId, runId).pipe(Effect.timeout("3 minutes"), Effect.ignore);
