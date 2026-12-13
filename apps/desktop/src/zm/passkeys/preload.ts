import { contextBridge, ipcRenderer } from "electron";

import * as Channels from "./channels.ts";

const bridge: Channels.Z3PasskeysBridge = {
  onUnavailable: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      if (typeof payload === "object" && payload !== null && "url" in payload) {
        const { url } = payload;
        if (typeof url === "string") listener({ url });
      }
    };
    ipcRenderer.on(Channels.Z3_PASSKEY_UNAVAILABLE_CHANNEL, wrapped);
    return () => ipcRenderer.removeListener(Channels.Z3_PASSKEY_UNAVAILABLE_CHANNEL, wrapped);
  },
};

contextBridge.exposeInMainWorld("z3Passkeys", bridge);
