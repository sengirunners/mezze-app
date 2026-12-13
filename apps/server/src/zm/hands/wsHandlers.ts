import type { ZmAskHandStartInput, ZmAskHandThreadsInput } from "@t3tools/zm-client/hand";
import { ZM_WS_METHODS } from "@t3tools/zm-client/rpc";
import * as Effect from "effect/Effect";

import * as ZmHands from "./ZmHands.ts";

/**
 * `zm.askHandStart`: a hand ask's press starts the approver's own agent here. `zm.askHandThreads`:
 * which asks already have that thread. Spread into the sessions handlers.
 */
export const makeZmHandWsHandlers = Effect.fn("zm.hands.makeWsHandlers")(function* () {
  const hands = yield* ZmHands.make();
  return {
    [ZM_WS_METHODS.askHandStart]: (input: ZmAskHandStartInput) => hands.start(input),
    [ZM_WS_METHODS.askHandThreads]: (input: ZmAskHandThreadsInput) => hands.threads(input),
  };
});
