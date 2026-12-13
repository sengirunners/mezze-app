import {
  type MachineDecisions,
  type MergedDecisions,
  mergeDecisions,
} from "@t3tools/zm-client/merge";
import type { ZmDecisionList } from "@t3tools/zm-client/schema";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { environmentSummaries } from "../../state/presentation";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { zmDecisions, zmDecisionsBackground } from "../state";

type AllDecisions = MergedDecisions & {
  /** Each machine's last list read this session, kept after it disconnects. */
  readonly lists: ReadonlyMap<string, ZmDecisionList>;
};

/**
 * Every connected machine's Decisions list as one view (`mergeDecisions`): what badges, counts,
 * alerts and Home read. The primary polls every 30 s, the others every 120 s. A machine that
 * disconnects keeps its last list, marked unreadable, so its answered cards stay answered.
 */
export const allDecisionsAtom = Atom.make((get): AllDecisions => {
  const previous = Option.getOrUndefined(get.self<AllDecisions>())?.lists;
  const primary = get(primaryEnvironmentIdAtom);
  const connected = get(environmentSummaries.connectedEnvironmentIdsAtom);
  const ids = primary === null ? connected : [primary, ...connected.filter((id) => id !== primary)];
  const lists = new Map<string, ZmDecisionList>();
  const machines = ids.map((environmentId): MachineDecisions => {
    const family = environmentId === primary ? zmDecisions : zmDecisionsBackground;
    const result = get(family({ environmentId, input: {} }));
    const last =
      result._tag === "Success"
        ? result.value
        : result._tag === "Failure"
          ? (Option.getOrUndefined(result.previousSuccess)?.value ?? previous?.get(environmentId))
          : previous?.get(environmentId);
    if (last) lists.set(environmentId, last);
    return {
      environmentId,
      primary: environmentId === primary,
      list: last,
      unreadable: result._tag === "Failure",
    };
  });
  for (const [environmentId, list] of previous ?? []) {
    if (lists.has(environmentId)) continue;
    lists.set(environmentId, list);
    machines.push({ environmentId, primary: false, list, unreadable: true });
  }
  return { ...mergeDecisions(machines), lists };
}).pipe(Atom.withLabel("zm:all-decisions"));

export const useAllDecisions = () => useAtomValue(allDecisionsAtom);
