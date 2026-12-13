// oxlint-disable effecttsgo/node-builtin-import -- joins the store path the same way askThreads.ts does.
/**
 * A dev seed's copied threads are still bound to the developer's real agent sessions, so a zm
 * ask answer sent to one resumes that session from the dev server. The seed resets Z3's zm
 * stores and records its time; ask delivery skips threads created before it.
 */
import * as NodePath from "node:path";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import { askThreadStorePath } from "./askThreads.ts";
import { closingQuestionStorePath } from "./closingQuestions.ts";
import { laneAskStorePath } from "./laneAsks.ts";
import { providerQuestionStorePath } from "./providerQuestions.ts";

const DevSeed = Schema.fromJsonString(Schema.Struct({ seededAt: Schema.String }));
const encodeDevSeed = Schema.encodeEffect(DevSeed);
const decodeDevSeed = Schema.decodeEffect(DevSeed);

const devSeedPath = (home: string) => NodePath.join(NodePath.resolve(home), "zm", "dev-seed.json");

export const forgetZmThreadState = Effect.fn("zm.devSeed.forgetThreadState")(function* (
  home: string,
) {
  const fs = yield* FileSystem.FileSystem;
  for (const file of [
    askThreadStorePath(home),
    closingQuestionStorePath(home),
    laneAskStorePath(home),
    providerQuestionStorePath(home),
  ]) {
    yield* fs.remove(file, { force: true });
  }
  const seededAt = DateTime.formatIso(yield* DateTime.now);
  yield* fs.makeDirectory(NodePath.dirname(devSeedPath(home)), { recursive: true, mode: 0o700 });
  yield* fs.writeFileString(devSeedPath(home), yield* encodeDevSeed({ seededAt }));
});

/** When this home's database was last rebuilt from real data; undefined for a home never seeded. */
export const devSeedTime = Effect.fn("zm.devSeed.seedTime")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs
    .readFileString(devSeedPath(home))
    .pipe(Effect.orElseSucceed(() => undefined));
  if (text === undefined) return undefined;
  const seed = yield* decodeDevSeed(text).pipe(Effect.orElseSucceed(() => undefined));
  return seed?.seededAt;
});
