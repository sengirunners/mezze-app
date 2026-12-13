import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ReportJudgementStore from "./ReportJudgementStore.ts";

const TestLayer = ReportJudgementStore.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "zm-report-judgements-" })),
  Layer.provideMerge(NodeServices.layer),
);

it.layer(TestLayer)("ReportJudgementStore", (it) => {
  it.effect("keeps answers across a restart, and starts empty on a file it cannot read", () =>
    Effect.gen(function* () {
      const store = yield* ReportJudgementStore.ReportJudgementStore;
      assert.deepStrictEqual(yield* store.load, []);

      yield* store.save([
        ["r1", "decision"],
        ["r2", "news"],
      ]);
      assert.deepStrictEqual(yield* store.load, [
        ["r1", "decision"],
        ["r2", "news"],
      ]);

      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { baseDir } = yield* ServerConfig.ServerConfig;
      yield* fs.writeFileString(
        path.join(baseDir, "zm", "report-judgements.json"),
        '{"v":2,"judged":[]}',
      );
      assert.deepStrictEqual(yield* store.load, []);
    }),
  );
});
