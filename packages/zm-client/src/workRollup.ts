import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { isNoRoute, withProject, zmAnswerDetail, zmSocketRequest } from "./approver.ts";
import { ZmError, ZmWorkRollup, type ZmWorkRollupInput } from "./schema.ts";

const decodeRollup = Schema.decodeUnknownEffect(ZmWorkRollup);

/**
 * zm's own themes and epics (`GET /v0/work/rollup`): counts and live claims per node. The
 * grouping is zm's; the app never works themes out from issue parents.
 */
export const readWorkRollup = Effect.fn("zm.workRollup")(function* (input: ZmWorkRollupInput) {
  const path = "/v0/work/rollup";
  const answer = yield* zmSocketRequest(
    "GET",
    input.project === undefined ? path : withProject(path, input.project),
  );
  if (answer.status < 200 || answer.status >= 300) {
    return yield* new ZmError({
      reason: "command_failed",
      message: isNoRoute(answer)
        ? "This zm is too old to group issues into themes. Update zm."
        : zmAnswerDetail(answer),
      status: answer.status,
    });
  }
  return yield* decodeRollup(answer.body).pipe(
    Effect.mapError(
      () =>
        // oxlint-disable-next-line t3code/require-error-cause -- ZmError goes to clients, and the cause would quote zm's raw output.
        new ZmError({
          reason: "unexpected_output",
          message: "zm's themes answer is not what Mezze reads.",
        }),
    ),
  );
});
