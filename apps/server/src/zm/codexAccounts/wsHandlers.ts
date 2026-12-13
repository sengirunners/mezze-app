import type { CodexAccountInput } from "@t3tools/zm-client/codexAccounts";
import { ZM_WS_METHODS } from "@t3tools/zm-client/rpc";
import * as Effect from "effect/Effect";

import * as CodexAccounts from "./CodexAccounts.ts";

/** The `zm.codexAccount*` RPCs (spread beside makeZmWsHandlers). */
export const makeZmCodexAccountWsHandlers = Effect.fn("zm.codexAccounts.makeWsHandlers")(
  function* () {
    const accounts = yield* CodexAccounts.CodexAccounts;
    return {
      [ZM_WS_METHODS.codexAccounts]: (_input: {}) => accounts.list,
      [ZM_WS_METHODS.codexAccountSwitch]: (input: CodexAccountInput) => accounts.switchTo(input.id),
      [ZM_WS_METHODS.codexAccountAdd]: (_input: {}) => accounts.add,
      [ZM_WS_METHODS.codexAccountRemove]: (input: CodexAccountInput) => accounts.remove(input.id),
    };
  },
);
