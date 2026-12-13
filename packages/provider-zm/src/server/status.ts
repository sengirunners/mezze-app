import type { ServerProviderModel } from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { readZmHealth } from "@t3tools/zm-client/sessions";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  buildServerProvider,
  type ProviderProbeResult,
  providerModelsFromSettings,
  type ServerProviderDraft,
} from "@t3tools/provider-core/server/snapshotProbe";
import type { ZmSettings } from "../settings.ts";
import { ZM_BUILT_IN_MODELS, ZM_DEFAULT_MODEL } from "./models.ts";

const ZM_MODEL_CAPABILITIES = createModelCapabilities({ optionDescriptors: [] });

// T3 starts every zm session with `approvals: ask`, the only mode zm enforces in the runtime.
const ZM_PRESENTATION = {
  displayName: "zm",
  showInteractionModeToggle: false,
  supportsConversationRollback: false,
  supportedRuntimeModes: ["approval-required"],
} as const;

const zmModels = (settings: ZmSettings): ReadonlyArray<ServerProviderModel> =>
  providerModelsFromSettings(
    ZM_BUILT_IN_MODELS.map((model) => ({
      slug: model.slug,
      name: model.name,
      isCustom: false,
      ...(model.slug === ZM_DEFAULT_MODEL ? { isDefault: true } : {}),
      capabilities: ZM_MODEL_CAPABILITIES,
    })),
    settings.customModels,
    ZM_MODEL_CAPABILITIES,
  );

const snapshot = (
  settings: ZmSettings,
  checkedAt: string,
  probe: ProviderProbeResult,
): ServerProviderDraft => ({
  ...buildServerProvider({
    presentation: ZM_PRESENTATION,
    enabled: settings.enabled,
    checkedAt,
    models: zmModels(settings),
    probe,
  }),
  supportsTextGeneration: false,
});

export const buildInitialZmProviderSnapshot = (settings: ZmSettings) =>
  Effect.map(DateTime.now, (now) =>
    snapshot(settings, DateTime.formatIso(now), {
      installed: settings.enabled,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: settings.enabled ? "Checking the zm daemon..." : "zm is disabled in settings.",
    }),
  );

/** Reads `GET /v0/health` on the daemon's socket; it opens no session. */
export const checkZmProviderStatus = Effect.fn("checkZmProviderStatus")(function* (
  settings: ZmSettings,
  socketPath: string,
) {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  if (!settings.enabled)
    return snapshot(settings, checkedAt, {
      installed: false,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: "zm is disabled in settings.",
    });
  return yield* readZmHealth(socketPath).pipe(
    Effect.timeout("5 seconds"),
    Effect.match({
      onFailure: (cause) =>
        snapshot(settings, checkedAt, {
          installed: false,
          version: null,
          status: "error",
          auth: { status: "unknown" },
          message:
            cause._tag === "ZmSessionError"
              ? cause.message
              : `The zm daemon on ${socketPath} did not answer.`,
        }),
      onSuccess: (health) =>
        snapshot(settings, checkedAt, {
          installed: true,
          version: health.version ?? null,
          status: health.ok ? "ready" : "warning",
          // zm acts as this machine's owner on its socket; the agents' own logins are theirs.
          auth: { status: "authenticated", label: health.machine ?? "this machine" },
          ...(health.ok ? {} : { message: "The zm daemon reports a self-check problem." }),
        }),
    }),
  );
});
