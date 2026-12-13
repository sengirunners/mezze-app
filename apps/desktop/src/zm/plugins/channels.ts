export const Z3_PLUGIN_STATUS_CHANNEL = "z3:plugin-status";
export const Z3_PLUGIN_START_CHANNEL = "z3:plugin-start";
export const Z3_PLUGIN_STOP_CHANNEL = "z3:plugin-stop";
export const Z3_PLUGIN_CANCEL_CHANNEL = "z3:plugin-cancel";
export const Z3_PLUGIN_READ_CHANNEL = "z3:plugin-read";
export const Z3_PLUGIN_EVENT_CHANNEL = "z3:plugin-event";

export interface Z3PluginStatus {
  readonly ready: boolean;
  /** Why it can't run here, in words for the user. */
  readonly reason?: string;
}

export interface Z3PluginMedia {
  readonly data: Uint8Array;
  readonly mimeType: string;
  readonly startedAt: number;
}

/** What the renderer hands a run when it asks it to stop, such as audio it recorded itself. */
export interface Z3PluginStopInput {
  readonly audio: Z3PluginMedia | null;
}

export interface Z3PluginOutputFile {
  readonly path: string;
  /** Unique within the output: the attachment's name. */
  readonly name: string;
  readonly bytes: number;
}

/** A run's result: text for the composer and files to attach. */
export interface Z3PluginOutput {
  readonly text: string;
  readonly files: ReadonlyArray<Z3PluginOutputFile>;
  /** Left out of `files`, each with why (too large, not asked for). */
  readonly skipped: ReadonlyArray<string>;
  /** Where the run saved everything on this computer. */
  readonly folder: string | null;
}

export type Z3PluginEvent =
  | { readonly runId: string; readonly type: "progress"; readonly step: string }
  | { readonly runId: string; readonly type: "done"; readonly output: Z3PluginOutput }
  | { readonly runId: string; readonly type: "failed"; readonly message: string };

/** `window.z3Plugins` in the desktop renderer. */
export interface Z3PluginBridge {
  readonly status: (pluginId: string) => Promise<Z3PluginStatus>;
  /** `options` is the plugin's own shape; the plugin decodes it. */
  readonly start: (pluginId: string, options: unknown) => Promise<{ runId: string }>;
  readonly stop: (runId: string, input: Z3PluginStopInput) => Promise<void>;
  readonly cancel: (runId: string) => Promise<void>;
  /** Only a file the run listed in its output. */
  readonly read: (runId: string, path: string) => Promise<Uint8Array>;
  readonly onEvent: (listener: (event: Z3PluginEvent) => void) => () => void;
}
