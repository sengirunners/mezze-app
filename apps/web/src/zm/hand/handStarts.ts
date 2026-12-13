import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { handOf } from "@t3tools/zm-client/hand";
import type { ZmDecision } from "@t3tools/zm-client/schema";
import { useSyncExternalStore } from "react";

import { useAtomCommand } from "~/state/use-atom-command";

import { zmAskHandStart } from "../state";

export type HandStart =
  | { readonly kind: "starting" }
  | { readonly kind: "started"; readonly threadId: string }
  | { readonly kind: "failed"; readonly message: string };

// Outlives the card's row: a press's start finishes after the held answer sends, often with the
// row gone, and the decided card shows how it went.
let starts: ReadonlyMap<string, HandStart> = new Map();
const listeners = new Set<() => void>();

const keyOf = (environmentId: string, askId: string) => `${environmentId}\u0000${askId}`;

function put(key: string, start: HandStart) {
  starts = new Map(starts).set(key, start);
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** How this page's last start of the ask's agent on `environmentId` went, if it tried one. */
export function useHandStart(environmentId: string, askId: string): HandStart | undefined {
  const key = keyOf(environmentId, askId);
  return useSyncExternalStore(subscribe, () => starts.get(key));
}

/** How this page's last start of an ask's agent went, outside React (an alert's check). */
export const handStartOf = (environmentId: string, askId: string) =>
  starts.get(keyOf(environmentId, askId));

/** `handStartOf` for a render: re-renders when any start changes. */
export function useHandStartOf(): (environmentId: string, askId: string) => HandStart | undefined {
  const now = useSyncExternalStore(subscribe, () => starts);
  return (environmentId, askId) => now.get(keyOf(environmentId, askId));
}

const failureText = (failure: unknown) =>
  typeof failure === "object" && failure !== null && "message" in failure
    ? String(failure.message)
    : String(failure);

/**
 * Starts the ask's agent on the environment whose key signed the answer. The server re-reads the
 * ask and refuses anything this Z3's key did not approve; a second start returns the same thread.
 */
export function useStartHand() {
  const start = useAtomCommand(zmAskHandStart, { label: "start my agent", reportFailure: false });
  return async (environmentId: EnvironmentId, askId: string, project: string) => {
    const key = keyOf(environmentId, askId);
    if (starts.get(key)?.kind === "starting") return;
    put(key, { kind: "starting" });
    const result = await start({ environmentId, input: { id: askId, project } });
    put(
      key,
      result._tag === "Success"
        ? { kind: "started", threadId: result.value.threadId }
        : { kind: "failed", message: failureText(squashAtomCommandFailure(result)) },
    );
  };
}

/**
 * The press path: after a signed yes to a hand card's choice, start its agent. Nothing else
 * starts one: a brief approved before an update is offered again (`unstartedHands`), not run.
 */
export function useStartHandAfterPress() {
  const start = useStartHand();
  return (environmentId: EnvironmentId, entry: ZmDecision, choice: string) => {
    const hand = entry.ask ? handOf(entry.ask) : undefined;
    if (!hand || !entry.ask || !entry.project_slug) return;
    if (hand.on.trim().toLowerCase() !== choice.trim().toLowerCase()) return;
    void start(environmentId, entry.ask.id, entry.project_slug);
  };
}
