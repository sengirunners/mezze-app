import { contextBridge, ipcRenderer } from "electron";

import * as Channels from "./channels.ts";

const bridge: Channels.Z3LoginItemBridge = {
  get: () => ipcRenderer.invoke(Channels.Z3_LOGIN_ITEM_GET_CHANNEL),
  set: (openAtLogin) => ipcRenderer.invoke(Channels.Z3_LOGIN_ITEM_SET_CHANNEL, { openAtLogin }),
};

contextBridge.exposeInMainWorld("z3LoginItem", bridge);
