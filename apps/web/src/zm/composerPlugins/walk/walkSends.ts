import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";

import { toastManager } from "~/components/ui/toast";
import { appAtomRegistry } from "~/rpc/atomRegistry";

import { deliverOutput, pluginErrorMessage, runPlugin } from "../bridge";
import type { ComposerDelivery } from "../types";

/** Matches apps/desktop/src/zm/plugins/walk; never rename. */
export const WALK_PLUGIN_ID = "walk";

export interface WalkSend {
  readonly dir: string;
  /** What the user asked for in the walk panel, after the handoff line. */
  readonly ask: string;
}

// Keyed by composer target: the walk panel asks, and that thread's composer fills its draft.
const sendsAtom = Atom.make<ReadonlyMap<string, WalkSend>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("zm:walk-sends"),
);

export function useWalkSend(targetKey: string): WalkSend | null {
  return useAtomValue(sendsAtom).get(targetKey) ?? null;
}

const read = () => appAtomRegistry.get(sendsAtom);
const set = (targetKey: string, send: WalkSend | null) => {
  const next = new Map(read());
  if (send === null) next.delete(targetKey);
  else next.set(targetKey, send);
  appAtomRegistry.set(sendsAtom, next);
};

export const sendWalkToComposer = (targetKey: string, send: WalkSend) => set(targetKey, send);

const delivering = new WeakSet<WalkSend>();

/** Run by the target's composer, which knows its attachment limit and draft. */
export async function deliverWalkSend(
  targetKey: string,
  send: WalkSend,
  maxBytes: number,
  deliver: (delivery: ComposerDelivery) => Promise<boolean>,
) {
  if (delivering.has(send)) return;
  delivering.add(send);
  try {
    const { runId, output } = await runPlugin(WALK_PLUGIN_ID, { ...send, maxBytes });
    await deliverOutput(runId, output, deliver, "Walk added to your message");
  } catch (error) {
    toastManager.add({
      type: "error",
      title: "Couldn't add the walk",
      description: pluginErrorMessage(error),
    });
  }
  if (read().get(targetKey) === send) set(targetKey, null);
}
