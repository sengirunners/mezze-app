import * as NodeOS from "node:os";

import type {
  ZmKeyGroupAddInput,
  ZmKeyGroupGroupInput,
  ZmKeyGroupKeyInput,
  ZmKeyGroupReorderInput,
  ZmKeyGroupSetEnabledInput,
  ZmKeyGroupSetOneShotInput,
} from "@t3tools/zm-client/keyGroups";
import { ZM_WS_METHODS } from "@t3tools/zm-client/rpc";
import { ZmError } from "@t3tools/zm-client/schema";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import * as ServerConfig from "../../config.ts";
import * as KeyGroups from "./KeyGroups.ts";

// The key-group errors' messages are fixed text and never carry a key.
const toZmError = (cause: KeyGroups.KeyGroupsError) =>
  new ZmError({ reason: "command_failed", message: cause.message });

/**
 * The `zm.keyGroup*` RPCs (spread beside makeZmWsHandlers). Import reads one fixed file, resolved
 * on this server, so a client can never make the server read a path of its choosing.
 */
export const makeZmKeyGroupWsHandlers = Effect.fn("zm.keyGroups.makeWsHandlers")(function* (
  options: { readonly envFilePath?: string } = {},
) {
  const groups = yield* KeyGroups.KeyGroups;
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const envFilePath =
    options.envFilePath ?? path.join(NodeOS.homedir(), ".config", "mezze-anthropic.env");
  return {
    [ZM_WS_METHODS.keyGroups]: (_input: {}) =>
      groups.list.pipe(
        Effect.map((list) => ({ port: config.port, groups: list })),
        Effect.mapError(toZmError),
      ),
    [ZM_WS_METHODS.keyGroupAdd]: (input: ZmKeyGroupAddInput) =>
      groups.addKey(input).pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.keyGroupRemove]: (input: ZmKeyGroupKeyInput) =>
      groups.removeKey(input).pipe(Effect.as({}), Effect.mapError(toZmError)),
    [ZM_WS_METHODS.keyGroupSetEnabled]: (input: ZmKeyGroupSetEnabledInput) =>
      groups.setEnabled(input).pipe(Effect.as({}), Effect.mapError(toZmError)),
    [ZM_WS_METHODS.keyGroupReorder]: (input: ZmKeyGroupReorderInput) =>
      groups.reorder(input).pipe(Effect.as({}), Effect.mapError(toZmError)),
    [ZM_WS_METHODS.keyGroupSetOneShot]: (input: ZmKeyGroupSetOneShotInput) =>
      groups.setOneShot(input).pipe(Effect.as({}), Effect.mapError(toZmError)),
    [ZM_WS_METHODS.keyGroupImport]: (input: ZmKeyGroupGroupInput) =>
      groups
        .importEnvFile({ group: input.group, path: envFilePath })
        .pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.keyGroupClientKey]: (input: ZmKeyGroupGroupInput) =>
      groups.clientKey(input.group).pipe(
        Effect.map((clientKey) => ({ clientKey })),
        Effect.mapError(toZmError),
      ),
  };
});
