import type { ScopedThreadRef } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";

import { startBrowserRecording, stopBrowserRecording } from "~/browser/browserRecording";
import { toastManager } from "~/components/ui/toast";
import { appAtomRegistry } from "~/rpc/atomRegistry";

// Mirrors apps/desktop/src/zm/walk/channels.ts; the web app cannot import the desktop package.
type WalkEvent =
  | { readonly walkId: string; readonly type: "note"; readonly noteId: number }
  | { readonly walkId: string; readonly type: "chapter"; readonly chapter: number }
  | { readonly walkId: string; readonly type: "progress"; readonly step: string }
  | {
      readonly walkId: string;
      readonly type: "done";
      readonly status: "ready" | "no-transcript" | "needs-setup" | "failed";
      readonly message?: string;
    };
export interface Media {
  readonly data: Uint8Array;
  readonly mimeType: string;
  readonly startedAt: number;
}
interface WalkBridge {
  readonly start: (
    webContentsId: number,
    threadId: string,
  ) => Promise<{ walkId: string; dir: string; startedAt: number; evidence: boolean }>;
  readonly note: (walkId: string) => Promise<{ noteId: number }>;
  readonly noteText: (walkId: string, noteId: number, text: string) => Promise<void>;
  readonly chapter: (walkId: string) => Promise<{ chapter: number }>;
  readonly finish: (input: {
    walkId: string;
    video: { path: string; mimeType: string; startedAt: number } | null;
    audio: Media | null;
  }) => Promise<{ dir: string; prompt: string }>;
  readonly discard: (walkId: string) => Promise<void>;
  readonly open: (dir: string, what: "report" | "folder") => Promise<void>;
  readonly onEvent: (listener: (event: WalkEvent) => void) => () => void;
}

export const walkBridge: WalkBridge | null =
  typeof window === "undefined"
    ? null
    : ((window as unknown as { z3Walk?: WalkBridge }).z3Walk ?? null);

export type WalkState =
  | { readonly phase: "starting" }
  | {
      readonly phase: "recording";
      readonly walkId: string;
      readonly startedAt: number;
      readonly chapter: number;
      readonly notes: number;
      /** The note whose words the panel is asking for. */
      readonly openNote: number | null;
      readonly narration: boolean;
      readonly evidence: boolean;
    }
  | { readonly phase: "stopping" }
  | {
      readonly phase: "preparing" | "done";
      readonly walkId: string;
      readonly dir: string;
      readonly prompt: string;
      readonly step: string;
      readonly status?: Extract<WalkEvent, { type: "done" }>["status"];
      readonly message?: string;
    };

const walksAtom = Atom.make<ReadonlyMap<string, WalkState>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("zm:walks"),
);

export function useWalkState(runtimeTabId: string | null): WalkState | null {
  const walks = useAtomValue(walksAtom);
  return runtimeTabId === null ? null : (walks.get(runtimeTabId) ?? null);
}

const read = () => appAtomRegistry.get(walksAtom);
const set = (runtimeTabId: string, state: WalkState | null) => {
  const next = new Map(read());
  if (state === null) next.delete(runtimeTabId);
  else next.set(runtimeTabId, state);
  appAtomRegistry.set(walksAtom, next);
};
const update = (walkId: string, change: (state: WalkState) => WalkState) => {
  for (const [tab, state] of read()) {
    if ("walkId" in state && state.walkId === walkId) set(tab, change(state));
  }
};
// Preparation can finish before the finish call returns, while the tab still says "stopping".
const earlyDone = new Map<string, Extract<WalkEvent, { type: "done" }>>();
const applyDone = (event: Extract<WalkEvent, { type: "done" }>) => {
  let matched = false;
  update(event.walkId, (s) => {
    if (s.phase !== "preparing") return s;
    matched = true;
    return {
      ...s,
      phase: "done",
      status: event.status,
      ...(event.message ? { message: event.message } : {}),
    };
  });
  return matched;
};

interface Narration {
  readonly stream: MediaStream;
  readonly recorder: MediaRecorder;
  readonly chunks: Blob[];
  readonly startedAt: number;
}
interface Running {
  readonly walkId: string;
  readonly videoStartedAt: number;
  readonly narration: Narration | null;
}
const running = new Map<string, Running>();

/** Electron puts "Error invoking remote method …: Error: " in front of the main process's message. */
export const walkErrorMessage = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/^.*?Error: /, "");

const startNarration = async (): Promise<Narration | null> => {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
  } catch {
    return null;
  }
  const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((type) =>
    MediaRecorder.isTypeSupported(type),
  );
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const chunks: Blob[] = [];
  recorder.addEventListener("dataavailable", (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  });
  recorder.start(1_000);
  return { stream, recorder, chunks, startedAt: Date.now() };
};

const stopNarration = async (narration: Narration | null): Promise<Media | null> => {
  if (!narration) return null;
  if (narration.recorder.state !== "inactive") {
    const stopped = new Promise<void>((resolve) =>
      narration.recorder.addEventListener("stop", () => resolve(), { once: true }),
    );
    narration.recorder.stop();
    await stopped;
  }
  for (const track of narration.stream.getTracks()) track.stop();
  const mimeType = narration.recorder.mimeType || "audio/webm";
  const blob = new Blob(narration.chunks, { type: mimeType });
  if (blob.size === 0) return null;
  return {
    data: new Uint8Array(await blob.arrayBuffer()),
    mimeType,
    startedAt: narration.startedAt,
  };
};

export async function startWalk(target: {
  readonly runtimeTabId: string;
  readonly tabId: string;
  readonly threadRef: ScopedThreadRef;
}) {
  const bridge = walkBridge;
  if (!bridge || read().has(target.runtimeTabId)) return;
  set(target.runtimeTabId, { phase: "starting" });
  let walkId: string | null = null;
  try {
    const webview = document.querySelector<HTMLElement & { getWebContentsId?: () => number }>(
      `webview[data-preview-tab="${CSS.escape(target.runtimeTabId)}"]`,
    );
    const webContentsId = webview?.getWebContentsId?.();
    if (!webContentsId) throw new Error("Open a page in this tab first.");
    const walk = await bridge.start(webContentsId, target.threadRef.threadId);
    walkId = walk.walkId;
    await startBrowserRecording(target.runtimeTabId, target.threadRef, target.tabId);
    const videoStartedAt = Date.now();
    // Asked after the screen recorder has its grant: Electron serves one media request at a time.
    const narration = await startNarration();
    running.set(target.runtimeTabId, { walkId: walk.walkId, videoStartedAt, narration });
    set(target.runtimeTabId, {
      phase: "recording",
      walkId: walk.walkId,
      startedAt: videoStartedAt,
      chapter: 1,
      notes: 0,
      openNote: null,
      narration: narration !== null,
      evidence: walk.evidence,
    });
    if (!narration) {
      toastManager.add({
        type: "warning",
        title: "Recording without your voice",
        description:
          "Mezze can't use the microphone. Allow it in System Settings → Privacy & Security → Microphone.",
      });
    }
  } catch (error) {
    set(target.runtimeTabId, null);
    if (walkId) await bridge.discard(walkId).catch(() => undefined);
    toastManager.add({
      type: "error",
      title: "Couldn't start the walk",
      description: walkErrorMessage(error),
    });
  }
}

export async function stopWalk(runtimeTabId: string) {
  const bridge = walkBridge;
  const walk = running.get(runtimeTabId);
  if (!bridge || !walk) return;
  running.delete(runtimeTabId);
  set(runtimeTabId, { phase: "stopping" });
  try {
    const audio = await stopNarration(walk.narration);
    const artifact = await stopBrowserRecording(runtimeTabId).catch(() => null);
    const result = await bridge.finish({
      walkId: walk.walkId,
      video: artifact
        ? { path: artifact.path, mimeType: artifact.mimeType, startedAt: walk.videoStartedAt }
        : null,
      audio,
    });
    set(runtimeTabId, {
      phase: "preparing",
      walkId: walk.walkId,
      dir: result.dir,
      prompt: result.prompt,
      step: "Saving the video",
    });
    const done = earlyDone.get(walk.walkId);
    if (done) {
      earlyDone.delete(walk.walkId);
      applyDone(done);
    }
  } catch (error) {
    set(runtimeTabId, null);
    toastManager.add({
      type: "error",
      title: "Couldn't save the walk",
      description: walkErrorMessage(error),
    });
  }
}

export async function discardWalk(runtimeTabId: string) {
  const bridge = walkBridge;
  const walk = running.get(runtimeTabId);
  if (!bridge || !walk) return;
  running.delete(runtimeTabId);
  set(runtimeTabId, { phase: "stopping" });
  await stopNarration(walk.narration).catch(() => null);
  await stopBrowserRecording(runtimeTabId).catch(() => null);
  await bridge.discard(walk.walkId).catch(() => undefined);
  set(runtimeTabId, null);
}

export async function addWalkNote(runtimeTabId: string) {
  const state = read().get(runtimeTabId);
  if (!walkBridge || state?.phase !== "recording") return;
  try {
    const { noteId } = await walkBridge.note(state.walkId);
    noteAdded(state.walkId, noteId);
  } catch (error) {
    toastManager.add({
      type: "error",
      title: "Couldn't save the note",
      description: walkErrorMessage(error),
    });
  }
}

export async function addWalkChapter(runtimeTabId: string) {
  const state = read().get(runtimeTabId);
  if (!walkBridge || state?.phase !== "recording") return;
  const { chapter } = await walkBridge.chapter(state.walkId);
  update(state.walkId, (s) => (s.phase === "recording" ? { ...s, chapter } : s));
}

export function saveWalkNoteText(runtimeTabId: string, noteId: number, text: string) {
  const state = read().get(runtimeTabId);
  if (!walkBridge || state?.phase !== "recording") return;
  if (text.trim()) void walkBridge.noteText(state.walkId, noteId, text.trim());
  update(state.walkId, (s) =>
    s.phase === "recording" && s.openNote === noteId ? { ...s, openNote: null } : s,
  );
}

export function closeWalk(runtimeTabId: string) {
  const state = read().get(runtimeTabId);
  if (state?.phase === "done") set(runtimeTabId, null);
}

const noteAdded = (walkId: string, noteId: number) =>
  update(walkId, (s) =>
    s.phase === "recording" ? { ...s, notes: Math.max(s.notes, noteId), openNote: noteId } : s,
  );

walkBridge?.onEvent((event) => {
  if (event.type === "note") noteAdded(event.walkId, event.noteId);
  else if (event.type === "chapter") {
    update(event.walkId, (s) => (s.phase === "recording" ? { ...s, chapter: event.chapter } : s));
  } else if (event.type === "progress") {
    update(event.walkId, (s) => (s.phase === "preparing" ? { ...s, step: event.step } : s));
  } else {
    if (!applyDone(event)) earlyDone.set(event.walkId, event);
    const ready = event.status === "ready" || event.status === "no-transcript";
    toastManager.add({
      type: ready ? "success" : event.status === "failed" ? "error" : "warning",
      title: ready ? "Your walk is ready" : "Your walk is saved",
      description: event.message ?? "Open the Walk button to hand it to an agent.",
    });
  }
});
