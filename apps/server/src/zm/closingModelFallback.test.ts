import { assert, it } from "@effect/vitest";
import { ZmError } from "@t3tools/zm-client/schema";
import * as Effect from "effect/Effect";

import { withClosingModelFallback } from "./closingModelFallback.ts";

const failed = (message: string, reason: ZmError["reason"] = "command_failed") =>
  Effect.fail(new ZmError({ reason, message }));

it.effect("uses Luna when the closing check hits Claude's quota", () =>
  Effect.gen(function* () {
    const result = yield* withClosingModelFallback(
      failed("Closing question check (haiku): claude exited 1: You've hit your 5-hour limit"),
      Effect.succeed({ asksOwner: true }),
    );
    assert.deepStrictEqual(result, { asksOwner: true });
  }),
);

it.effect("preserves the primary answer and doesn't retry invalid output", () =>
  Effect.gen(function* () {
    const unused = Effect.die("Luna should not run");
    const answer = yield* withClosingModelFallback(Effect.succeed(false), unused);
    assert.strictEqual(answer, false);
    const error = yield* withClosingModelFallback(failed("Invalid JSON"), unused).pipe(Effect.flip);
    assert.strictEqual(error.message, "Invalid JSON");
  }),
);

it.effect("reports both failures when neither provider is available", () =>
  Effect.gen(function* () {
    const error = yield* withClosingModelFallback(
      failed("Claude is missing", "not_installed"),
      failed("Luna is unavailable"),
    ).pipe(Effect.flip);
    assert.strictEqual(error.message, "Claude is missing; Luna is unavailable");
  }),
);
