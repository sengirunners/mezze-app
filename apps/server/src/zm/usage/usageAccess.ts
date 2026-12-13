import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  resolveProviderInstanceEnabled,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ServerSettings from "../../serverSettings.ts";

export const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
export const CODEX_DRIVER = ProviderDriverKind.make("codex");

/**
 * Upstream's Usage access answer (Settings → Providers → Usage access) for a driver's default
 * instance. The fork's readers open the default home, so they follow that instance; unasked is no.
 */
export const usageAllowedFor = (settings: ServerSettings.ServerSettingsService["Service"]) =>
  Effect.fn("zm.usage.usageAllowed")(function* (driver: ProviderDriverKind) {
    const current = yield* settings.getSettings.pipe(
      Effect.tapError((error) =>
        Effect.logWarning("Server settings could not be read; usage stays closed", error),
      ),
      Effect.option,
    );
    if (current._tag === "None") return false;
    const instance = current.value.providerInstances[defaultInstanceIdForDriver(driver)];
    return instance?.usageAccess === "allowed" && resolveProviderInstanceEnabled(instance);
  });
