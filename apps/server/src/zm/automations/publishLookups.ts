/**
 * What the publish plan asks of the outside: zm's answers (which project a folder belongs to, who
 * reads a project) and the brick's projects file. Tests provide a fake.
 */
import { ZmError, ZmPeople, ZmProjectWhy } from "@t3tools/zm-client/schema";
import { runZm, runZmJson, zmBinary } from "@t3tools/zm-client/server";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../../config.ts";
import {
  type AutomationStoreMode,
  env,
  parseProjects,
  PROJECTS_FILE,
  readProjectsFile,
  readStoreFile,
  STORE_FILE,
} from "./StoreMode.ts";

export interface PublishLookupsShape {
  /** The zm project a folder belongs to, or undefined when zm names none. */
  readonly zmProjectOf: (root: string) => Effect.Effect<string | undefined>;
  /** The names of the project's owners and admins; null when zm could not say. */
  readonly readers: (project: string) => Effect.Effect<ReadonlyArray<string> | null>;
  readonly projectsFile: {
    readonly read: Effect.Effect<ReadonlyArray<string> | "unreadable" | undefined>;
    /** Reads, lets `next` pick the new list, writes it, then runs `then`, one caller at a time. */
    readonly update: <A, E>(
      next: (
        current: ReadonlyArray<string> | "unreadable" | undefined,
      ) => Effect.Effect<ReadonlyArray<string>, E>,
      then: (written: ReadonlyArray<string>) => Effect.Effect<A>,
    ) => Effect.Effect<A, E | ZmError>;
  };
  /** `Z3_AUTOMATION_PROJECTS`, which wins over the file. */
  readonly envProjects: ReadonlyArray<string> | undefined;
  /** The store mode saved for the next start; none when missing or unreadable. */
  readonly storeFile: Effect.Effect<AutomationStoreMode | undefined>;
  /** Whether `Z3_AUTOMATION_STORE` is set, which wins over the store file. */
  readonly envStore: boolean;
}

export class ZmPublishLookups extends Context.Service<ZmPublishLookups, PublishLookupsShape>()(
  "t3/zm/automations/publishLookups/ZmPublishLookups",
) {}

const encodeProjectsFile = Schema.encodeSync(
  Schema.fromJsonString(Schema.Struct({ projects: Schema.Array(Schema.String) })),
);

const decodeWhy = Schema.decodeEffect(Schema.fromJsonString(ZmProjectWhy));

/** The zm project a folder belongs to, by zm's own resolution. */
export const zmProjectOfFolder = Effect.fn("zm.automations.zmProjectOfFolder")(function* (
  root: string,
) {
  return yield* runZm({ bin: zmBinary(), args: ["project", "why", "--json"], cwd: root }).pipe(
    Effect.flatMap(decodeWhy),
    Effect.map((why) => why.project?.slug),
    Effect.orElseSucceed(() => undefined),
  );
});

export const makeLive = Effect.fn("zm.automations.publishLookups.make")(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const provide = Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner);
  const file = path.join(config.stateDir, PROJECTS_FILE);
  const lock = yield* Semaphore.make(1);
  const random = yield* SecureRandom.SecureRandom;
  const read = readProjectsFile(file).pipe(
    Effect.provideService(FileSystem.FileSystem, fileSystem),
  );
  const write = Effect.fn("zm.automations.publishLookups.write")(function* (
    projects: ReadonlyArray<string>,
  ) {
    const temp = `${file}.${process.pid}.${yield* random.uuidV4()}.tmp`;
    return yield* fileSystem.makeDirectory(config.stateDir, { recursive: true }).pipe(
      Effect.andThen(fileSystem.writeFileString(temp, `${encodeProjectsFile({ projects })}\n`)),
      Effect.andThen(fileSystem.rename(temp, file)),
      Effect.mapError(
        (cause) =>
          new ZmError({
            reason: "command_failed",
            message: `The projects file could not be written: ${cause.message}`,
          }),
      ),
    );
  });
  const projectsFile: PublishLookupsShape["projectsFile"] = {
    read,
    update: (next, then) =>
      lock.withPermits(1)(
        read.pipe(
          Effect.flatMap(next),
          // An interrupt between the rename and `then` would leave the file and the claim apart.
          Effect.flatMap((written) =>
            Effect.uninterruptible(write(written).pipe(Effect.andThen(then(written)))),
          ),
        ),
      ),
  };
  return {
    zmProjectOf: (root) => zmProjectOfFolder(root).pipe(provide),
    readers: (project) =>
      runZmJson([`--project=${project}`, "people", "--json"], ZmPeople).pipe(
        provide,
        Effect.map((directory) => directory.people.map((person) => person.name)),
        Effect.orElseSucceed(() => null),
      ),
    projectsFile,
    envProjects: parseProjects(yield* env("Z3_AUTOMATION_PROJECTS")),
    storeFile: readStoreFile(path.join(config.stateDir, STORE_FILE)).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    ),
    envStore: (yield* env("Z3_AUTOMATION_STORE")) !== undefined,
  } satisfies PublishLookupsShape;
});
