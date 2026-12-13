import { contextBridge, ipcRenderer } from "electron";

import * as Channels from "./channels.ts";

const bridge: Channels.Z3WalkBridge = {
  start: (webContentsId, threadId) =>
    ipcRenderer.invoke(Channels.Z3_WALK_START_CHANNEL, { webContentsId, threadId }),
  note: (walkId) => ipcRenderer.invoke(Channels.Z3_WALK_NOTE_CHANNEL, { walkId }),
  noteText: (walkId, noteId, text) =>
    ipcRenderer.invoke(Channels.Z3_WALK_NOTE_TEXT_CHANNEL, { walkId, noteId, text }),
  chapter: (walkId) => ipcRenderer.invoke(Channels.Z3_WALK_CHAPTER_CHANNEL, { walkId }),
  finish: (input) => ipcRenderer.invoke(Channels.Z3_WALK_FINISH_CHANNEL, input),
  discard: (walkId) => ipcRenderer.invoke(Channels.Z3_WALK_DISCARD_CHANNEL, { walkId }),
  open: (dir, what) => ipcRenderer.invoke(Channels.Z3_WALK_OPEN_CHANNEL, { dir, what }),
  onEvent: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      if (typeof payload === "object" && payload !== null) {
        listener(payload as Channels.Z3WalkEvent);
      }
    };
    ipcRenderer.on(Channels.Z3_WALK_EVENT_CHANNEL, wrapped);
    return () => ipcRenderer.removeListener(Channels.Z3_WALK_EVENT_CHANNEL, wrapped);
  },
};

contextBridge.exposeInMainWorld("z3Walk", bridge);
