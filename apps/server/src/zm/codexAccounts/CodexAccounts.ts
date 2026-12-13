import * as NodeServices from "@effect/platform-node/NodeServices";
import type {
  CodexAccount,
  CodexAccountList,
  CodexAccountLogin,
} from "@t3tools/zm-client/codexAccounts";
import { ZmError } from "@t3tools/zm-client/schema";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { materializeCodexShadowHome } from "../../provider/Drivers/CodexHomeLayout.ts";
import { withCodexAppServerClient } from "../../provider/CodexProvider.ts";

/**
 * ChatGPT logins for Codex (zm-wzkm): each extra login is a Codex shadow home under
 * `~/.codex-accounts/<id>/` (own auth.json, the rest linked to `~/.codex`). `<root>/active` picks
 * the login new sessions use. Tokens are never read, only whether auth.json exists.
 */

const DEFAULT_ID = "default";
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const USAGE_TTL = Duration.minutes(5);
const FAILED_USAGE_TTL = Duration.seconds(30);
const PROBE_TIMEOUT = Duration.seconds(15);
// Codex's device code expires after 15 minutes.
const LOGIN_TIMEOUT = Duration.minutes(16);
const LOGIN_PROMPT_TIMEOUT = Duration.seconds(30);

export interface CodexAccountPaths {
  /** `~/.codex`, Codex's own login and the home every account shares. */
  readonly sharedHome: string;
  /** `~/.codex-accounts`. */
  readonly root: string;
}

const codexAccountPaths = (home: string): CodexAccountPaths => ({
  sharedHome: `${home}/.codex`,
  root: process.env.Z3_CODEX_ACCOUNTS_DIR?.trim() || `${home}/.codex-accounts`,
});

export interface CodexUsageProbe {
  readonly email?: string;
  readonly plan?: string;
  readonly fiveHour?: { readonly pct: number; readonly resetsAt?: string };
  readonly weekly?: { readonly pct: number; readonly resetsAt?: string };
  readonly error?: string;
}

export interface CodexLoginProcess {
  readonly url: string;
  readonly code: string;
  /** Resolves when `codex login` exits; true when it signed in. */
  readonly done: Effect.Effect<boolean>;
}

export interface CodexAccountsDeps {
  readonly paths: CodexAccountPaths;
  /** One `account/read` + `account/rateLimits/read` against a CODEX_HOME. */
  readonly probe: (codexHome: string) => Effect.Effect<CodexUsageProbe>;
  /** Starts `codex login --device-auth` for a CODEX_HOME; it lives until `scope` closes. */
  readonly startLogin: (
    codexHome: string,
    scope: Scope.Scope,
  ) => Effect.Effect<CodexLoginProcess, ZmError>;
  /** Runs once a sign-in has finished and been cleaned up (tests await it). */
  readonly onLoginSettled?: (id: string) => Effect.Effect<void>;
}

/** Codex prints the device URL and code with ANSI colors; returns them once both appeared. */
export function parseDeviceLogin(output: string): { url: string; code: string } | undefined {
  const plain = output.replace(/\u001b\[[0-9;]*m/g, "");
  const url = plain.match(/https:\/\/\S+/)?.[0];
  // Only finished lines: a chunk boundary could otherwise cut the code short.
  const code = plain
    .split("\n")
    .slice(0, -1)
    .map((line) => line.trim())
    .find((line) => /^[A-Z0-9]{4,}-[A-Z0-9]{4,}$/.test(line));
  return url && code ? { url, code } : undefined;
}

const fail = (reason: ZmError["reason"], message: string) => new ZmError({ reason, message });

export class CodexAccounts extends Context.Service<
  CodexAccounts,
  {
    readonly list: Effect.Effect<CodexAccountList, ZmError>;
    readonly switchTo: (id: string) => Effect.Effect<{}, ZmError>;
    readonly add: Effect.Effect<CodexAccountLogin, ZmError>;
    readonly remove: (id: string) => Effect.Effect<{}, ZmError>;
  }
>()("t3/zm/codexAccounts/CodexAccounts") {}

interface PendingLogin {
  readonly url: string;
  readonly code: string;
  readonly scope: Scope.Closeable;
}

export const make = Effect.fn("zm.codexAccounts.make")(function* (deps: CodexAccountsDeps) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { root, sharedHome } = deps.paths;
  const serviceScope = yield* Scope.Scope;
  const pending = yield* Ref.make(new Map<string, PendingLogin>());
  const usage = new Map<string, Effect.Effect<CodexUsageProbe>>();
  const lock = yield* Semaphore.make(1);
  const usageLock = yield* Semaphore.make(1);
  // Shutdown stops pending sign-ins (closing their scopes kills `codex login`) and drops their folders.
  yield* Effect.addFinalizer(() =>
    Ref.get(pending).pipe(
      Effect.flatMap((logins) =>
        Effect.forEach(logins.keys(), (id) => dropUnfinished(id), { discard: true }),
      ),
    ),
  );

  const homeOf = (id: string) => (id === DEFAULT_ID ? sharedHome : path.join(root, id));
  const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false));
  const signedIn = (id: string) => exists(path.join(homeOf(id), "auth.json"));
  const ioError = (what: string) => (cause: unknown) =>
    fail("command_failed", `Could not ${what}: ${String(cause)}`);

  const folderIds = fs.readDirectory(root).pipe(
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
    Effect.flatMap((names) =>
      Effect.filter(
        names.filter((name) => ID_PATTERN.test(name) && name !== DEFAULT_ID),
        (name) =>
          fs.stat(path.join(root, name)).pipe(
            Effect.map((info) => info.type === "Directory"),
            Effect.orElseSucceed(() => false),
          ),
      ),
    ),
    Effect.map((ids) => ids.toSorted((a, b) => a.localeCompare(b, undefined, { numeric: true }))),
  );

  const activeId = Effect.gen(function* () {
    const named = yield* readActivePointer(fs, path, root);
    if (named === undefined || named === DEFAULT_ID) return DEFAULT_ID;
    return (yield* signedIn(named)) ? named : DEFAULT_ID;
  });

  // A failed read is retried soon after, not held for the full TTL.
  const usageTtl = (exit: Exit.Exit<CodexUsageProbe>) =>
    Exit.isSuccess(exit) && exit.value.error === undefined ? USAGE_TTL : FAILED_USAGE_TTL;
  const usageOf = Effect.fnUntraced(function* (id: string) {
    const cached = yield* usageLock.withPermits(1)(
      Effect.gen(function* () {
        const existing = usage.get(id);
        if (existing) return existing;
        const created = yield* Effect.cachedWithTTL(deps.probe(homeOf(id)), usageTtl);
        usage.set(id, created);
        return created;
      }),
    );
    return yield* cached;
  });

  const dropUnfinished = Effect.fn("zm.codexAccounts.dropUnfinished")(function* (id: string) {
    const login = (yield* Ref.get(pending)).get(id);
    if (login) yield* Scope.close(login.scope, Exit.void);
    if (!(yield* signedIn(id))) {
      yield* fs.remove(homeOf(id), { recursive: true, force: true }).pipe(Effect.ignore);
    }
  });

  const requireFolder = Effect.fnUntraced(function* (id: string) {
    if (!(yield* folderIds).includes(id)) {
      return yield* fail("command_failed", `No ChatGPT account ${id}.`);
    }
  });

  const linkShared = (id: string) =>
    materializeCodexShadowHome({
      mode: "authOverlay",
      sharedHomePath: sharedHome,
      effectiveHomePath: homeOf(id),
      continuationKey: `codex:home:${sharedHome}`,
    }).pipe(
      Effect.mapError(ioError("set up the account folder")),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );

  const list = Effect.gen(function* () {
    const [ids, active, logins] = yield* Effect.all([folderIds, activeId, Ref.get(pending)]);
    const accounts = yield* Effect.forEach(
      [DEFAULT_ID, ...ids],
      (id) =>
        Effect.gen(function* () {
          const hasAuth = yield* signedIn(id);
          const login = logins.get(id);
          const probe = hasAuth ? yield* usageOf(id) : undefined;
          const account: CodexAccount = {
            id,
            active: id === active,
            signedIn: hasAuth,
            ...(probe?.email ? { email: probe.email } : {}),
            ...(probe?.plan ? { plan: probe.plan } : {}),
            ...(probe?.fiveHour ? { fiveHour: probe.fiveHour } : {}),
            ...(probe?.weekly ? { weekly: probe.weekly } : {}),
            ...(probe?.error ? { usageError: probe.error } : {}),
            ...(login ? { login: { url: login.url, code: login.code } } : {}),
          };
          return account;
        }),
      { concurrency: 4 },
    );
    // Codex's own login only shows when it is signed in, in use, or the only one left.
    return {
      accounts: accounts.filter(
        (account) =>
          account.id !== DEFAULT_ID || account.signedIn || account.active || accounts.length === 1,
      ),
    };
  });

  const switchTo = Effect.fn("zm.codexAccounts.switchTo")(function* (id: string) {
    if (id !== DEFAULT_ID) {
      yield* requireFolder(id);
      if (!(yield* signedIn(id))) {
        return yield* fail("command_failed", `ChatGPT account ${id} is not signed in.`);
      }
      yield* linkShared(id);
    }
    yield* fs.makeDirectory(root, { recursive: true }).pipe(Effect.mapError(ioError("save")));
    const pointer = path.join(root, "active");
    const temp = `${pointer}.${process.pid}.tmp`;
    yield* fs.writeFileString(temp, `${id}\n`).pipe(Effect.mapError(ioError("save")));
    yield* fs.rename(temp, pointer).pipe(Effect.mapError(ioError("save")));
    return {};
  }, lock.withPermits(1));

  const finishLogin = Effect.fn("zm.codexAccounts.finishLogin")(function* (
    id: string,
    login: CodexLoginProcess,
    scope: Scope.Closeable,
  ) {
    const ok = yield* login.done.pipe(
      Effect.timeoutOption(LOGIN_TIMEOUT),
      Effect.map(Option.getOrElse(() => false)),
    );
    yield* Scope.close(scope, Exit.void);
    // A removed sign-in's id can be reused by a newer one; leave that one alone.
    const current = yield* Ref.modify(pending, (map) => {
      if (map.get(id)?.scope !== scope) return [false, map] as const;
      const next = new Map(map);
      next.delete(id);
      return [true, next] as const;
    });
    if (current) {
      usage.delete(id);
      // A sign-in that never finished leaves nothing behind.
      if (!ok && !(yield* signedIn(id))) {
        yield* fs.remove(homeOf(id), { recursive: true, force: true }).pipe(Effect.ignore);
      }
    }
    if (deps.onLoginSettled) yield* deps.onLoginSettled(id);
  });

  const add = Effect.gen(function* () {
    const ids = yield* folderIds;
    const next = ids.reduce((max, id) => Math.max(max, Number(id) || 0), 0) + 1;
    const id = String(next);
    yield* fs
      .makeDirectory(homeOf(id), { recursive: true, mode: 0o700 })
      .pipe(Effect.mapError(ioError("create the account folder")));
    const scope = yield* Scope.fork(serviceScope);
    // onError also runs when the RPC is interrupted, so a dropped request leaves no child behind.
    const login = yield* linkShared(id).pipe(
      Effect.andThen(deps.startLogin(homeOf(id), scope)),
      Effect.onError(() =>
        Scope.close(scope, Exit.void).pipe(
          Effect.andThen(fs.remove(homeOf(id), { recursive: true, force: true })),
          Effect.ignore,
        ),
      ),
    );
    yield* Ref.update(pending, (map) =>
      new Map(map).set(id, { url: login.url, code: login.code, scope }),
    );
    yield* Effect.forkIn(finishLogin(id, login, scope), serviceScope);
    return { id, url: login.url, code: login.code };
  }).pipe(lock.withPermits(1));

  const remove = Effect.fn("zm.codexAccounts.remove")(function* (id: string) {
    if (id === DEFAULT_ID) {
      return yield* fail("command_failed", "Codex's own login cannot be removed here.");
    }
    yield* requireFolder(id);
    if ((yield* activeId) === id) {
      return yield* fail("command_failed", "Switch to another account before removing this one.");
    }
    const login = yield* Ref.modify(pending, (map) => {
      const next = new Map(map);
      next.delete(id);
      return [map.get(id), next] as const;
    });
    if (login) yield* Scope.close(login.scope, Exit.void);
    yield* fs
      .remove(homeOf(id), { recursive: true, force: true })
      .pipe(Effect.mapError(ioError("remove the account folder")));
    usage.delete(id);
    return {};
  }, lock.withPermits(1));

  return CodexAccounts.of({ list, switchTo, add, remove });
});

const readActivePointer = (fs: FileSystem.FileSystem, path: Path.Path, root: string) =>
  fs.readFileString(path.join(root, "active")).pipe(
    Effect.map((text) => text.trim()),
    Effect.map((id) => (id === DEFAULT_ID || ID_PATTERN.test(id) ? id : undefined)),
    Effect.orElseSucceed(() => undefined),
  );

/**
 * The CODEX_HOME override for a new session of the default Codex instance (the adapter's seam).
 * Instances with their own home keep it. A missing or broken account falls back to `~/.codex`.
 */
export const activeCodexAccountEnvironment = (
  instanceId: string,
  homePath: string,
): Effect.Effect<Record<string, string>> =>
  instanceId !== "codex" || homePath.trim().length > 0
    ? Effect.succeed({})
    : Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, sharedHome } = codexAccountPaths(yield* HostProcess.HomeDirectory);
        const id = yield* readActivePointer(fs, path, root);
        if (id === undefined || id === DEFAULT_ID) return {};
        const home = path.join(root, id);
        if (!(yield* fs.exists(path.join(home, "auth.json")))) return {};
        yield* materializeCodexShadowHome({
          mode: "authOverlay",
          sharedHomePath: sharedHome,
          effectiveHomePath: home,
          continuationKey: `codex:home:${sharedHome}`,
        });
        return { CODEX_HOME: home };
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Using ~/.codex: the selected ChatGPT account is unavailable.", {
            cause,
          }).pipe(Effect.as({})),
        ),
        Effect.provide(NodeServices.layer),
      );

interface RateLimitWindow {
  readonly usedPercent: number;
  readonly resetsAt?: number | null;
  readonly windowDurationMins?: number | null;
}

/** Codex's primary window is not always the 5h one (a Pro plan can report only weekly); sort by length. */
export function codexUsageWindows(snapshot: {
  readonly primary?: RateLimitWindow | null;
  readonly secondary?: RateLimitWindow | null;
}): Pick<CodexUsageProbe, "fiveHour" | "weekly"> {
  const result: {
    fiveHour?: NonNullable<CodexUsageProbe["fiveHour"]>;
    weekly?: NonNullable<CodexUsageProbe["weekly"]>;
  } = {};
  for (const [window, fallback] of [
    [snapshot.primary, "fiveHour"],
    [snapshot.secondary, "weekly"],
  ] as const) {
    if (!window) continue;
    const minutes = window.windowDurationMins;
    const slot = minutes ? (minutes <= 24 * 60 ? "fiveHour" : "weekly") : fallback;
    result[slot] = {
      pct: window.usedPercent,
      // Codex sends epoch seconds.
      ...(window.resetsAt
        ? { resetsAt: DateTime.formatIso(DateTime.makeUnsafe(window.resetsAt * 1000)) }
        : {}),
    };
  }
  return result;
}

const liveProbe =
  (spawner: ChildProcessSpawner.ChildProcessSpawner["Service"], services: Layer.Layer<never>) =>
  (codexHome: string): Effect.Effect<CodexUsageProbe> =>
    Effect.gen(function* () {
      const { client } = yield* withCodexAppServerClient({
        binaryPath: "codex",
        homePath: codexHome,
        cwd: codexHome,
      });
      const { account } = yield* client.request("account/read", {});
      const limits = yield* client.request("account/rateLimits/read", null);
      const probe: CodexUsageProbe = {
        ...codexUsageWindows(limits.rateLimits),
        ...(account?.type === "chatgpt"
          ? { ...(account.email ? { email: account.email } : {}), plan: account.planType }
          : {}),
      };
      return probe;
    }).pipe(
      Effect.scoped,
      Effect.timeoutOption(PROBE_TIMEOUT),
      Effect.map(Option.getOrElse((): CodexUsageProbe => ({ error: "Codex did not answer." }))),
      Effect.orElseSucceed((): CodexUsageProbe => ({ error: "Codex could not read usage." })),
      Effect.catchDefect(() =>
        Effect.succeed<CodexUsageProbe>({ error: "Codex could not read usage." }),
      ),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provide(services),
    );

const liveStartLogin =
  (spawner: ChildProcessSpawner.ChildProcessSpawner["Service"]) =>
  (codexHome: string, scope: Scope.Scope): Effect.Effect<CodexLoginProcess, ZmError> =>
    Effect.gen(function* () {
      const child = yield* spawner
        .spawn(
          ChildProcess.make("codex", ["login", "--device-auth"], {
            env: { CODEX_HOME: codexHome, NO_COLOR: "1" },
            extendEnv: true,
          }),
        )
        .pipe(
          Effect.provideService(Scope.Scope, scope),
          Effect.mapError(() => fail("not_installed", "Could not start `codex login`.")),
        );
      // Drain all output so codex never writes to a closed pipe; only the prompt is kept.
      const prompt = yield* Deferred.make<{ url: string; code: string }>();
      let text = "";
      yield* child.all.pipe(
        Stream.decodeText(),
        Stream.runForEach((chunk) => {
          if (text.length < 16_384) text += chunk;
          const found = parseDeviceLogin(text);
          return found ? Deferred.succeed(prompt, found) : Effect.void;
        }),
        Effect.ignore,
        Effect.forkIn(scope),
      );
      const shown = yield* Deferred.await(prompt).pipe(Effect.timeoutOption(LOGIN_PROMPT_TIMEOUT));
      if (Option.isNone(shown)) {
        return yield* fail("unexpected_output", "Codex did not print a sign-in code.");
      }
      const done = child.exitCode.pipe(
        Effect.map((code) => Number(code) === 0),
        Effect.orElseSucceed(() => false),
      );
      return { ...shown.value, done };
    });

export const layer = Layer.effect(
  CodexAccounts,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const home = yield* HostProcess.HomeDirectory;
    const services = Layer.mergeAll(
      Layer.succeed(FileSystem.FileSystem, yield* FileSystem.FileSystem),
      Layer.succeed(Path.Path, yield* Path.Path),
    );
    return yield* make({
      paths: codexAccountPaths(home),
      probe: liveProbe(spawner, services),
      startLogin: liveStartLogin(spawner),
    });
  }),
);
