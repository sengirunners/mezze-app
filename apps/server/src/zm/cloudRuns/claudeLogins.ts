/**
 * The Claude logins a cloud run can start with: a Claude provider instance (its own Claude home),
 * or the server's own login. Cloud environments belong to one Claude account, so each records its
 * login, and the id a person picked with `/remote-env` lives in that login's user settings.
 */
import { ClaudeSettings } from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  makeClaudeEnvironment,
  mergeClaudeProcessEnvironment,
  resolveClaudeHomePath,
} from "../../provider/Drivers/ClaudeHome.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { CloudRunError, type Account } from "./contract.ts";

const CLAUDE_DRIVER = "claudeAgent";

const decodeClaudeSettings = Schema.decodeUnknownEffect(ClaudeSettings);
const decodeUserSettings = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      remote: Schema.optional(
        Schema.Struct({ defaultEnvironmentId: Schema.optional(Schema.String) }),
      ),
    }),
  ),
);

/** What `claude auth status` prints; the organization is absent for a personal account. */
const decodeAuthStatus = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      loggedIn: Schema.Boolean,
      email: Schema.optional(Schema.NullOr(Schema.String)),
      orgId: Schema.optional(Schema.NullOr(Schema.String)),
      orgName: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
);
/** The status is local and answers in well under a second; a menu waits on it, so not longer. */
const AUTH_STATUS_TIMEOUT = Duration.seconds(5);
const AUTH_STATUS_CHARS = 16_384;

const refuse = (message: string) => new CloudRunError({ message });

const bytesToHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export const make = Effect.fn("zm.cloudRuns.claudeLogins.make")(function* () {
  const settings = yield* ServerSettingsService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const digest = yield* Digest.Digest;

  /** The account `claude auth status` printed, or null when it is signed out or unreadable. */
  const accountFromAuthStatus = Effect.fn("zm.cloudRuns.claudeLogins.accountFromAuthStatus")(
    function* (output: string) {
      const status = decodeAuthStatus(output.trim());
      if (Option.isNone(status) || !status.value.loggedIn) return null;
      const email = status.value.email?.trim();
      if (!email) return null;
      const org = status.value.orgId?.trim() || null;
      const orgName = status.value.orgName?.trim() || null;
      // Compared by these, never by the label. The email is not kept in the id.
      const hashed = (text: string) =>
        digest
          .digest(Digest.sha256, new TextEncoder().encode(text))
          .pipe(Effect.map((bytes) => bytesToHex(bytes).slice(0, 24)));
      const id = yield* hashed(email.toLowerCase());
      const orgHash = org === null ? null : yield* hashed(org);
      // Two organizations of one email must read differently even when the CLI names neither.
      const orgLabel = orgName ?? (org === null ? null : `organization ${org.slice(0, 8)}`);
      return {
        id,
        ...(orgHash === null ? {} : { org: orgHash }),
        label: orgLabel === null ? email : `${email} (${orgLabel})`,
      } satisfies Account;
    },
  );
  // The merge drops a parent Claude Code session's variables, which make the CLI act as that
  // session. A provider instance also drops an inherited token: it would sign in as another account
  // than the one in its own Claude home, whose environments are not that account's.
  const serverEnv = yield* mergeClaudeProcessEnvironment(
    { homePath: "", enabled: true },
    undefined,
    process.env,
  );
  const { CLAUDE_CODE_OAUTH_TOKEN: _inheritedToken, ...instanceHostEnv } = process.env;

  const instances = settings.getSettings.pipe(
    Effect.map((current) =>
      Object.entries(current.providerInstances).filter(
        ([, instance]) => instance.driver === CLAUDE_DRIVER,
      ),
    ),
    Effect.mapError((error) => refuse(`Cannot read the server's providers: ${error.message}`)),
  );

  /** How to run `claude` as `login`: its environment, Claude home and binary. */
  const resolve = Effect.fn("zm.cloudRuns.claudeLogins.resolve")(
    function* (login: string | null) {
      if (login === null) {
        return {
          env: serverEnv,
          home: yield* resolveClaudeHomePath({ homePath: "" }, serverEnv),
          binary: "claude",
        };
      }
      const instance = (yield* instances).find(([id]) => id === login)?.[1];
      if (instance === undefined) {
        return yield* refuse(
          `No Claude provider ${login} on this server to start the run as; add it back under Settings > Providers, or pick another account for the environment.`,
        );
      }
      const config = yield* decodeClaudeSettings(instance.config ?? {}).pipe(
        Effect.mapError((error) => refuse(`Claude provider ${login}: ${error.message}`)),
      );
      const env = yield* makeClaudeEnvironment(
        config,
        yield* mergeClaudeProcessEnvironment(config, instance.environment, instanceHostEnv),
      );
      return {
        env,
        home: yield* resolveClaudeHomePath(config, env),
        binary: expandHomePath(config.binaryPath, yield* HostProcess.HomeDirectory),
      };
    },
    Effect.provideService(Path.Path, path),
    Effect.provideService(FileSystem.FileSystem, fs),
  );

  return {
    resolve,

    /** Every Claude provider instance, which an environment may name as its login. */
    list: instances.pipe(
      Effect.map((entries) =>
        entries.map(([id, instance]) => ({ id, label: instance.displayName ?? id })),
      ),
    ),

    /**
     * The account `login`'s Claude Code is signed in to, from its own `claude auth status`; null
     * when that does not answer in time or says nobody is signed in, never a guess.
     */
    account: Effect.fn("zm.cloudRuns.claudeLogins.account")(function* (login: string | null) {
      return yield* Effect.scoped(
        Effect.gen(function* () {
          const how = yield* resolve(login);
          // Not the server's folder: the status needs none, and a project's hooks are not asked for.
          const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "z3-claude-auth-" });
          const handle = yield* spawner.spawn(
            ChildProcess.make(how.binary, ["auth", "status"], {
              cwd,
              env: how.env,
              extendEnv: false,
              forceKillAfter: "1 second",
            }),
          );
          const [stdout] = yield* Effect.all(
            [
              Stream.decodeText(handle.stdout).pipe(
                Stream.runFold(
                  () => "",
                  (kept, chunk) => (kept + chunk).slice(0, AUTH_STATUS_CHARS),
                ),
              ),
              handle.exitCode,
            ],
            { concurrency: "unbounded" },
          );
          return yield* accountFromAuthStatus(stdout);
        }),
      ).pipe(
        Effect.timeoutOption(AUTH_STATUS_TIMEOUT),
        Effect.map(Option.getOrNull),
        Effect.orElseSucceed(() => null),
      );
    }),

    /** The environment `/remote-env` saved for `login`; the only documented way to learn an id. */
    picked: Effect.fn("zm.cloudRuns.claudeLogins.picked")(function* (login: string | null) {
      const file = path.join((yield* resolve(login)).home, "settings.json");
      const text = yield* fs.readFileString(file).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeed("{}"),
        ),
        Effect.mapError((error) => refuse(`Cannot read ${file}: ${error.message}`)),
      );
      // The parser's message quotes the file, whose `env` block may hold keys.
      const picked = (yield* decodeUserSettings(text).pipe(
        Effect.mapError(() => refuse(`${file} is not a settings file this can read.`)),
      )).remote?.defaultEnvironmentId?.trim();
      if (!picked) {
        return yield* refuse(
          "This account has no cloud environment picked yet. In a terminal signed in to it, run claude, type /remote-env and pick one, then capture again.",
        );
      }
      return picked;
    }),
  };
});
