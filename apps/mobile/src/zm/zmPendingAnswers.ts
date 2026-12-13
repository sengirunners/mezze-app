import * as Effect from "effect/Effect";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { createPendingAnswers, type PendingAnswer } from "@t3tools/zm-client/pendingAnswers";
import type { ZmDecisionList } from "@t3tools/zm-client/schema";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { appAtomRegistry } from "../state/atom-registry";
import { zmDecisions, zmDecisionsChanged } from "./state";

export interface PendingSnapshot {
  readonly choice: string;
}

export type PendingAnswerEntry = PendingAnswer<PendingSnapshot>;

/** The phone's one store of held answers: it outlives the card, so leaving the screen keeps the timer. */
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

// Backgrounded, Undo is out of reach: send now. Never "inactive": on iOS that is also Control Center,
// the notification shade and the app switcher, which would send early.
AppState.addEventListener("change", (state) => {
  if (state === "background") pendingAnswers.flushAll();
});

export const usePendingAnswers = (): ReadonlyArray<PendingAnswerEntry> =>
  useSyncExternalStore(pendingAnswers.subscribe, pendingAnswers.entries);

/** The pending answer for this exact card. */
export function usePendingAnswer(
  environmentId: EnvironmentId,
  askId: string,
): PendingAnswerEntry | undefined {
  return usePendingAnswers().find(
    (entry) => entry.environmentId === environmentId && entry.id === askId,
  );
}

const EMPTY_ATOM = Atom.make(AsyncResult.initial<never, never>(false));

// Keeps the result's identity, so the effect below runs once per read, not once per render.
const settledRead = <A, E>(result: AsyncResult.AsyncResult<A, E>) =>
  result._tag === "Success" && !result.waiting ? result : null;

/** Tells the store which asks zm lists as open now, so a list cached from before a send never offers them. */
export function useReportOpenAsks(
  environmentId: EnvironmentId,
  atom: Atom.Atom<AsyncResult.AsyncResult<ZmDecisionList, unknown>> | null,
) {
  const read = useAtomValue(atom ?? EMPTY_ATOM, settledRead);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the held-answer store, outside React, what zm lists as open now
  useEffect(() => {
    if (read === null) return;
    pendingAnswers.read(environmentId, read.timestamp, read.value.decisions);
  }, [environmentId, read]);
}
