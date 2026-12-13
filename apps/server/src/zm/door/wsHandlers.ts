import { ZM_WS_METHODS } from "@t3tools/zm-client/rpc";
import type {
  ZmDoorDeliveriesInput,
  ZmDoorSetOnInput,
  ZmDoorTaskInput,
} from "@t3tools/zm-client/schema";
import { ZmError } from "@t3tools/zm-client/schema";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as Door from "./Door.ts";

const isZmError = Schema.is(ZmError);
const toZmError = (cause: { readonly message: string }) =>
  isZmError(cause) ? cause : new ZmError({ reason: "command_failed", message: cause.message });

/** The `zm.door*` RPCs (spread beside makeZmWsHandlers), served by the door service. */
export const makeZmDoorWsHandlers = Effect.fn("zm.door.makeWsHandlers")(function* () {
  const door = yield* Door.ZmDoor;
  return {
    [ZM_WS_METHODS.doorStatus]: (_input: {}) => door.status.pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.doorSetOn]: (input: ZmDoorSetOnInput) =>
      door.setOn(input.on).pipe(Effect.as({}), Effect.mapError(toZmError)),
    [ZM_WS_METHODS.doorRotate]: (input: ZmDoorTaskInput) =>
      door.rotate(input.taskId).pipe(Effect.as({}), Effect.mapError(toZmError)),
    [ZM_WS_METHODS.doorDeliveries]: (input: ZmDoorDeliveriesInput) =>
      door.deliveries(input.taskId, input.limit).pipe(Effect.mapError(toZmError)),
  };
});
