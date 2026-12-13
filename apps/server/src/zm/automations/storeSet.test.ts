import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../../config.ts";
import { readStoreFile, readStoreSettings, STORE_FILE } from "./StoreMode.ts";
import { setStoreMode } from "./storeSet.ts";

// No ambient env: a machine with Z3_AUTOMATION_STORE set must not change the answers.
const layer = ServerConfig.layerTest(process.cwd(), { prefix: "z3-store-set-" }).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
);

it.layer(layer)("the store switch's writer", (it) => {
  it.effect("saves the mode for the next start, and always says a restart is needed", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const file = path.join(config.stateDir, STORE_FILE);
      const projects = path.join(config.stateDir, "zm-automation-projects.json");
      assert.isUndefined(yield* readStoreFile(file));

      const set = yield* setStoreMode("zm");
      assert.deepEqual(set, {
        mode: "zm",
        runningMode: "z3",
        envWins: false,
        restartNeeded: true,
      });
      assert.equal(yield* readStoreFile(file), "zm");
      // The next start reads it as the switch; `Z3_AUTOMATION_STORE`, when set, is passed instead.
      const start = (store: string | undefined) =>
        readStoreSettings({
          store,
          projects: undefined,
          sync: undefined,
          devServer: false,
        }).mode;
      assert.equal(start(yield* readStoreFile(file)), "zm");
      assert.equal(start("z3"), "z3");

      yield* setStoreMode("z3");
      assert.equal(yield* readStoreFile(file), "z3");
      // It writes the mode only: the projects file beside it is left alone.
      assert.isFalse(yield* fileSystem.exists(projects));

      // With Z3_AUTOMATION_STORE set it still saves, and says the env wins.
      const withEnv = yield* setStoreMode("zm").pipe(
        Effect.provide(
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: { Z3_AUTOMATION_STORE: "z3" } })),
        ),
      );
      assert.isTrue(withEnv.envWins);
      assert.equal(yield* readStoreFile(file), "zm");
    }),
  );

  it.effect("reads a damaged file as no choice, which keeps the store in Mezze", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const file = path.join(config.stateDir, STORE_FILE);
      yield* fileSystem.writeFileString(file, '{"mode":"banana"}');
      assert.isUndefined(yield* readStoreFile(file));
    }),
  );
});
