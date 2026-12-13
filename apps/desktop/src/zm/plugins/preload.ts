import { contextBridge, ipcRenderer } from "electron";

import * as Channels from "./channels.ts";

const bridge: Channels.Z3PluginBridge = {
  status: (pluginId) => ipcRenderer.invoke(Channels.Z3_PLUGIN_STATUS_CHANNEL, { pluginId }),
  start: (pluginId, options) =>
    ipcRenderer.invoke(Channels.Z3_PLUGIN_START_CHANNEL, { pluginId, options }),
  stop: (runId, input) => ipcRenderer.invoke(Channels.Z3_PLUGIN_STOP_CHANNEL, { runId, ...input }),
  cancel: (runId) => ipcRenderer.invoke(Channels.Z3_PLUGIN_CANCEL_CHANNEL, { runId }),
  read: (runId, path) => ipcRenderer.invoke(Channels.Z3_PLUGIN_READ_CHANNEL, { runId, path }),
  onEvent: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      if (typeof payload === "object" && payload !== null) {
        listener(payload as Channels.Z3PluginEvent);
      }
    };
    ipcRenderer.on(Channels.Z3_PLUGIN_EVENT_CHANNEL, wrapped);
    return () => ipcRenderer.removeListener(Channels.Z3_PLUGIN_EVENT_CHANNEL, wrapped);
  },
};

contextBridge.exposeInMainWorld("z3Plugins", bridge);
