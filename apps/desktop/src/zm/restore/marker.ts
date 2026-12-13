// oxlint-disable effecttsgo/node-builtin-import -- one sync marker write on the restart path, outside any Effect runtime.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Electron from "electron";

const MARKER = "z3-restart-restore";

const markerPath = () => NodePath.join(Electron.app.getPath("userData"), MARKER);

/** Before Z3 restarts itself: the next launch reopens the page the window was on. */
export function markZ3Restart() {
  try {
    NodeFS.writeFileSync(markerPath(), "");
    // The renderer keeps its last location in localStorage; app.exit skips Chromium's flush.
    Electron.session.defaultSession.flushStorageData();
  } catch {
    // Restoring the page is a nicety; never block a restart on it.
  }
}

/** Reads and clears the marker, so only the launch right after a restart restores. */
export function takeZ3RestartMarker(): boolean {
  try {
    NodeFS.rmSync(markerPath());
    return true;
  } catch {
    return false;
  }
}
