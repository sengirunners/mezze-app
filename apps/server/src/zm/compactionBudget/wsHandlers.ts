import type {
  ZmCompactionStatus,
  ZmCompactionStatusInput,
} from "@t3tools/zm-client/compactionBudget";
import { ZM_WS_METHODS } from "@t3tools/zm-client/rpc";
import { ZmError } from "@t3tools/zm-client/schema";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerSettingsService } from "../../serverSettings.ts";
import { claudeOwnCompactionWindow } from "./status.ts";
import { readThreadTokens } from "./threadTokens.ts";

const refuse = (message: string) => new ZmError({ reason: "command_failed", message });

/** `zm.compactionStatus` and `zm.threadTokens` (spread beside makeZmWsHandlers). */
export const makeZmCompactionWsHandlers = Effect.fn("zm.compaction.makeWsHandlers")(function* () {
  const settings = yield* ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hostEnvironment = yield* HostProcess.Environment;
  const sql = yield* SqlClient.SqlClient;
  const ownWindow: (input: ZmCompactionStatusInput) => Effect.Effect<ZmCompactionStatus, ZmError> =
    Effect.fn("zm.compaction.ownWindow")(
      function* (input: ZmCompactionStatusInput) {
        const current = yield* settings.getSettings.pipe(
          Effect.mapError((error) =>
            refuse(`Cannot read the server's providers: ${error.message}`),
          ),
        );
        const instance = Object.entries(current.providerInstances).find(
          ([id]) => id === input.instanceId,
        )?.[1];
        if (instance?.driver !== "claudeAgent") {
          return yield* refuse(`No Claude provider ${input.instanceId} on this server.`);
        }
        return yield* claudeOwnCompactionWindow(instance, hostEnvironment).pipe(
          Effect.mapError((error) =>
            refuse(`Claude provider ${input.instanceId}: ${error.message}`),
          ),
        );
      },
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
  return {
    [ZM_WS_METHODS.compactionStatus]: ownWindow,
    [ZM_WS_METHODS.threadTokens]: () =>
      readThreadTokens().pipe(Effect.provideService(SqlClient.SqlClient, sql)),
  };
});
