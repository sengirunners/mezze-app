import { assert, describe, it } from "@effect/vitest";
import { ZmError } from "@t3tools/zm-client/schema";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import { ChildProcessSpawner } from "effect/process";

import { exitReason, judged, make } from "./claudeOneShot.ts";

describe("make", () => {
  const spawnFailing = (reason: "NotFound" | "PermissionDenied") =>
    Effect.gen(function* () {
      const oneShot = yield* make();
      return yield* oneShot({
        label: "Check",
        model: "haiku",
        jsonSchema: "{}",
        decode: Schema.decodeUnknownEffect(Schema.String),
        prompt: "hi",
      }).pipe(Effect.flip, Effect.scoped);
    }).pipe(
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() =>
          Effect.fail(
            PlatformError.systemError({ _tag: reason, module: "ChildProcess", method: "spawn" }),
          ),
        ),
      ),
      Effect.provide(NodeServices.layer),
    );

  it.effect("tells a missing claude binary from a failed call", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* spawnFailing("NotFound")).reason, "not_installed");
      assert.strictEqual((yield* spawnFailing("PermissionDenied")).reason, "command_failed");
    }),
  );
});

describe("judged", () => {
  it.effect("is held, not failed, when no model answers", () =>
    Effect.gen(function* () {
      const answer = yield* judged(Effect.succeed("decision"));
      assert.deepStrictEqual(answer, { _tag: "answer", value: "decision" });
      const held = yield* judged(
        Effect.fail(new ZmError({ reason: "command_failed", message: "Report judge: timed out" })),
      );
      assert.deepStrictEqual(held, { _tag: "held", reason: "Report judge: timed out" });
    }),
  );
});

describe("exitReason", () => {
  const warning = "claude.ai connectors are disabled because ANTHROPIC_API_KEY is set";
  it("names the API error claude printed on stdout, not stderr's warning", () => {
    const stdout = JSON.stringify({
      type: "result",
      is_error: true,
      result: "API Error: 429 rate_limit_error",
    });
    assert.strictEqual(exitReason(stdout, warning), "API Error: 429 rate_limit_error");
  });
  it("reads the last result of a message list", () => {
    const stdout = JSON.stringify([
      { type: "system" },
      { type: "result", is_error: true, result: "API Error: 529 overloaded" },
    ]);
    assert.strictEqual(exitReason(stdout, warning), "API Error: 529 overloaded");
  });
  it("falls back to stderr when stdout is not a failed run", () => {
    assert.strictEqual(exitReason("", warning), warning);
    assert.strictEqual(exitReason("not json", ` ${warning}\n`), warning);
  });
});
