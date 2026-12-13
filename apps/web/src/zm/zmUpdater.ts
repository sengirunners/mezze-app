import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useSyncExternalStore } from "react";

import { toastManager } from "~/components/ui/toast";
import { ensureLocalApi } from "~/localApi";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentShell } from "~/state/shell";
import { environmentThreadShells } from "~/state/threads";

type Phase = "idle" | "checking" | "building" | "up-to-date" | "ready" | "installing" | "failed";

export interface ZmUpdaterState {
  readonly supported: boolean;
  readonly auto: boolean;
  readonly version: string;
  readonly commit: string | null;
  readonly phase: Phase;
  readonly lastCheckAt: number | null;
  readonly readyCommit: string | null;
  readonly message: string | null;
}

/** `window.z3Updater`, exposed by `apps/desktop/src/zm/updater/preload.ts`. */
export interface ZmUpdaterBridge {
  readonly get: () => Promise<ZmUpdaterState>;
  readonly setAuto: (auto: boolean) => Promise<ZmUpdaterState>;
  readonly check: () => Promise<ZmUpdaterState>;
  readonly restart: () => Promise<ZmUpdaterState>;
  readonly onState: (listener: (state: ZmUpdaterState) => void) => () => void;
  /** The app menu's Check for Updates found a ready build: restart as the sidebar's button does. */
  readonly onRestartRequest?: (listener: () => void) => () => void;
  readonly reportHealthy: () => Promise<void>;
}

export const zmUpdaterBridge = (): ZmUpdaterBridge | null =>
  typeof window === "undefined"
    ? null
    : ((window as unknown as { z3Updater?: ZmUpdaterBridge }).z3Updater ?? null);

let current: ZmUpdaterState | null = null;
const listeners = new Set<() => void>();
const publish = (state: ZmUpdaterState) => {
  current = state;
  for (const listener of listeners) listener();
};

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useZmUpdater = () => useSyncExternalStore(subscribe, () => current);

/** A built update waits and nothing is replacing it: checks and failed checks leave it installable. */
export const canRestartToUpdate = (state: ZmUpdaterState | null): state is ZmUpdaterState =>
  state !== null &&
  state.supported &&
  state.readyCommit !== null &&
  state.phase !== "building" &&
  state.phase !== "installing";

const turnRuns = (thread: OrchestrationV2ThreadShell) =>
  thread.activeRunId !== null && thread.deletedAt === null;

/**
 * Turns running on this app's own server, which a restart would stop: 0 with no local server,
 * null while its threads don't reflect the server yet (a reloaded window, a server not up).
 */
const runningTurnsAtom = Atom.make((get): number | null => {
  const primary = get(primaryEnvironmentIdAtom);
  if (primary === null) return 0;
  if (get(environmentShell.statusAtom(primary)) !== "live") return null;
  return get(environmentThreadShells.environmentThreadsAtom(primary)).filter(turnRuns).length;
}).pipe(Atom.withLabel("zm:updater-running-turns"));

/** The restart prompt: running turns stop on a restart, so the person sees how many first. */
const restartPrompt = (running: number | null) => {
  const turns =
    running === null
      ? "Mezze can't tell whether an agent turn is running right now; a running turn would stop. "
      : running > 0
        ? `${running === 1 ? "An agent turn is" : `${running} agent turns are`} running. Restarting stops ${running === 1 ? "it" : "them"}. `
        : "";
  return `Restart Mezze to install the update?\n\n${turns}Mezze reopens on the new version, or on this one if the new one does not start.`;
};

export async function restartToUpdate(): Promise<void> {
  const bridge = zmUpdaterBridge();
  if (!bridge) return;
  const confirmed = await ensureLocalApi().dialogs.confirm(
    restartPrompt(appAtomRegistry.get(runningTurnsAtom)),
  );
  if (!confirmed) return;
  publish(await bridge.restart());
}

export const runUpdaterAction = (run: (bridge: ZmUpdaterBridge) => Promise<ZmUpdaterState>) => {
  const bridge = zmUpdaterBridge();
  if (!bridge) return Promise.resolve();
  return run(bridge).then(publish);
};

/**
 * Mirrors the desktop updater's state and offers a restart once, when a build becomes ready; the
 * sidebar's Restart to update (`ZmUpdateReady`) stays until it installs.
 */
export function startZmUpdater(): () => void {
  const bridge = zmUpdaterBridge();
  if (!bridge) return () => {};
  let offered: string | null = null;
  const onState = (state: ZmUpdaterState) => {
    publish(state);
    if (state.phase !== "ready" || state.readyCommit === null || offered === state.readyCommit)
      return;
    offered = state.readyCommit;
    const id = toastManager.add({
      type: "info",
      title: "Mezze update ready",
      description: "Restart when you are ready to install it.",
      actionProps: {
        children: "Restart",
        onClick: () => {
          toastManager.close(id);
          void restartToUpdate();
        },
      },
    });
  };
  const stop = bridge.onState(onState);
  const stopRequests = bridge.onRestartRequest?.(() => void restartToUpdate()) ?? (() => {});
  void bridge.get().then(onState, () => undefined);
  return () => {
    stop();
    stopRequests();
  };
}
