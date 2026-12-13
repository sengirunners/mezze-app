import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ZM_WS_METHODS, ZM_RPC_GATES } from "@t3tools/zm-client/rpc";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../../config.ts";
import { layerKeyGroups } from "./KeyGroups.testkit.ts";
import { makeZmKeyGroupWsHandlers } from "./wsHandlers.ts";

const RAW_A = "sk-ant-test-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const RAW_B = "sk-ant-test-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

const withHandlers = <A, E>(
  use: (
    handlers: Effect.Success<ReturnType<typeof makeZmKeyGroupWsHandlers>>,
    envPath: string,
  ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "zm-key-handlers-" });
    const envPath = path.join(dir, "keys.env");
    const keys = layerKeyGroups(path.join(dir, "home"));
    yield* fileSystem.writeFileString(envPath, `ANTHROPIC_API_KEYS=${RAW_A},${RAW_B}\n`);
    return yield* Effect.gen(function* () {
      const handlers = yield* makeZmKeyGroupWsHandlers({ envFilePath: envPath });
      return yield* use(handlers, envPath);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(keys, ServerConfig.layerTest(process.cwd(), path.join(dir, "cfg"))),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

it.effect("adds and lists keys without ever returning a raw value", () =>
  withHandlers((handlers) =>
    Effect.gen(function* () {
      const added = yield* handlers[ZM_WS_METHODS.keyGroupAdd]({
        group: "anthropic",
        label: "main",
        value: RAW_A,
      });
      const listed = yield* handlers[ZM_WS_METHODS.keyGroups]({});
      const wire = JSON.stringify([added, listed]);
      assert.isFalse(wire.includes("test-aaaaaaaa"));
      assert.strictEqual(added.masked, "sk-ant-…aaaa");
      assert.strictEqual(listed.groups[0]?.keys[0]?.masked, "sk-ant-…aaaa");
      assert.isNumber(listed.port);
    }),
  ),
);

it.effect("imports only the fixed env file and returns counts with masked tails", () =>
  withHandlers((handlers) =>
    Effect.gen(function* () {
      yield* handlers[ZM_WS_METHODS.keyGroupAdd]({ group: "anthropic", label: "x", value: RAW_A });
      const result = yield* handlers[ZM_WS_METHODS.keyGroupImport]({ group: "anthropic" });
      assert.deepStrictEqual(result, {
        addedCount: 1,
        skippedCount: 1,
        invalidCount: 0,
        added: ["sk-ant-…bbbb"],
        skipped: ["sk-ant-…aaaa"],
      });
      assert.isFalse(JSON.stringify(result).includes("test-bbbbbbbb"));
    }),
  ),
);

it.effect("reveals the client key only on request and refuses unknown groups", () =>
  withHandlers((handlers) =>
    Effect.gen(function* () {
      yield* handlers[ZM_WS_METHODS.keyGroupAdd]({ group: "anthropic", label: "x", value: RAW_A });
      const { clientKey } = yield* handlers[ZM_WS_METHODS.keyGroupClientKey]({
        group: "anthropic",
      });
      assert.isTrue(clientKey.startsWith("z3k-"));
      assert.isFalse(
        JSON.stringify(yield* handlers[ZM_WS_METHODS.keyGroups]({})).includes(clientKey),
      );
      const failure = yield* handlers[ZM_WS_METHODS.keyGroupClientKey]({ group: "nope" }).pipe(
        Effect.flip,
      );
      assert.strictEqual(failure.reason, "command_failed");
    }),
  ),
);

it("scopes: the list is access:read and every write is access:write", () => {
  assert.strictEqual(ZM_RPC_GATES[ZM_WS_METHODS.keyGroups], "access:read");
  for (const method of [
    ZM_WS_METHODS.keyGroupAdd,
    ZM_WS_METHODS.keyGroupRemove,
    ZM_WS_METHODS.keyGroupSetEnabled,
    ZM_WS_METHODS.keyGroupReorder,
    ZM_WS_METHODS.keyGroupImport,
    ZM_WS_METHODS.keyGroupClientKey,
  ]) {
    assert.strictEqual(ZM_RPC_GATES[method], "access:write", method);
  }
});
