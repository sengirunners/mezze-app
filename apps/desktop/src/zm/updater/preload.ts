import { contextBridge, ipcRenderer } from "electron";

import * as Channels from "./channels.ts";

const bridge: Channels.Z3UpdaterBridge = {
  get: () => ipcRenderer.invoke(Channels.Z3_UPDATER_GET_CHANNEL),
  setAuto: (auto) => ipcRenderer.invoke(Channels.Z3_UPDATER_SET_AUTO_CHANNEL, { auto }),
  check: () => ipcRenderer.invoke(Channels.Z3_UPDATER_CHECK_CHANNEL),
  restart: () => ipcRenderer.invoke(Channels.Z3_UPDATER_RESTART_CHANNEL),
  reportHealthy: () => ipcRenderer.invoke(Channels.Z3_UPDATER_HEALTHY_CHANNEL),
  onRestartRequest: (listener) => {
    const wrapped = () => listener();
    ipcRenderer.on(Channels.Z3_UPDATER_RESTART_REQUEST_CHANNEL, wrapped);
    return () => ipcRenderer.removeListener(Channels.Z3_UPDATER_RESTART_REQUEST_CHANNEL, wrapped);
  },
  onState: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      if (typeof payload === "object" && payload !== null) {
        listener(payload as Channels.Z3UpdaterState);
      }
    };
    ipcRenderer.on(Channels.Z3_UPDATER_STATE_CHANNEL, wrapped);
    return () => ipcRenderer.removeListener(Channels.Z3_UPDATER_STATE_CHANNEL, wrapped);
  },
};

contextBridge.exposeInMainWorld("z3Updater", bridge);
