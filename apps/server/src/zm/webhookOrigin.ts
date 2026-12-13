/**
 * Upstream fills in a task's webhook URL only from a T3 Connect link. A self-hosted home without one
 * names the public origin that forwards `/api/hooks/*` to it in `Z3_PUBLIC_HOOK_BASE`, so Settings
 * and the MCP tools show a URL senders can use. A T3 Connect link, when present, still wins.
 */
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import {
  ScheduledTaskWebhookOrigin,
  WEBHOOK_ROUTE_PREFIX,
} from "../scheduledTasks/ScheduledTaskService.ts";

const PUBLIC_HOOK_BASE_ENV = "Z3_PUBLIC_HOOK_BASE";

/** `https://hooks.example/` becomes `https://hooks.example/api/hooks`; anything but an http(s) origin is null. */
function publicHookBaseUrl(value: string): string | null {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "") {
    return null;
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}${WEBHOOK_ROUTE_PREFIX}`;
}

export const layer = Layer.effect(
  ScheduledTaskWebhookOrigin,
  Effect.gen(function* () {
    const upstream = yield* ScheduledTaskWebhookOrigin;
    const configured = yield* Config.String(PUBLIC_HOOK_BASE_ENV).pipe(Config.option);
    if (Option.isNone(configured) || configured.value.trim() === "") return upstream;
    const base = publicHookBaseUrl(configured.value.trim());
    if (base === null) {
      yield* Effect.logWarning(`${PUBLIC_HOOK_BASE_ENV} is not an http(s) origin; ignoring it`);
      return upstream;
    }
    return upstream.pipe(
      Effect.map((origin) =>
        origin.relayHookBaseUrl === null ? { relayHookBaseUrl: base } : origin,
      ),
    );
  }),
);
