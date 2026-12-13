import type { EnvironmentId } from "@t3tools/contracts";
import {
  type ApprovedHand,
  approvedHands,
  HAND_THREADS_MAX,
  type ZmAskHandThreads,
  unstartedHands,
} from "@t3tools/zm-client/hand";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import { allDecisionsAtom } from "../all/allDecisions";
import { zmApprover, zmAskHandThreads } from "../state";
import { handStartOf } from "./handStarts";

/** The most recently approved hands, as many as one server thread check reads. */
export const checkableHands = (approved: ReadonlyArray<ApprovedHand>) =>
  approved
    .toSorted((a, b) => (b.ask.decision?.time ?? "").localeCompare(a.ask.decision?.time ?? ""))
    .slice(0, HAND_THREADS_MAX);

/** The server's thread check for these asks: one atom per set, whatever their order. */
export const handThreadsQuery = (
  environmentId: EnvironmentId,
  approved: ReadonlyArray<ApprovedHand>,
) =>
  zmAskHandThreads({
    environmentId,
    input: { ids: [...new Set(approved.map((entry) => entry.ask.id))].toSorted() },
  });

/** `unstartedHands`, with what the server says exists and what this page started. */
export function unstartedAt(
  approved: ReadonlyArray<ApprovedHand>,
  threads: ZmAskHandThreads,
  startedHere: (askId: string) => boolean,
): ReadonlyArray<ApprovedHand> {
  const existing = new Set(threads.existing);
  return unstartedHands(approved, (askId) => existing.has(askId) || startedHere(askId));
}

// A yes this recent belongs to its own press, whose start may still be on its way.
const FRESH_MS = 2 * 60_000;

/**
 * The launch alert's list for `environmentId`, from its own Decisions read: null until the key and
 * the server's thread check are in. Asks this page tried to start, or just approved, are left to
 * their card.
 */
const alertListAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlyArray<ApprovedHand> | null => {
    const approver = AsyncResult.getOrElse(
      get(zmApprover({ environmentId, input: {} })),
      () => null,
    );
    const list = get(allDecisionsAtom).lists.get(environmentId);
    if (approver === null || list === undefined) return null;
    const approved = checkableHands(approvedHands(list.decisions, approver));
    if (approved.length === 0) return [];
    const threads = get(handThreadsQuery(environmentId, approved));
    if (threads._tag !== "Success") return null;
    const now = Date.now();
    return unstartedAt(
      approved,
      threads.value,
      (askId) => handStartOf(environmentId, askId) !== undefined,
    ).filter((entry) => !(now - Date.parse(entry.ask.decision?.time ?? "") < FRESH_MS));
  }).pipe(Atom.withLabel(`zm:unstarted-hands-alert:${environmentId}`)),
);

/**
 * Calls `offer` once per page load with the hand asks `environmentId`'s key approved whose agent
 * never started there: a yes signed before this build had hand start, then an update.
 */
export function watchUnstartedHands(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  offer: (entries: ReadonlyArray<ApprovedHand>) => void,
): () => void {
  const offered = new Set<string>();
  const listAtom = alertListAtom(environmentId);
  const look = () => {
    const fresh = (registry.get(listAtom) ?? []).filter((entry) => !offered.has(entry.ask.id));
    for (const entry of fresh) offered.add(entry.ask.id);
    if (fresh.length > 0) offer(fresh);
  };
  const stop = registry.subscribe(listAtom, look);
  look();
  return stop;
}
