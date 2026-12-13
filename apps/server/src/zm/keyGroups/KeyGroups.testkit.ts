import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as KeyGroups from "./KeyGroups.ts";

/** KeyGroups over an in-memory secret store and a real state directory. */
export const layerKeyGroups = (stateBase: string, secrets = new Map<string, Uint8Array>()) => {
  const store = ServerSecretStore.ServerSecretStore.of({
    get: (name) => Effect.succeed(Option.fromUndefinedOr(secrets.get(name))),
    set: (name, value) => Effect.sync(() => void secrets.set(name, value)),
    create: (name, value) => Effect.sync(() => void secrets.set(name, value)),
    getOrCreateRandom: (name, bytes) =>
      Effect.sync(() => {
        const existing = secrets.get(name);
        if (existing) return existing;
        const value = crypto.getRandomValues(new Uint8Array(bytes));
        secrets.set(name, value);
        return value;
      }),
    remove: (name) => Effect.sync(() => void secrets.delete(name)),
  });
  return KeyGroups.layer.pipe(
    Layer.provide(Layer.succeed(ServerSecretStore.ServerSecretStore, store)),
    Layer.provide(ServerConfig.layerTest(process.cwd(), stateBase)),
    Layer.provide(NodeServices.layer),
  );
};
