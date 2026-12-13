/** A JSON list in the server's state folder: read whole, replaced atomically, one writer at a time. */
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../../config.ts";
import { CloudRunError } from "./contract.ts";

// The MCP tools, the Automations panel and automation runs each make their own CloudRuns; one
// lock per file keeps their writes from losing each other's.
const locks = new Map<string, Semaphore.Semaphore>();
const lockFor = (file: string) => {
  const existing = locks.get(file);
  if (existing) return existing;
  const made = Semaphore.makeUnsafe(1);
  locks.set(file, made);
  return made;
};

export const make = Effect.fn("zm.cloudRuns.jsonList.make")(function* <A, I>(
  fileName: string,
  item: Schema.Codec<A, I>,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(config.stateDir, fileName);
  const lock = lockFor(file);
  const json = fromJsonStringPretty(Schema.Array(item));
  const decode = Schema.decodeUnknownEffect(json);
  const encode = Schema.encodeEffect(json);

  // Only a missing file is empty: treating an unreadable one so would overwrite everything in it.
  const read: Effect.Effect<ReadonlyArray<A>, CloudRunError> = fs.readFileString(file).pipe(
    Effect.flatMap(decode),
    Effect.catchIf(
      (error) => error._tag === "PlatformError" && error.reason._tag === "NotFound",
      () => Effect.succeed<ReadonlyArray<A>>([]),
    ),
    Effect.mapError(
      (error) => new CloudRunError({ message: `Cannot read ${fileName}: ${error.message}` }),
    ),
  );

  /** Replaces the list with what `change` makes of it, and answers the new list. */
  const update = (
    change: (items: ReadonlyArray<A>) => Effect.Effect<ReadonlyArray<A>, CloudRunError>,
  ) =>
    lock.withPermit(
      Effect.gen(function* () {
        const next = yield* change(yield* read);
        yield* Effect.gen(function* () {
          yield* fs.makeDirectory(config.stateDir, { recursive: true });
          yield* fs.writeFileString(`${file}.tmp`, yield* encode(next));
          yield* fs.rename(`${file}.tmp`, file);
        }).pipe(
          Effect.mapError(
            (error) => new CloudRunError({ message: `Cannot write ${fileName}: ${error.message}` }),
          ),
        );
        return next;
      }),
    );

  return { read, update };
});
