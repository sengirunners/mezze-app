import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as DesktopIpc from "../../ipc/DesktopIpc.ts";
import * as Channels from "./channels.ts";

const PNG_PREFIX = "data:image/png;base64,";
const MAX_PNG_CHARS = 4_000_000;

const set = (platform: NodeJS.Platform) =>
  DesktopIpc.makeIpcMethod({
    channel: Channels.Z3_SKIN_ICON_SET_CHANNEL,
    payload: Schema.Struct({ png: Schema.NullOr(Schema.String) }),
    result: Schema.Void,
    handler: ({ png }) =>
      Effect.sync(() => {
        const dock = platform === "darwin" ? Electron.app.dock : undefined;
        if (!dock) return;
        if (png === null) {
          // An empty image hands the dock back to the bundle's icon.
          dock.setIcon(Electron.nativeImage.createEmpty());
          return;
        }
        if (!png.startsWith(PNG_PREFIX) || png.length > MAX_PNG_CHARS) return;
        const image = Electron.nativeImage.createFromDataURL(png);
        if (!image.isEmpty()) dock.setIcon(image);
      }),
  });

export const installZ3SkinIcon = Effect.fn("z3.skinIcon.install")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  const platform = yield* HostProcess.Platform;
  yield* ipc.handle(set(platform));
});
