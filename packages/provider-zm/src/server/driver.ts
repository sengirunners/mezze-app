import { TextGenerationError } from "@t3tools/contracts";
import { makeZmSocketSessions, zmSocketPath } from "@t3tools/zm-client/sessions";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import type * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import { ZmSettings } from "../settings.ts";
import { makeZmAdapterV2 } from "./adapter.ts";
import { ZM_DRIVER_KIND } from "./models.ts";
import { buildInitialZmProviderSnapshot, checkZmProviderStatus } from "./status.ts";

const decodeZmSettings = Schema.decodeSync(ZmSettings);
// zm updates itself (`zm daemon update`); T3 never runs it.
const MAINTENANCE = makeManualOnlyProviderMaintenanceCapabilities({
  provider: ZM_DRIVER_KIND,
  packageName: null,
});

// Every zm session is a real agent session on this machine; titles and commits use another provider.
const unsupportedTextGeneration: ProviderTextGeneration = (() => {
  const unsupported = (operation: string) =>
    Effect.fail(
      new TextGenerationError({ operation, detail: "zm does not provide text generation." }),
    );
  return {
    generateCommitMessage: () => unsupported("generateCommitMessage"),
    generatePrContent: () => unsupported("generatePrContent"),
    generateBranchName: () => unsupported("generateBranchName"),
    generateThreadTitle: () => unsupported("generateThreadTitle"),
    generateReviewGuide: () => unsupported("generateReviewGuide"),
    generateTranscriptionPostProcessing: () => unsupported("generateTranscriptionPostProcessing"),
  };
})();

export type ZmDriverEnv = IdAllocator.IdAllocatorV2 | ProviderHost.ProviderHost;

export const ZmDriver: ProviderDriver<ZmSettings, ZmDriverEnv> = {
  driverKind: ZM_DRIVER_KIND,
  // Added per machine from Settings > Providers; no instance exists until then.
  metadata: { displayName: "zm", supportsMultipleInstances: true, hasDefaultInstance: false },
  configSchema: ZmSettings,
  defaultConfig: (): ZmSettings => decodeZmSettings({}),
  create: Effect.fn("ZmDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const processEnv = yield* mergeProviderInstanceEnvironment(environment);
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: ZM_DRIVER_KIND,
      instanceId,
    });
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: ZM_DRIVER_KIND,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    const effectiveConfig = { ...config, enabled } satisfies ZmSettings;
    const socketPath = zmSocketPath(effectiveConfig.zmHome, processEnv);
    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<ZmSettings>>({
      resolveMaintenance: () => Effect.succeed(MAINTENANCE),
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (settings) =>
        buildInitialZmProviderSnapshot(settings.provider).pipe(Effect.map(stampIdentity)),
      checkProvider: checkZmProviderStatus(effectiveConfig, socketPath).pipe(
        Effect.map(stampIdentity),
      ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: ZM_DRIVER_KIND,
            instanceId,
            detail: "Failed to build the zm provider snapshot.",
            cause,
          }),
      ),
    );
    const orchestrationAdapter = yield* makeZmAdapterV2({
      instanceId,
      settings: effectiveConfig,
      sessions: makeZmSocketSessions(socketPath),
    });
    return {
      instanceId,
      driverKind: ZM_DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      orchestrationAdapter,
      textGeneration: unsupportedTextGeneration,
    } satisfies ProviderInstance;
  }),
};
