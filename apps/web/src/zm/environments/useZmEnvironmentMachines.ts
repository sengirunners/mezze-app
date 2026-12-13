import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { zmSelfMachine } from "../state";

interface SelfMachines {
  readonly machines: ReadonlyMap<string, string>;
  /** A connected environment has not named its machine yet, not even from the disk cache. */
  readonly pending: boolean;
}

const selfMachinesAtom = Atom.family((key: string) =>
  Atom.make((get): SelfMachines => {
    const machines = new Map<string, string>();
    let pending = false;
    for (const [id, connected] of JSON.parse(key) as ReadonlyArray<[string, boolean]>) {
      // A query whose environment is down answers from its disk cache, or waits.
      const result = get(zmSelfMachine({ environmentId: EnvironmentId.make(id), input: {} }));
      const local = AsyncResult.getOrElse(result, () => null)?.machines.find(
        (machine) => machine.local,
      );
      if (local !== undefined) machines.set(id, local.machine);
      else if (connected && result._tag === "Initial") pending = true;
    }
    return { machines, pending };
  }).pipe(Atom.withLabel(`zm-self-machines:${key}`)),
);

/**
 * The zm machine each saved environment runs on, as that environment's own zm names it. zm
 * presence names an environment only where zm started its Z3; this also covers one started by
 * hand. One without zm, or that refuses, is left out.
 */
export function useZmEnvironmentMachines(
  askingEnvironmentId: string | null,
  environments: ReadonlyArray<{
    readonly environmentId: string;
    readonly connection: { readonly phase: string };
  }>,
): SelfMachines {
  const key = environments
    .filter((environment) => environment.environmentId !== askingEnvironmentId)
    .map((environment) => [environment.environmentId, environment.connection.phase === "connected"])
    .toSorted(([left], [right]) => String(left).localeCompare(String(right)));
  return useAtomValue(selfMachinesAtom(JSON.stringify(key)));
}
