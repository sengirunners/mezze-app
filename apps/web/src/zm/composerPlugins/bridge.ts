import { toastManager } from "~/components/ui/toast";

import type { ComposerDelivery } from "./types";

// Mirrors apps/desktop/src/zm/plugins/channels.ts; the web app cannot import the desktop package.

export interface PluginOutputFile {
  readonly path: string;
  readonly name: string;
  readonly bytes: number;
}

export interface PluginOutput {
  readonly text: string;
  readonly files: ReadonlyArray<PluginOutputFile>;
  readonly skipped: ReadonlyArray<string>;
  readonly folder: string | null;
}

export type PluginEvent =
  | { readonly runId: string; readonly type: "progress"; readonly step: string }
  | { readonly runId: string; readonly type: "done"; readonly output: PluginOutput }
  | { readonly runId: string; readonly type: "failed"; readonly message: string };

interface PluginBridge {
  readonly status: (pluginId: string) => Promise<{ ready: boolean; reason?: string }>;
  readonly start: (pluginId: string, options: unknown) => Promise<{ runId: string }>;
  readonly stop: (
    runId: string,
    input: {
      audio: { data: Uint8Array; mimeType: string; startedAt: number } | null;
    },
  ) => Promise<void>;
  readonly cancel: (runId: string) => Promise<void>;
  readonly read: (runId: string, path: string) => Promise<Uint8Array>;
  readonly onEvent: (listener: (event: PluginEvent) => void) => () => void;
}

/** Present only in the desktop app; web and mobile have no plugin host. */
export const pluginBridge: PluginBridge | null =
  typeof window === "undefined"
    ? null
    : ((window as unknown as { z3Plugins?: PluginBridge }).z3Plugins ?? null);

/** Electron puts "Error invoking remote method …: Error: " in front of the main process's message. */
export const pluginErrorMessage = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/^.*?Error: /, "");

const MIME_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  mp4: "video/mp4",
  m4a: "audio/mp4",
  md: "text/markdown",
  srt: "text/plain",
  txt: "text/plain",
  json: "application/json",
  html: "text/html",
};

const outputMimeType = (name: string) =>
  MIME_TYPES[name.slice(name.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";

/** The run's files as `File`s, ready for the composer's normal attachment path. */
async function readOutputFiles(runId: string, output: PluginOutput): Promise<File[]> {
  if (!pluginBridge) return [];
  const bridge = pluginBridge;
  return Promise.all(
    output.files.map(async (file) => {
      const data = await bridge.read(runId, file.path);
      return new File([data as Uint8Array<ArrayBuffer>], file.name, {
        type: outputMimeType(file.name),
      });
    }),
  );
}

/** Starts a run that ends on its own and settles with its output. */
export function runPlugin(
  pluginId: string,
  options: unknown,
): Promise<{ runId: string; output: PluginOutput }> {
  const bridge = pluginBridge;
  if (!bridge) return Promise.reject(new Error("Plugins run only in the desktop app."));
  return new Promise((resolve, reject) => {
    let runId: string | null = null;
    // The host can report the end before start's answer arrives.
    const early: PluginEvent[] = [];
    const settle = (event: PluginEvent) => {
      if (event.runId !== runId || event.type === "progress") return;
      stopListening();
      if (event.type === "done") resolve({ runId: event.runId, output: event.output });
      else reject(new Error(event.message));
    };
    const stopListening = bridge.onEvent((event) =>
      runId === null ? early.push(event) : settle(event),
    );
    bridge.start(pluginId, options).then(
      (started) => {
        runId = started.runId;
        for (const event of early) settle(event);
      },
      (error: unknown) => {
        stopListening();
        reject(error);
      },
    );
  });
}

/** Puts a finished run's text and files in the draft, says what was left out, and frees the run. */
export async function deliverOutput(
  runId: string,
  output: PluginOutput,
  deliver: (delivery: ComposerDelivery) => Promise<boolean>,
  title: string,
) {
  let files: File[] = [];
  let readError: string | null = null;
  try {
    files = await readOutputFiles(runId, output);
  } catch (error) {
    readError = pluginErrorMessage(error);
  }
  const attached = await deliver({ text: output.text, files });
  const notes = [
    ...(readError ? [`Couldn't read the files: ${readError}`] : []),
    ...(!attached && files.length > 0 ? ["Some files couldn't be attached."] : []),
    ...(output.skipped.length > 0 ? [`Not attached: ${output.skipped.join("; ")}`] : []),
  ];
  toastManager.add({
    type: notes.length > 0 ? "warning" : "success",
    title,
    ...(notes.length > 0 ? { description: notes.join(" ") } : {}),
  });
  // The host keeps a finished run only until its files are read; cancel forgets it.
  void pluginBridge?.cancel(runId);
}
