import * as Effect from "effect/Effect";
import type { EnvironmentId } from "@t3tools/contracts";
import { AtomRegistry } from "effect/reactivity";
import { createPendingAnswers, type PendingAnswer } from "@t3tools/zm-client/pendingAnswers";
import { useSyncExternalStore } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";

import { zmDecisions, zmDecisionsChanged } from "./state";
import type { TriageEntry } from "./zmDecisions.logic";

/**
 * The choice held, and the Decisions row that keeps its slot while it is held, even if the ask
 * leaves the open list or the panel is hidden. The thread's closing question holds no row.
 */
export interface PendingSnapshot {
  readonly choice: string;
  readonly row?: TriageEntry;
}

export type PendingAnswerEntry = PendingAnswer<PendingSnapshot>;

export const pendingAnswers = createPendingAnswers<PendingSnapshot>({
  delayMs: 5_000,
  setTimer: (run, delayMs) => setTimeout(run, delayMs),
  clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  now: Date.now,
  readBeforeCommit: async (id) => {
    const atom = zmDecisions({ environmentId: id as EnvironmentId, input: {} });
    appAtomRegistry.refresh(atom);
    const list = await Effect.runPromise(
      AtomRegistry.getResult(appAtomRegistry, atom, { suspendOnWaiting: true }),
    );
    return list.decisions;
  },
  onCommitted: () => appAtomRegistry.update(zmDecisionsChanged, (count) => count + 1),
});

export const usePendingAnswers = (): ReadonlyArray<PendingAnswerEntry> =>
  useSyncExternalStore(pendingAnswers.subscribe, pendingAnswers.entries);

/** The pending answer for this exact card. */
export function usePendingAnswer(
  environmentId: string,
  askId: string,
): PendingAnswerEntry | undefined {
  const entries = usePendingAnswers();
  return entries.find((entry) => entry.environmentId === environmentId && entry.id === askId);
}
