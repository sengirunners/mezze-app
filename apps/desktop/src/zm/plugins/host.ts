// oxlint-disable effecttsgo/node-builtin-import -- Runs local plugin workflows (child processes) for one window, outside any Effect runtime.
// Composer plugins: a button in the composer starts a workflow here, the workflow ends with text
// and files, and the renderer puts them in that thread's composer. See docs/zm/composer-plugins.md.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as Electron from "electron";

import {
  Z3_PLUGIN_EVENT_CHANNEL,
  type Z3PluginEvent,
  type Z3PluginOutput,
  type Z3PluginStatus,
  type Z3PluginStopInput,
} from "./channels.ts";
import { walkPlugin } from "./walk/workflow.ts";
import { wormPlugin } from "./worm/workflow.ts";

export interface DesktopPluginRun {
  /** Settles when the workflow ends, whether asked to stop or on its own. */
  readonly result: Promise<Z3PluginOutput>;
  readonly stop: (input: Z3PluginStopInput) => void;
  /** Ends it at once; whatever it saved stays on disk. */
  readonly cancel: () => void;
}

export interface DesktopPlugin {
  /** Matches the renderer half's id; never rename. */
  readonly id: string;
  readonly status: () => Z3PluginStatus;
  readonly start: (options: unknown, progress: (step: string) => void) => Promise<DesktopPluginRun>;
}

const PLUGINS: ReadonlyArray<DesktopPlugin> = [wormPlugin, walkPlugin];

interface Run {
  readonly plugin: DesktopPlugin;
  readonly handle: DesktopPluginRun;
  readonly host: Electron.WebContents;
  output: Z3PluginOutput | null;
}

const runs = new Map<string, Run>();

const findPlugin = (pluginId: string) => {
  const plugin = PLUGINS.find((candidate) => candidate.id === pluginId);
  if (!plugin) throw new Error(`No plugin named ${pluginId}.`);
  return plugin;
};

const requireRun = (runId: string) => {
  const run = runs.get(runId);
  if (!run) throw new Error("That run has ended.");
  return run;
};

const send = (host: Electron.WebContents, event: Z3PluginEvent) => {
  if (!host.isDestroyed()) host.send(Z3_PLUGIN_EVENT_CHANNEL, event);
};

export const pluginStatus = (pluginId: string): Z3PluginStatus => findPlugin(pluginId).status();

export async function startPlugin(input: {
  readonly pluginId: string;
  readonly options: unknown;
  readonly sender: number;
}): Promise<{ runId: string }> {
  const plugin = findPlugin(input.pluginId);
  const status = pluginStatus(plugin.id);
  if (!status.ready) throw new Error(status.reason ?? `${plugin.id} can't run here.`);
  const host = Electron.webContents.fromId(input.sender);
  if (!host) throw new Error("No window asked.");
  const runId = NodeCrypto.randomUUID();
  const handle = await plugin.start(input.options, (step) =>
    send(host, { runId, type: "progress", step }),
  );
  const run: Run = { plugin, handle, host, output: null };
  runs.set(runId, run);
  // A closed window cancels its runs: nothing could receive their output.
  host.once("destroyed", () => {
    if (run.output === null) handle.cancel();
  });
  handle.result.then(
    (output) => {
      run.output = output;
      send(host, { runId, type: "done", output });
    },
    (error: unknown) => {
      runs.delete(runId);
      send(host, {
        runId,
        type: "failed",
        message: error instanceof Error ? error.message : "The run failed.",
      });
    },
  );
  return { runId };
}

export function stopPlugin(runId: string, input: Z3PluginStopInput) {
  requireRun(runId).handle.stop(input);
}

export function cancelPlugin(runId: string) {
  const run = runs.get(runId);
  if (!run) return;
  runs.delete(runId);
  run.handle.cancel();
}

/** Reads one file the run put in its output, so a renderer can't read arbitrary paths. */
export async function readPluginFile(runId: string, path: string): Promise<Uint8Array> {
  const output = requireRun(runId).output;
  if (!output?.files.some((file) => file.path === path)) {
    throw new Error("That file isn't part of this run's output.");
  }
  return new Uint8Array(await NodeFS.promises.readFile(path));
}
