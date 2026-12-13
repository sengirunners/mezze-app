import type { EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { environmentPresentations } from "../state/presentation";
import { type AllDecisions, type PhoneRead, phoneDecisions } from "./allDecisions.logic";
import { zmDecisions } from "./state";
import { zmFailure } from "./zmPlainErrors";

/**
 * Every connected Mac's Decisions list as one view (`mergeDecisions`, as on the desktop), read
 * only while `visible` (Home on screen), so nothing polls in the background. A Mac that is not a
 * Z3 is left out; one that disconnects keeps its last list, marked unreadable.
 */
export const zmAllDecisions = Atom.family((visible: boolean) =>
  Atom.make((get): AllDecisions => {
    const previous = Option.getOrUndefined(get.self<AllDecisions>())?.lists;
    const ids: Array<EnvironmentId> = [];
    const read: Array<PhoneRead> = [];
    if (visible) {
      for (const [environmentId, presentation] of get(environmentPresentations.presentationsAtom)) {
        if (presentation.connection.phase === "connected" && presentation.serverConfig !== null)
          ids.push(environmentId);
        else if (!previous?.has(environmentId))
          read.push({ environmentId, list: undefined, unreadable: true });
      }
    }
    for (const environmentId of ids) {
      const result = get(zmDecisions({ environmentId, input: {} }));
      const failed = result._tag === "Failure";
      const last =
        result._tag === "Success"
          ? result.value
          : failed
            ? (Option.getOrUndefined(result.previousSuccess)?.value ?? previous?.get(environmentId))
            : previous?.get(environmentId);
      // Not a Z3 (upstream T3 Code answers without zm's handler): not part of Decisions.
      if (failed && last === undefined && zmFailure(Cause.squash(result.cause)).kind === "not-z3")
        continue;
      read.push({
        environmentId,
        list: last,
        unreadable: failed,
        pending: result.waiting || result._tag === "Initial",
      });
    }
    return phoneDecisions(read, visible ? previous : undefined);
  }).pipe(Atom.withLabel(`environment-data:zm:all-decisions:${visible}`)),
);
