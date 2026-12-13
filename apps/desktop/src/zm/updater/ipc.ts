import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as DesktopIpc from "../../ipc/DesktopIpc.ts";
import * as Channels from "./channels.ts";
import * as Engine from "./engine.ts";

const State = Schema.Struct({
  supported: Schema.Boolean,
  auto: Schema.Boolean,
  version: Schema.String,
  commit: Schema.NullOr(Schema.String),
  phase: Schema.Literals([
    "idle",
    "checking",
    "building",
    "up-to-date",
    "ready",
    "installing",
    "failed",
  ]),
  lastCheckAt: Schema.NullOr(Schema.Number),
  readyCommit: Schema.NullOr(Schema.String),
  message: Schema.NullOr(Schema.String),
});

const get = DesktopIpc.makeIpcMethod({
  channel: Channels.Z3_UPDATER_GET_CHANNEL,
  payload: Schema.Void,
  result: State,
  handler: () => Effect.sync(Engine.readState),
});

const setAuto = DesktopIpc.makeIpcMethod({
  channel: Channels.Z3_UPDATER_SET_AUTO_CHANNEL,
  payload: Schema.Struct({ auto: Schema.Boolean }),
  result: State,
  handler: ({ auto }) =>
    Effect.sync(() => {
      Engine.setAuto(auto);
      return Engine.readState();
    }),
});

// Returns at once; progress arrives on the state channel.
const check = DesktopIpc.makeIpcMethod({
  channel: Channels.Z3_UPDATER_CHECK_CHANNEL,
  payload: Schema.Void,
  result: State,
  handler: () =>
    Effect.sync(() => {
      void Engine.check();
      return Engine.readState();
    }),
});

const restart = DesktopIpc.makeIpcMethod({
  channel: Channels.Z3_UPDATER_RESTART_CHANNEL,
  payload: Schema.Void,
  result: State,
  handler: () =>
    Effect.sync(() => {
      Engine.restartToUpdate();
      return Engine.readState();
    }),
});

const healthy = DesktopIpc.makeIpcMethod({
  channel: Channels.Z3_UPDATER_HEALTHY_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: () => Effect.sync(Engine.markHealthy),
});

export const installZ3Updater = Effect.fn("z3.updater.install")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  yield* ipc.handle(get);
  yield* ipc.handle(setAuto);
  yield* ipc.handle(check);
  yield* ipc.handle(restart);
  yield* ipc.handle(healthy);
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  yield* Effect.sync(() => Engine.startUpdater({ platform, arch }));
});
