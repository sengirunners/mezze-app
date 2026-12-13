import { assert, describe, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ScheduledTaskWebhookOrigin } from "../scheduledTasks/ScheduledTaskService.ts";
import * as ZmWebhookOrigin from "./webhookOrigin.ts";

const originWith = (env: Record<string, string>, relayHookBaseUrl: string | null) =>
  Effect.gen(function* () {
    const read = yield* ScheduledTaskWebhookOrigin;
    return (yield* read).relayHookBaseUrl;
  }).pipe(
    Effect.provide(
      ZmWebhookOrigin.layer.pipe(
        Layer.provide(
          Layer.succeed(ScheduledTaskWebhookOrigin, Effect.succeed({ relayHookBaseUrl })),
        ),
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
      ),
    ),
  );

describe("ZmWebhookOrigin", () => {
  it.effect("uses the public hook base when T3 Connect gives none", () =>
    Effect.gen(function* () {
      const env = { Z3_PUBLIC_HOOK_BASE: "https://hooks.example.com/" };
      assert.strictEqual(yield* originWith(env, null), "https://hooks.example.com/api/hooks");
    }),
  );

  it.effect("keeps a T3 Connect relay base over the public one", () =>
    Effect.gen(function* () {
      const relay = "https://relay.example.com/v1/hooks/0123456789abcdef";
      const env = { Z3_PUBLIC_HOOK_BASE: "https://hooks.example.com" };
      assert.strictEqual(yield* originWith(env, relay), relay);
    }),
  );

  it.effect("ignores an unset or unusable value", () =>
    Effect.gen(function* () {
      assert.isNull(yield* originWith({}, null));
      assert.isNull(yield* originWith({ Z3_PUBLIC_HOOK_BASE: "ftp://hooks.example.com" }, null));
      assert.isNull(
        yield* originWith({ Z3_PUBLIC_HOOK_BASE: "https://hooks.example.com?x=1" }, null),
      );
    }),
  );
});
