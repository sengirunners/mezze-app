import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopIpc from "../../ipc/DesktopIpc.ts";
import * as Channels from "./channels.ts";
import { takeZ3RestartMarker } from "./marker.ts";

export const installZ3Restore = Effect.fn("z3.restore.install")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  let pending = takeZ3RestartMarker();
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.Z3_RESTORE_TAKE_CHANNEL,
      payload: Schema.Void,
      result: Schema.Boolean,
      handler: () =>
        Effect.sync(() => {
          const restore = pending;
          pending = false;
          return restore;
        }),
    }),
  );
});
