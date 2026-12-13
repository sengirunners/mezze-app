import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopIpc from "../../ipc/DesktopIpc.ts";
import * as Channels from "./channels.ts";
import * as Host from "./host.ts";

class PluginError extends Schema.TaggedError<PluginError>()("PluginError", {
  message: Schema.String,
}) {}

const attempt = <A>(run: () => A | Promise<A>) =>
  Effect.tryPromise({
    try: async () => run(),
    catch: (cause) =>
      new PluginError({ message: cause instanceof Error ? cause.message : "The plugin failed." }),
  });

const RunId = Schema.Struct({ runId: Schema.String });

const status = DesktopIpc.makeIpcMethod({
  channel: Channels.Z3_PLUGIN_STATUS_CHANNEL,
  payload: Schema.Struct({ pluginId: Schema.String }),
  result: Schema.Struct({ ready: Schema.Boolean, reason: Schema.optional(Schema.String) }),
  handler: Effect.fn("z3.plugin.status")(function* ({ pluginId }) {
    return yield* attempt(() => Host.pluginStatus(pluginId));
  }),
});

const start = DesktopIpc.makeIpcMethod({
  channel: Channels.Z3_PLUGIN_START_CHANNEL,
  payload: Schema.Struct({ pluginId: Schema.String, options: Schema.Unknown }),
  result: Schema.Struct({ runId: Schema.String }),
  handler: Effect.fn("z3.plugin.start")(function* ({ pluginId, options }, event) {
    const sender = event?.sender.id;
    if (sender === undefined) return yield* new PluginError({ message: "No window asked." });
    return yield* attempt(() => Host.startPlugin({ pluginId, options, sender }));
  }),
});

const stop = DesktopIpc.makeIpcMethod({
  channel: Channels.Z3_PLUGIN_STOP_CHANNEL,
  payload: Schema.Struct({
    runId: Schema.String,
    audio: Schema.NullOr(
      Schema.Struct({ data: Schema.Uint8Array, mimeType: Schema.String, startedAt: Schema.Number }),
    ),
  }),
  result: Schema.Void,
  handler: Effect.fn("z3.plugin.stop")(function* ({ runId, audio }) {
    yield* attempt(() => Host.stopPlugin(runId, { audio }));
  }),
});

const cancel = DesktopIpc.makeIpcMethod({
  channel: Channels.Z3_PLUGIN_CANCEL_CHANNEL,
  payload: RunId,
  result: Schema.Void,
  handler: Effect.fn("z3.plugin.cancel")(function* ({ runId }) {
    yield* attempt(() => Host.cancelPlugin(runId));
  }),
});

const read = DesktopIpc.makeIpcMethod({
  channel: Channels.Z3_PLUGIN_READ_CHANNEL,
  payload: Schema.Struct({ runId: Schema.String, path: Schema.String }),
  result: Schema.Uint8Array,
  handler: Effect.fn("z3.plugin.read")(function* ({ runId, path }) {
    return yield* attempt(() => Host.readPluginFile(runId, path));
  }),
});

export const installZ3PluginHandlers = Effect.fn("z3.plugin.installHandlers")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  for (const method of [status, start, stop, cancel, read]) {
    yield* ipc.handle(method);
  }
});
