import { contextBridge, ipcRenderer } from "electron";

import * as Channels from "./channels.ts";

const bridge: Channels.Z3RestoreBridge = {
  take: () => ipcRenderer.invoke(Channels.Z3_RESTORE_TAKE_CHANNEL),
};

contextBridge.exposeInMainWorld("z3Restore", bridge);
