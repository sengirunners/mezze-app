/**
 * The writer for the store switch (docs/zm/automations.md, "Automations as zm records"): saves the
 * mode in the brick's file, which a server reads at start. It never changes the running server's
 * mode and never restarts it, so the answer always says a restart is needed.
 */
import {
  type AutomationStoreMode,
  type ZmAutomationStoreSetResult,
} from "@t3tools/zm-client/automations";
import { ZmError } from "@t3tools/zm-client/schema";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ServerConfig from "../../config.ts";
import { env, encodeStoreFile, STORE_FILE } from "./StoreMode.ts";
import { ZmAutomationRecordStore } from "./ZmStoreScheduledTasks.ts";

const writeStoreFile = Effect.fn("zm.automations.writeStoreFile")(function* (
  stateDir: string,
  mode: AutomationStoreMode,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const file = path.join(stateDir, STORE_FILE);
  const temp = `${file}.${process.pid}.${yield* random.uuidV4()}.tmp`;
  yield* fileSystem.makeDirectory(stateDir, { recursive: true }).pipe(
    Effect.andThen(fileSystem.writeFileString(temp, `${encodeStoreFile({ mode })}\n`)),
    Effect.andThen(fileSystem.rename(temp, file)),
    Effect.mapError(
      (cause) =>
        new ZmError({
          reason: "command_failed",
          message: `The store file could not be written: ${cause.message}`,
        }),
    ),
  );
});

/** `zm.automationStoreSet`. */
export const setStoreMode = Effect.fn("zm.automations.setStoreMode")(function* (
  mode: AutomationStoreMode,
) {
  const config = yield* ServerConfig.ServerConfig;
  const record = yield* Effect.serviceOption(ZmAutomationRecordStore);
  const running = Option.isSome(record) ? (yield* record.value.claim.status).mode : ("z3" as const);
  yield* writeStoreFile(config.stateDir, mode);
  return {
    mode,
    runningMode: running,
    envWins: (yield* env("Z3_AUTOMATION_STORE")) !== undefined,
    restartNeeded: true,
  } satisfies ZmAutomationStoreSetResult;
});
