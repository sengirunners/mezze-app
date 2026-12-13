import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { devSeedTime, forgetZmThreadState } from "./devSeed.ts";

describe("forgetZmThreadState", () => {
  it.effect("drops the ask stores, keeps the approver key and records the seed time", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "zm-dev-seed-" });
      assert.strictEqual(yield* devSeedTime(home), undefined);
      const zmDir = path.join(home, "zm");
      yield* fs.makeDirectory(zmDir);
      for (const name of [
        "ask-threads.json",
        "closing-questions.json",
        "lane-asks.json",
        "provider-questions.json",
        "approver.json",
      ]) {
        yield* fs.writeFileString(path.join(zmDir, name), "{}");
      }

      yield* forgetZmThreadState(home);
      yield* forgetZmThreadState(home);

      assert.deepStrictEqual((yield* fs.readDirectory(zmDir)).toSorted(), [
        "approver.json",
        "dev-seed.json",
      ]);
      assert.match((yield* devSeedTime(home)) ?? "", /^\d{4}-\d{2}-\d{2}T/);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
