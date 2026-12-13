import { ZmError } from "@t3tools/zm-client/schema";
import * as Effect from "effect/Effect";

export const withClosingModelFallback = <A>(
  claude: Effect.Effect<A, ZmError>,
  codex: Effect.Effect<A, ZmError>,
) =>
  claude.pipe(
    Effect.catch((failure) => {
      const unavailable =
        failure.reason === "not_installed" ||
        /: timed out$|: claude exited \d+: .*\b(?:limit|rate_limit_error|quota|401|429|503|529|overloaded|unavailable|not logged in|login required|unauthorized|authentication(?:_error)?)\b/i.test(
          failure.message,
        );
      return unavailable
        ? codex.pipe(
            Effect.mapError(
              (fallback) =>
                new ZmError({
                  reason: "command_failed",
                  message: `${failure.message}; ${fallback.message}`,
                }),
            ),
          )
        : Effect.fail(failure);
    }),
  );
