/**
 * The Codex logins a Codex cloud run can start with: a Codex provider instance (its own Codex home,
 * as a new session of that instance gets it), or the server's own `codex` login. Codex cloud needs
 * a ChatGPT sign-in, and its environments belong to that ChatGPT account, so each records its login.
 */
import { CodexSettings } from "@t3tools/contracts";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  materializeCodexShadowHome,
  resolveCodexHomeLayout,
} from "../../provider/Drivers/CodexHomeLayout.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { activeCodexAccountEnvironment } from "../codexAccounts/CodexAccounts.ts";
import { CloudRunError } from "./contract.ts";

const CODEX_DRIVER = "codex";

const decodeCodexSettings = Schema.decodeUnknownEffect(CodexSettings);
const isManaged = Schema.is(Schema.Struct({ setupMode: Schema.Literal("managed") }));

const refuse = (message: string) => new CloudRunError({ message });

export interface CodexLogin {
  readonly binary: string;
  readonly env: Readonly<Record<string, string>>;
}

/** Defined values only; `codex` reads colour from the environment, and its output is parsed here. */
const childEnvironment = (env: NodeJS.ProcessEnv): Record<string, string> => ({
  ...Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  ),
  NO_COLOR: "1",
});

export const make = Effect.fn("zm.cloudRuns.codexLogins.make")(function* () {
  const settings = yield* ServerSettingsService;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;

  // A managed instance signs in per session through the server's token broker, so no Codex home
  // holds a sign-in a plain `codex cloud` call could use.
  const instances = settings.getSettings.pipe(
    Effect.map((current) =>
      Object.entries(current.providerInstances).filter(
        ([, instance]) => instance.driver === CODEX_DRIVER && !isManaged(instance.config),
      ),
    ),
    Effect.mapError((error) => refuse(`Cannot read the server's providers: ${error.message}`)),
  );

  /** How to run `codex` as `login`: its binary and environment (CODEX_HOME). */
  const resolve = Effect.fn("zm.cloudRuns.codexLogins.resolve")(
    function* (login: string | null) {
      if (login === null) return { binary: "codex", env: childEnvironment(process.env) };
      const instance = (yield* instances).find(([id]) => id === login)?.[1];
      if (instance === undefined) {
        return yield* refuse(
          `No Codex provider ${login} on this server to start the run as; add it back under Settings > Providers, or pick another account for the environment.`,
        );
      }
      const config = yield* decodeCodexSettings(instance.config ?? {}).pipe(
        Effect.mapError((error) => refuse(`Codex provider ${login}: ${error.message}`)),
      );
      const env = yield* mergeProviderInstanceEnvironment(instance.environment, process.env);
      // As the provider does: its home setting, else a CODEX_HOME in its environment; a shadow
      // home (one account's auth.json over a shared home) wins over both.
      const homeConfig =
        !config.homePath.trim() && env.CODEX_HOME?.trim()
          ? { ...config, homePath: env.CODEX_HOME }
          : config;
      const layout = yield* resolveCodexHomeLayout(homeConfig);
      // As the provider does before it starts codex: a shadow home links the shared one's state.
      yield* materializeCodexShadowHome(layout).pipe(
        Effect.mapError((error) => refuse(`Codex provider ${login}: ${error.message}`)),
      );
      return {
        binary: expandHomePath(config.binaryPath, yield* HostProcess.HomeDirectory),
        env: childEnvironment({
          ...env,
          ...(layout.effectiveHomePath === undefined
            ? {}
            : { CODEX_HOME: layout.effectiveHomePath }),
          // The ChatGPT account picked for the default instance under Codex accounts.
          ...(yield* activeCodexAccountEnvironment(login, layout.effectiveHomePath ?? "")),
        }),
      } satisfies CodexLogin;
    },
    Effect.provideService(Path.Path, path),
    Effect.provideService(FileSystem.FileSystem, fs),
  );

  return {
    resolve,

    /** Every Codex provider instance a plain `codex` call can sign in as. */
    list: instances.pipe(
      Effect.map((entries) =>
        entries.map(([id, instance]) => ({ id, label: instance.displayName ?? id })),
      ),
    ),
  };
});
