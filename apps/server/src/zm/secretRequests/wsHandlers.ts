import { ZM_WS_METHODS } from "@t3tools/zm-client/rpc";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { listPendingSecretRequests } from "./ZmSecretRequests.ts";

/** `zm.secretRequests`, which the server answers from its own projection. */
export const makeZmSecretRequestWsHandlers = Effect.fn("zm.secretRequests.makeWsHandlers")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    return {
      [ZM_WS_METHODS.secretRequests]: () =>
        listPendingSecretRequests().pipe(Effect.provideService(SqlClient.SqlClient, sql)),
    };
  },
);
