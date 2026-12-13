import { ZM_WS_METHODS } from "@t3tools/zm-client/rpc";
import type { ZmUsageInput } from "@t3tools/zm-client/usage";
import * as Effect from "effect/Effect";

import * as ZmUsage from "./ZmUsage.ts";

/** `zm.usageBreakdown`, which the server answers itself (spread beside makeZmWsHandlers). */
export const makeZmUsageWsHandlers = Effect.fn("zm.usage.makeWsHandlers")(function* () {
  const usage = yield* ZmUsage.make();
  return {
    [ZM_WS_METHODS.usageBreakdown]: (input: ZmUsageInput) => usage.breakdown(input),
  };
});
