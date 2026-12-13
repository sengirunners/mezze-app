import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";

import * as KeyGroups from "./KeyGroups.ts";
import { layerKeyGroups } from "./KeyGroups.testkit.ts";

const tempDir = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({ prefix: "zm-key-groups-" });
});

it.effect("imports an env file without duplicates, never returning a raw key", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* tempDir;
    const envPath = path.join(dir, "keys.env");
    const text = `ANTHROPIC_API_KEYS=sk-ant-test-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,sk-ant-test-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb,${"x".repeat(600)}\n`;
    yield* fileSystem.writeFileString(envPath, text);
    yield* Effect.gen(function* () {
      const groups = yield* KeyGroups.KeyGroups;
      yield* groups.addKey({
        group: "pool",
        label: "first",
        value: "sk-ant-test-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      });
      const result = yield* groups.importEnvFile({ group: "pool", path: envPath });
      assert.deepStrictEqual(result, {
        addedCount: 1,
        skippedCount: 1,
        invalidCount: 1,
        added: ["sk-ant-…bbbb"],
        skipped: ["sk-ant-…aaaa"],
      });
      const listed = yield* groups.list;
      assert.deepStrictEqual(
        listed[0]?.keys.map((key) => [key.id, key.label, key.masked]),
        [
          ["k1", "first", "sk-ant-…aaaa"],
          ["k2", "env 2", "sk-ant-…bbbb"],
        ],
      );
      assert.isFalse(JSON.stringify(listed).includes("test-bbbbbbbb"));
    }).pipe(Effect.provide(layerKeyGroups(path.join(dir, "home"))));
    assert.strictEqual(yield* fileSystem.readFileString(envPath), text);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("refuses a key without the sk-ant- prefix, too short, or already in the group", () =>
  Effect.gen(function* () {
    const dir = yield* tempDir;
    yield* Effect.gen(function* () {
      const groups = yield* KeyGroups.KeyGroups;
      const value = `sk-ant-test-${"a".repeat(36)}`;
      yield* groups.addKey({ group: "pool", label: "a", value });
      const refuse = (candidate: string) =>
        groups.addKey({ group: "pool", label: "b", value: candidate }).pipe(Effect.flip);
      assert.strictEqual((yield* refuse(value))._tag, "KeyGroupDuplicateError");
      assert.strictEqual(
        (yield* refuse(`pk-ant-test-${"a".repeat(36)}`))._tag,
        "KeyGroupInputError",
      );
      assert.strictEqual((yield* refuse("sk-ant-short"))._tag, "KeyGroupInputError");
      assert.strictEqual((yield* groups.list)[0]?.keys.length, 1);
    }).pipe(Effect.provide(layerKeyGroups(dir)));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "keeps the one-shot setting across writes and restarts, and routes only with a usable key",
  () =>
    Effect.gen(function* () {
      const dir = yield* tempDir;
      const secrets = new Map<string, Uint8Array>();
      const value = `sk-ant-test-${"a".repeat(36)}`;
      yield* Effect.gen(function* () {
        const groups = yield* KeyGroups.KeyGroups;
        yield* groups.addKey({ group: "pool", label: "a", value });
        assert.isTrue(Option.isNone(yield* groups.oneShotRoute));
        yield* groups.setOneShot({ group: "pool", enabled: true });
        yield* groups.addKey({ group: "pool", label: "b", value: `sk-ant-test-${"b".repeat(36)}` });
        assert.isTrue((yield* groups.list)[0]?.oneShot);
      }).pipe(Effect.provide(layerKeyGroups(dir, secrets)));
      // A new service reads the same file: the setting survived the second write and the restart.
      yield* Effect.gen(function* () {
        const groups = yield* KeyGroups.KeyGroups;
        assert.isTrue((yield* groups.list)[0]?.oneShot);
        const route = yield* groups.oneShotRoute;
        assert.strictEqual(Option.getOrThrow(route).group, "pool");
        for (const keyId of ["k1", "k2"]) {
          yield* groups.report({
            group: "pool",
            keyId,
            status: 401,
            retryAfter: undefined,
            errorBody: undefined,
          });
        }
        assert.isTrue(Option.isNone(yield* groups.oneShotRoute));
        yield* groups.setOneShot({ group: "pool", enabled: false });
        assert.isFalse((yield* groups.list)[0]?.oneShot);
      }).pipe(Effect.provide(layerKeyGroups(dir, secrets)));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("cools a key on 429 until retry-after passes, then fills from it again", () =>
  Effect.gen(function* () {
    const dir = yield* tempDir;
    yield* Effect.gen(function* () {
      const groups = yield* KeyGroups.KeyGroups;
      yield* groups.addKey({
        group: "pool",
        label: "a",
        value: "sk-ant-test-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      });
      yield* groups.addKey({
        group: "pool",
        label: "b",
        value: "sk-ant-test-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      });
      const keyId = (group: string) =>
        groups
          .acquire(group)
          .pipe(Effect.map((got) => (got._tag === "Key" ? got.keyId : got._tag)));
      assert.strictEqual(yield* keyId("pool"), "k1");
      yield* groups.report({
        group: "pool",
        keyId: "k1",
        status: 429,
        retryAfter: "30",
        errorBody: undefined,
      });
      assert.strictEqual(yield* keyId("pool"), "k2");
      yield* TestClock.adjust("31 seconds");
      assert.strictEqual(yield* keyId("pool"), "k1");
      yield* groups.report({
        group: "pool",
        keyId: "k1",
        status: 401,
        retryAfter: undefined,
        errorBody: undefined,
      });
      assert.strictEqual(yield* keyId("pool"), "k2");
      yield* groups.setEnabled({ group: "pool", keyId: "k1", enabled: true });
      const got = yield* groups.acquire("pool");
      assert.strictEqual(
        got._tag === "Key" ? Redacted.value(got.value) : "",
        "sk-ant-test-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      );
    }).pipe(Effect.provide(layerKeyGroups(dir)));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
