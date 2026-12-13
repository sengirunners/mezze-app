import type { ZmKeptWorktreesInput } from "@t3tools/zm-client/keptWorktrees";
import { ZM_WS_METHODS } from "@t3tools/zm-client/rpc";
import * as Effect from "effect/Effect";

import * as KeptWorktrees from "./KeptWorktrees.ts";

/** The `zm.keptWorktrees` RPC (spread beside makeZmWsHandlers): the brick's last scan, that thread checked again when it names one. */
export const makeZmKeptWorktreeWsHandlers = Effect.fn("zm.keptWorktrees.makeWsHandlers")(
  function* () {
    const service = yield* KeptWorktrees.KeptWorktrees;
    return {
      [ZM_WS_METHODS.keptWorktrees]: (input: ZmKeptWorktreesInput) =>
        service.current(input.threadId),
    };
  },
);
