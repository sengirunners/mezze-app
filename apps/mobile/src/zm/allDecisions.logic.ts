import type { EnvironmentId } from "@t3tools/contracts";
import {
  type MachineDecisions,
  type MergedDecisions,
  mergeDecisions,
} from "@t3tools/zm-client/merge";
import type { ZmDecisionList } from "@t3tools/zm-client/schema";

export type PhoneRead = Omit<MachineDecisions, "primary"> & { readonly pending?: boolean };

export type AllDecisions = MergedDecisions & {
  readonly complete: boolean;
  /** Each Mac's last list read while Home was open, kept after it disconnects. */
  readonly lists: ReadonlyMap<string, ZmDecisionList>;
  /**
   * The phone has no Mac of its own, so its base is the connected Z3 with the lowest environment
   * id: the same whatever order the Macs connect in. It also sends the phone's card pushes.
   */
  readonly base: EnvironmentId | undefined;
};

/**
 * The merge from each connected Z3's read: the base is the lowest id among Macs that have given a
 * list, and a Mac in `previous` that is no longer read keeps its last list, marked unreadable.
 */
export function phoneDecisions(
  read: ReadonlyArray<PhoneRead>,
  previous: ReadonlyMap<string, ZmDecisionList> | undefined,
): AllDecisions {
  const base = read
    .filter((machine) => machine.list !== undefined)
    .map((machine) => machine.environmentId)
    .sort()[0];
  const lists = new Map<string, ZmDecisionList>();
  const machines: Array<MachineDecisions> = read.map((machine) => {
    if (machine.list) lists.set(machine.environmentId, machine.list);
    return {
      ...machine,
      primary: machine.environmentId === base,
      unreadable: machine.unreadable || Boolean(machine.list?.skipped?.length),
    };
  });
  for (const [environmentId, list] of previous ?? []) {
    if (lists.has(environmentId)) continue;
    lists.set(environmentId, list);
    machines.push({ environmentId, primary: false, list, unreadable: true });
  }
  const merged = mergeDecisions(machines);
  return {
    ...merged,
    complete:
      merged.mine !== undefined &&
      merged.problems.length === 0 &&
      read.every((machine) => !machine.pending && machine.list !== undefined),
    lists,
    base: base as EnvironmentId | undefined,
  };
}
