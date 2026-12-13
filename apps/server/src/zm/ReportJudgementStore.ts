/**
 * Keeps the report judge's answers (packages/zm-client/src/reportJudge.ts) in a file under the Z3
 * home, so a restart does not pay for the same reports again.
 */
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  StoredJudgement,
  type JudgementStore,
  type StoredJudgements,
} from "@t3tools/zm-client/reportJudge";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";

const StoredFile = Schema.fromJsonString(
  Schema.Struct({
    v: Schema.Literal(1),
    judged: Schema.Array(Schema.Tuple([Schema.String, StoredJudgement])),
  }),
);

export class ReportJudgementStore extends Context.Service<ReportJudgementStore, JudgementStore>()(
  "t3/zm/ReportJudgementStore",
) {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const { baseDir } = yield* ServerConfig.ServerConfig;
  const filePath = path.join(baseDir, "zm", "report-judgements.json");
  const decode = Schema.decodeUnknownEffect(StoredFile);
  const encode = Schema.encodeEffect(StoredFile);

  // A file this version cannot read starts over.
  const load = Effect.gen(function* () {
    if (!(yield* fs.exists(filePath))) return [];
    return (yield* decode(yield* fs.readFileString(filePath))).judged;
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("zm report judge: could not read judgements", {
        reason: error.message,
      }).pipe(Effect.as<StoredJudgements>([])),
    ),
    Effect.withSpan("zm.reportJudgementStore.load"),
  );

  const save = Effect.fn("zm.reportJudgementStore.save")(
    function* (judged: StoredJudgements) {
      yield* writeFileStringAtomically({
        filePath,
        contents: `${yield* encode({ v: 1, judged })}\n`,
      });
    },
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
    Effect.provideService(HostProcess.Platform, platform),
    Effect.catch((error) =>
      Effect.logWarning("zm report judge: could not save judgements", { reason: error.message }),
    ),
  );

  return ReportJudgementStore.of({ load, save });
});

export const layer = Layer.effect(ReportJudgementStore, make);
