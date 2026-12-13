import * as Effect from "effect/Effect";

import { installZ3LoginItem } from "./loginItem/ipc.ts";
import { installZ3PasskeyNotice } from "./passkeys/ipc.ts";
import { installZ3PluginHandlers } from "./plugins/ipc.ts";
import { installZ3RendererWatchdog } from "./rendererWatchdog/install.ts";
import { installZ3Restore } from "./restore/ipc.ts";
import { installZ3SkinIcon } from "./skinIcon/ipc.ts";
import { installZ3Updater } from "./updater/ipc.ts";
import { installZ3WalkHandlers } from "./walk/ipc.ts";

export const installZ3DesktopHandlers = Effect.fn("z3.installDesktopHandlers")(function* () {
  yield* installZ3WalkHandlers();
  yield* installZ3PluginHandlers();
  yield* installZ3LoginItem();
  yield* installZ3Updater();
  yield* installZ3Restore();
  yield* installZ3PasskeyNotice();
  yield* installZ3RendererWatchdog();
  yield* installZ3SkinIcon();
});
