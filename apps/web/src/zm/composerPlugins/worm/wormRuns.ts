import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";

import { toastManager } from "~/components/ui/toast";
import { appAtomRegistry } from "~/rpc/atomRegistry";

import {
  type PluginEvent,
  type PluginOutput,
  deliverOutput,
  pluginBridge,
  pluginErrorMessage,
} from "../bridge";
import { type LiveLanesSetup, startLiveLanes, stopLiveLanes } from "../../liveLanes/liveLanes";
import type { ComposerDelivery } from "../types";

export const WORM_PLUGIN_ID = "worm";

/** Worm records the screen, clicks and console; a diatribe is the same run with only your voice. */
export type WormMode = "worm" | "diatribe";

export interface WormInclude {
  readonly transcript: boolean;
  readonly screenshots: boolean;
  readonly video: boolean;
}

export type WormRun =
  | { readonly phase: "starting"; readonly mode: WormMode }
  | {
      readonly phase: "recording";
      readonly mode: WormMode;
      readonly runId: string;
      readonly startedAt: number;
    }
  | {
      readonly phase: "processing";
      readonly mode: WormMode;
      readonly runId: string;
      readonly step: string;
    }
  | {
      readonly phase: "ready";
      readonly mode: WormMode;
      readonly runId: string;
      readonly output: PluginOutput;
    };

// Keyed by composer target, so a run finishes into the thread it started in even after you leave.
const runsAtom = Atom.make<ReadonlyMap<string, WormRun>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("zm:worm-runs"),
);

export function useWormRun(targetKey: string): WormRun | null {
  return useAtomValue(runsAtom).get(targetKey) ?? null;
}

const read = () => appAtomRegistry.get(runsAtom);
const set = (targetKey: string, run: WormRun | null) => {
  const next = new Map(read());
  if (run === null) next.delete(targetKey);
  else next.set(targetKey, run);
  appAtomRegistry.set(runsAtom, next);
};
const keyOf = (runId: string) => {
  for (const [key, run] of read()) if ("runId" in run && run.runId === runId) return key;
  return null;
};

// Worm records the microphone itself, for a worm and a diatribe alike, and transcribes it after
// the stop, so suggestions listen on a second stream of the same microphone, only for the run's
// length.
const listens = new Map<string, MediaStream>();
const releaseMic = (runId: string) => {
  const listen = listens.get(runId);
  listens.delete(runId);
  for (const track of listen?.getTracks() ?? []) track.stop();
};

const openListenStream = () =>
  navigator.mediaDevices
    .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    .catch(() => null);

const label = (mode: WormMode) => (mode === "worm" ? "Worm recording" : "Diatribe");

const onEvent = (event: PluginEvent) => {
  const key = keyOf(event.runId);
  const run = key === null ? null : read().get(key);
  if (key === null || !run || run.phase === "starting") return;
  if (event.type === "progress") {
    if (run.phase === "recording") {
      // Stopped in Worm's own window rather than here.
      void stopLiveLanes(key);
      releaseMic(event.runId);
      set(key, { phase: "processing", mode: run.mode, runId: run.runId, step: event.step });
    } else if (run.phase === "processing") set(key, { ...run, step: event.step });
  } else if (event.type === "done") {
    void stopLiveLanes(key);
    releaseMic(event.runId);
    set(key, { phase: "ready", mode: run.mode, runId: event.runId, output: event.output });
  } else {
    void stopLiveLanes(key);
    releaseMic(event.runId);
    set(key, null);
    toastManager.add({
      type: "error",
      title: `${label(run.mode)} failed`,
      description: event.message,
    });
  }
};

let listening = false;
const listen = () => {
  if (listening || !pluginBridge) return;
  listening = true;
  pluginBridge.onEvent(onEvent);
};

export async function startWormRun(
  targetKey: string,
  input: {
    readonly mode: WormMode;
    readonly topic: string;
    readonly url: string | null;
    readonly include: WormInclude;
    readonly maxBytes: number;
  },
  /** Suggests work from the microphone as the person talks; never sent to the host. */
  live: LiveLanesSetup | null = null,
) {
  const bridge = pluginBridge;
  if (!bridge || read().has(targetKey)) return;
  set(targetKey, { phase: "starting", mode: input.mode });
  try {
    listen();
    const { runId } = await bridge.start(WORM_PLUGIN_ID, input);
    set(targetKey, { phase: "recording", mode: input.mode, runId, startedAt: Date.now() });
    if (!live) return;
    const stream = await openListenStream();
    if (!stream) {
      toastManager.add({
        type: "warning",
        title: "Recording without suggestions",
        description: "Mezze can't use the microphone to listen for work to start.",
      });
      return;
    }
    const current = read().get(targetKey);
    // Stopped or failed while the microphone opened.
    if (current?.phase !== "recording" || current.runId !== runId) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    listens.set(runId, stream);
    void startLiveLanes(targetKey, { ...live, stream });
  } catch (error) {
    set(targetKey, null);
    toastManager.add({
      type: "error",
      title: `Couldn't start the ${input.mode === "worm" ? "Worm recording" : "diatribe"}`,
      description: pluginErrorMessage(error),
    });
  }
}

export async function stopWormRun(targetKey: string) {
  const run = read().get(targetKey);
  if (!pluginBridge || run?.phase !== "recording") return;
  set(targetKey, { phase: "processing", mode: run.mode, runId: run.runId, step: "Saving" });
  try {
    await stopLiveLanes(targetKey);
    releaseMic(run.runId);
    await pluginBridge.stop(run.runId, { audio: null });
  } catch (error) {
    onEvent({ runId: run.runId, type: "failed", message: pluginErrorMessage(error) });
  }
}

export function cancelWormRun(targetKey: string) {
  const run = read().get(targetKey);
  if (!run || !("runId" in run)) return;
  void stopLiveLanes(targetKey);
  releaseMic(run.runId);
  set(targetKey, null);
  void pluginBridge?.cancel(run.runId);
}

const delivering = new Set<string>();

/** Puts a finished run's text and files in the composer that is showing its thread. */
export async function deliverWormRun(
  targetKey: string,
  run: Extract<WormRun, { phase: "ready" }>,
  deliver: (delivery: ComposerDelivery) => Promise<boolean>,
) {
  if (delivering.has(run.runId)) return;
  delivering.add(run.runId);
  await deliverOutput(run.runId, run.output, deliver, `${label(run.mode)} added to your message`);
  set(targetKey, null);
  delivering.delete(run.runId);
}
