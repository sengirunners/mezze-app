import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as DesktopIpc from "../../ipc/DesktopIpc.ts";
import * as Channels from "./channels.ts";

const State = Schema.Struct({ supported: Schema.Boolean, openAtLogin: Schema.Boolean });

// macOS keeps the login item; this marker only records that the default (on) was applied once,
// so turning it off here or in System Settings sticks.
const DEFAULT_APPLIED_MARKER = "z3-open-at-login-default-applied";

const supported = (platform: NodeJS.Platform) =>
  Electron.app.isPackaged && (platform === "darwin" || platform === "win32");

const readState = (platform: NodeJS.Platform): Channels.Z3LoginItemState =>
  supported(platform)
    ? { supported: true, openAtLogin: Electron.app.getLoginItemSettings().openAtLogin }
    : { supported: false, openAtLogin: false };

const applyDefaultOnce = Effect.fn("z3.loginItem.applyDefaultOnce")(function* (
  platform: NodeJS.Platform,
) {
  if (!supported(platform)) return;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* Effect.promise(() => Electron.app.whenReady());
  const marker = path.join(Electron.app.getPath("userData"), DEFAULT_APPLIED_MARKER);
  if (yield* fs.exists(marker)) return;
  Electron.app.setLoginItemSettings({ openAtLogin: true });
  yield* fs.writeFileString(marker, "");
});

const get = (platform: NodeJS.Platform) =>
  DesktopIpc.makeIpcMethod({
    channel: Channels.Z3_LOGIN_ITEM_GET_CHANNEL,
    payload: Schema.Void,
    result: State,
    handler: () => Effect.sync(() => readState(platform)),
  });

const set = (platform: NodeJS.Platform) =>
  DesktopIpc.makeIpcMethod({
    channel: Channels.Z3_LOGIN_ITEM_SET_CHANNEL,
    payload: Schema.Struct({ openAtLogin: Schema.Boolean }),
    result: State,
    handler: ({ openAtLogin }) =>
      Effect.sync(() => {
        if (supported(platform)) Electron.app.setLoginItemSettings({ openAtLogin });
        return readState(platform);
      }),
  });

export const installZ3LoginItem = Effect.fn("z3.loginItem.install")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  const platform = yield* HostProcess.Platform;
  yield* ipc.handle(get(platform));
  yield* ipc.handle(set(platform));
  yield* applyDefaultOnce(platform).pipe(
    Effect.catch((error) => Effect.logWarning("Could not set Mezze to open at login", error)),
    Effect.forkDetach,
  );
});
