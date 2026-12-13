import { contextBridge, ipcRenderer } from "electron";

import * as Channels from "./channels.ts";

const bridge: Channels.Z3SkinIconBridge = {
  set: (png) => ipcRenderer.invoke(Channels.Z3_SKIN_ICON_SET_CHANNEL, { png }),
};

contextBridge.exposeInMainWorld("z3SkinIcon", bridge);
