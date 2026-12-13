import type { ZmLaneStartInput, ZmLaneSuggestInput } from "@t3tools/zm-client/lanes";
import { ZM_WS_METHODS } from "@t3tools/zm-client/rpc";
import * as Effect from "effect/Effect";

import * as ZmLanes from "./ZmLanes.ts";

/** `zm.laneSuggest` and `zm.laneStart`, which need the thread's folder (spread beside makeZmWsHandlers). */
export const makeZmLaneWsHandlers = Effect.fn("zm.lanes.makeWsHandlers")(function* () {
  const lanes = yield* ZmLanes.make();
  return {
    [ZM_WS_METHODS.laneSuggest]: (input: ZmLaneSuggestInput) => lanes.suggest(input),
    [ZM_WS_METHODS.laneStart]: (input: ZmLaneStartInput) => lanes.start(input),
  };
});
