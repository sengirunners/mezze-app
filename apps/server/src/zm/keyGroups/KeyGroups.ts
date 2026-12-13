/**
 * Key groups (docs/zm/key-groups.md): several Anthropic keys served as one pool by Z3's proxy.
 * Usage policy: cswap and Max subscriptions stay the default for every agent session; the pool is
 * only for code that calls the API directly and cannot use a subscription. Never route interactive
 * Claude sessions through it.
 */
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import { parseEnvKeys } from "./envFile.ts";
import {
  afterResponse,
  freshRuntime,
  isCreditExhausted,
  pickKey,
  type KeyRuntime,
  type Pick,
} from "./pool.ts";

const SLUG = /^[a-z0-9][a-z0-9-]{0,31}$/;

export const isGroupName = (value: string) => SLUG.test(value);

const isKeyValue = (value: string) =>
  value.startsWith("sk-ant-") && value.length >= 40 && value.length <= 512 && !/\s/.test(value);

export class KeyGroupInputError extends Schema.TaggedError<KeyGroupInputError>()(
  "KeyGroupInputError",
  { field: Schema.String },
) {
  override get message(): string {
    return this.field === "key"
      ? "Invalid key: Anthropic keys start with sk-ant- and are 40 to 512 characters."
      : `Invalid ${this.field}.`;
  }
}

export class KeyGroupDuplicateError extends Schema.TaggedError<KeyGroupDuplicateError>()(
  "KeyGroupDuplicateError",
  { group: Schema.String },
) {
  override get message(): string {
    return "That key is already in the pool.";
  }
}

export class KeyGroupNotFoundError extends Schema.TaggedError<KeyGroupNotFoundError>()(
  "KeyGroupNotFoundError",
  { group: Schema.String, keyId: Schema.optional(Schema.String) },
) {
  override get message(): string {
    return this.keyId === undefined
      ? `Key group ${this.group} not found.`
      : `Key ${this.keyId} not found in key group ${this.group}.`;
  }
}

export class KeyGroupStoreError extends Schema.TaggedError<KeyGroupStoreError>()(
  "KeyGroupStoreError",
  { operation: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Key group store failed: ${this.operation}.`;
  }
}

export type KeyGroupsError =
  | KeyGroupInputError
  | KeyGroupDuplicateError
  | KeyGroupNotFoundError
  | KeyGroupStoreError;

const KeyEntry = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  enabled: Schema.Boolean,
});
const GroupsFile = Schema.Struct({
  groups: Schema.Record(Schema.String, Schema.Array(KeyEntry)),
  /** The one group Z3's one-shot calls (live lanes, question reviewers) use; absent means none. */
  oneShotGroup: Schema.optionalKey(Schema.String),
});
type GroupsFile = typeof GroupsFile.Type;
const decodeGroups = Schema.decodeUnknownEffect(fromJsonStringPretty(GroupsFile));
const encodeGroups = Schema.encodeUnknownEffect(fromJsonStringPretty(GroupsFile));

export interface KeyView {
  readonly id: string;
  readonly label: string;
  readonly enabled: boolean;
  /** `sk-ant-…a1b2`: never the raw value. */
  readonly masked: string;
  /** Epoch ms the key is cooling until, when it is. */
  readonly coolingUntil: number | undefined;
  readonly failed: string | undefined;
  readonly lastError: string | undefined;
  readonly requests: number;
}

export interface KeyGroupView {
  readonly group: string;
  readonly keys: ReadonlyArray<KeyView>;
  /** Whether Z3's one-shot calls run through this group. */
  readonly oneShot: boolean;
}

/** What a one-shot call needs to run `claude -p` through the pool. */
export interface OneShotRoute {
  readonly group: string;
  readonly clientKey: string;
  readonly port: number;
}

export interface EnvImportResult {
  readonly addedCount: number;
  readonly skippedCount: number;
  /** Values in the file that are not usable keys (no `sk-ant-` prefix, or not 40 to 512 characters). */
  readonly invalidCount: number;
  /** Masked tails of the keys added and of those skipped as already in the group. */
  readonly added: ReadonlyArray<string>;
  readonly skipped: ReadonlyArray<string>;
}

export type Acquired =
  | { readonly _tag: "Key"; readonly keyId: string; readonly value: Redacted.Redacted<string> }
  | Extract<Pick, { readonly _tag: "Unavailable" }>;

const maskKey = (value: string) =>
  value.length < 24 ? "…" : `${value.slice(0, 7)}…${value.slice(-4)}`;

const secretName = (group: string, keyId: string) => `zm-keygroup.${group}.${keyId}`;
const clientSecretName = (group: string) => `zm-keygroup.${group}.client`;
const runtimeKey = (group: string, keyId: string) => `${group}/${keyId}`;

export class KeyGroups extends Context.Service<
  KeyGroups,
  {
    readonly list: Effect.Effect<ReadonlyArray<KeyGroupView>, KeyGroupsError>;
    readonly addKey: (input: {
      readonly group: string;
      readonly label: string;
      readonly value: string;
    }) => Effect.Effect<KeyView, KeyGroupsError>;
    readonly removeKey: (input: {
      readonly group: string;
      readonly keyId: string;
    }) => Effect.Effect<void, KeyGroupsError>;
    /** Enabling a key also clears its cool-down and failure. */
    readonly setEnabled: (input: {
      readonly group: string;
      readonly keyId: string;
      readonly enabled: boolean;
    }) => Effect.Effect<void, KeyGroupsError>;
    /** `keyIds` is the new fill order; it must list the group's keys exactly once each. */
    readonly reorder: (input: {
      readonly group: string;
      readonly keyIds: ReadonlyArray<string>;
    }) => Effect.Effect<void, KeyGroupsError>;
    readonly clientKey: (group: string) => Effect.Effect<string, KeyGroupsError>;
    /** Turns on (or off) running Z3's one-shot calls through `group`; at most one group is on. */
    readonly setOneShot: (input: {
      readonly group: string;
      readonly enabled: boolean;
    }) => Effect.Effect<void, KeyGroupsError>;
    /** The route a one-shot call takes now: the chosen group, only while it has a usable key. */
    readonly oneShotRoute: Effect.Effect<Option.Option<OneShotRoute>, KeyGroupsError>;
    /** Adds the keys of a dotenv file on this machine that the group lacks; the file is left alone. */
    readonly importEnvFile: (input: {
      readonly group: string;
      readonly path: string;
    }) => Effect.Effect<EnvImportResult, KeyGroupsError>;
    /** The next usable key for the proxy. */
    readonly acquire: (group: string) => Effect.Effect<Acquired, KeyGroupsError>;
    /** Records the provider's answer for a key; a 400 body is only read for "credit balance too low". */
    readonly report: (input: {
      readonly group: string;
      readonly keyId: string;
      readonly status: number;
      readonly retryAfter: string | undefined;
      readonly errorBody: string | undefined;
    }) => Effect.Effect<void>;
  }
>()("t3/zm/keyGroups/KeyGroups") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const file = path.join(config.stateDir, "zm-key-groups.json");
  const lock = yield* Semaphore.make(1);
  const cache = yield* Ref.make<Option.Option<GroupsFile>>(Option.none());
  const runtime = yield* Ref.make<ReadonlyMap<string, KeyRuntime>>(new Map());

  const storeError = (operation: string) => (cause: unknown) =>
    new KeyGroupStoreError({ operation, cause });

  const load = Effect.fn("KeyGroups.load")(function* () {
    const cached = yield* Ref.get(cache);
    if (Option.isSome(cached)) return cached.value;
    const text = yield* fileSystem.readFileString(file).pipe(
      Effect.asSome,
      Effect.catch((cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.succeedNone
          : Effect.fail(storeError("read")(cause)),
      ),
    );
    const groups: GroupsFile = Option.isNone(text)
      ? { groups: {} }
      : yield* decodeGroups(text.value).pipe(Effect.mapError(storeError("decode")));
    yield* Ref.set(cache, Option.some(groups));
    return groups;
  });

  const save = Effect.fn("KeyGroups.save")(function* (next: GroupsFile) {
    const text = yield* encodeGroups(next).pipe(Effect.mapError(storeError("encode")));
    yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true }).pipe(
      // Temp file in the same directory, then rename, so a crash never leaves half a file.
      // The lock serializes writers, so one fixed temp name is safe.
      Effect.andThen(fileSystem.writeFileString(`${file}.tmp`, text)),
      Effect.andThen(fileSystem.rename(`${file}.tmp`, file)),
      Effect.mapError(storeError("write")),
    );
    yield* Ref.set(cache, Option.some(next));
  });

  const mutate = <A>(
    run: (current: GroupsFile) => Effect.Effect<readonly [GroupsFile, A], KeyGroupsError>,
  ) =>
    lock.withPermits(1)(
      load().pipe(
        Effect.flatMap(run),
        Effect.flatMap(([next, result]) => save(next).pipe(Effect.as(result))),
      ),
    );

  // Own keys only: a group named `__proto__` or `constructor` must not reach Object.prototype.
  const groupKeys = (current: GroupsFile, group: string) =>
    isGroupName(group) && Object.hasOwn(current.groups, group) ? current.groups[group] : undefined;

  const keysOf = (current: GroupsFile, group: string) => {
    const keys = groupKeys(current, group);
    return keys === undefined
      ? Effect.fail(new KeyGroupNotFoundError({ group }))
      : Effect.succeed(keys);
  };

  const readSecret = (group: string, keyId: string) =>
    secrets
      .get(secretName(group, keyId))
      .pipe(
        Effect.map(Option.map((bytes) => new TextDecoder().decode(bytes))),
        Effect.mapError(storeError("secret")),
      );

  const runtimeOf = (group: string, keyId: string) =>
    Ref.get(runtime).pipe(Effect.map((all) => all.get(runtimeKey(group, keyId)) ?? freshRuntime));

  const setRuntime = (group: string, keyId: string, state: KeyRuntime | undefined) =>
    Ref.update(runtime, (all) => {
      const next = new Map(all);
      if (state === undefined) next.delete(runtimeKey(group, keyId));
      else next.set(runtimeKey(group, keyId), state);
      return next;
    });

  const viewKey = Effect.fn("KeyGroups.viewKey")(function* (
    group: string,
    entry: (typeof KeyEntry)["Type"],
    now: number,
  ) {
    const secret = yield* readSecret(group, entry.id);
    const state = yield* runtimeOf(group, entry.id);
    return {
      id: entry.id,
      label: entry.label,
      enabled: entry.enabled,
      masked: Option.isSome(secret) ? maskKey(secret.value) : "…",
      coolingUntil: state.coolingUntil > now ? state.coolingUntil : undefined,
      failed: state.failed,
      lastError: state.lastError,
      requests: state.requests,
    } satisfies KeyView;
  });

  const checkSlug = (field: string, value: string) =>
    SLUG.test(value) ? Effect.void : Effect.fail(new KeyGroupInputError({ field }));

  const addToGroup = Effect.fn("KeyGroups.addToGroup")(function* (
    current: GroupsFile,
    input: { readonly group: string; readonly label: string; readonly value: string },
  ) {
    const existing = groupKeys(current, input.group) ?? [];
    const nextNumber =
      existing.reduce((max, key) => Math.max(max, Number(key.id.slice(1)) || 0), 0) + 1;
    const entry = { id: `k${nextNumber}`, label: input.label, enabled: true };
    yield* secrets
      .set(secretName(input.group, entry.id), new TextEncoder().encode(input.value))
      .pipe(Effect.mapError(storeError("secret")));
    yield* setRuntime(input.group, entry.id, undefined);
    return [
      { ...current, groups: { ...current.groups, [input.group]: [...existing, entry] } },
      entry,
    ] as const;
  });

  const knownValues = Effect.fn("KeyGroups.knownValues")(function* (
    current: GroupsFile,
    group: string,
  ) {
    const known = new Set<string>();
    for (const entry of groupKeys(current, group) ?? []) {
      const secret = yield* readSecret(group, entry.id);
      if (Option.isSome(secret)) known.add(secret.value);
    }
    return known;
  });

  const validValue = (value: string) =>
    isKeyValue(value) ? Effect.void : Effect.fail(new KeyGroupInputError({ field: "key" }));

  const addKey: KeyGroups["Service"]["addKey"] = Effect.fn("KeyGroups.addKey")(function* (input) {
    const value = input.value.trim();
    const label = input.label.trim();
    yield* checkSlug("group", input.group);
    yield* validValue(value);
    if (label === "" || label.length > 64) return yield* new KeyGroupInputError({ field: "label" });
    const entry = yield* mutate((current) =>
      Effect.gen(function* () {
        if ((yield* knownValues(current, input.group)).has(value)) {
          return yield* new KeyGroupDuplicateError({ group: input.group });
        }
        return yield* addToGroup(current, { group: input.group, label, value });
      }),
    );
    return yield* viewKey(input.group, entry, yield* Clock.currentTimeMillis);
  });

  const importEnvFile: KeyGroups["Service"]["importEnvFile"] = Effect.fn("KeyGroups.importEnvFile")(
    function* (input) {
      yield* checkSlug("group", input.group);
      const text = yield* fileSystem
        .readFileString(input.path)
        .pipe(Effect.mapError(storeError("importEnvFile")));
      const found = parseEnvKeys(text);
      return yield* mutate((initial) =>
        Effect.gen(function* () {
          const known = yield* knownValues(initial, input.group);
          let current = initial;
          const added: Array<string> = [];
          const skipped: Array<string> = [];
          let invalidCount = 0;
          for (const value of found) {
            if (!isKeyValue(value)) {
              invalidCount += 1;
              continue;
            }
            if (known.has(value)) {
              skipped.push(maskKey(value));
              continue;
            }
            const label = `env ${(groupKeys(current, input.group)?.length ?? 0) + 1}`;
            [current] = yield* addToGroup(current, { group: input.group, label, value });
            known.add(value);
            added.push(maskKey(value));
          }
          return [
            current,
            {
              addedCount: added.length,
              skippedCount: skipped.length,
              invalidCount,
              added,
              skipped,
            },
          ] as const;
        }),
      );
    },
  );

  const removeKey: KeyGroups["Service"]["removeKey"] = Effect.fn("KeyGroups.removeKey")(
    function* (input) {
      yield* mutate((current) =>
        Effect.gen(function* () {
          const keys = yield* keysOf(current, input.group);
          if (!keys.some((key) => key.id === input.keyId)) {
            return yield* new KeyGroupNotFoundError({ group: input.group, keyId: input.keyId });
          }
          yield* secrets
            .remove(secretName(input.group, input.keyId))
            .pipe(Effect.mapError(storeError("secret")));
          yield* setRuntime(input.group, input.keyId, undefined);
          return [
            {
              ...current,
              groups: {
                ...current.groups,
                [input.group]: keys.filter((key) => key.id !== input.keyId),
              },
            },
            undefined,
          ] as const;
        }),
      );
    },
  );

  const setEnabled: KeyGroups["Service"]["setEnabled"] = Effect.fn("KeyGroups.setEnabled")(
    function* (input) {
      yield* mutate((current) =>
        Effect.gen(function* () {
          const keys = yield* keysOf(current, input.group);
          if (!keys.some((key) => key.id === input.keyId)) {
            return yield* new KeyGroupNotFoundError({ group: input.group, keyId: input.keyId });
          }
          if (input.enabled) {
            const state = yield* runtimeOf(input.group, input.keyId);
            yield* setRuntime(input.group, input.keyId, {
              ...freshRuntime,
              requests: state.requests,
            });
          }
          return [
            {
              ...current,
              groups: {
                ...current.groups,
                [input.group]: keys.map((key) =>
                  key.id === input.keyId ? { ...key, enabled: input.enabled } : key,
                ),
              },
            },
            undefined,
          ] as const;
        }),
      );
    },
  );

  const reorder: KeyGroups["Service"]["reorder"] = Effect.fn("KeyGroups.reorder")(
    function* (input) {
      yield* mutate((current) =>
        Effect.gen(function* () {
          const keys = yield* keysOf(current, input.group);
          const sameKeys =
            input.keyIds.length === keys.length &&
            new Set(input.keyIds).size === keys.length &&
            keys.every((key) => input.keyIds.includes(key.id));
          if (!sameKeys) return yield* new KeyGroupInputError({ field: "order" });
          const byId = new Map(keys.map((key) => [key.id, key]));
          return [
            {
              ...current,
              groups: {
                ...current.groups,
                [input.group]: input.keyIds.flatMap((id) => byId.get(id) ?? []),
              },
            },
            undefined,
          ] as const;
        }),
      );
    },
  );

  const list: KeyGroups["Service"]["list"] = Effect.gen(function* () {
    const current = yield* load();
    const now = yield* Clock.currentTimeMillis;
    return yield* Effect.forEach(Object.entries(current.groups), ([group, keys]) =>
      Effect.forEach(keys, (entry) => viewKey(group, entry, now)).pipe(
        Effect.map((views) => ({ group, keys: views, oneShot: current.oneShotGroup === group })),
      ),
    );
  }).pipe(Effect.withSpan("KeyGroups.list"));

  const setOneShot: KeyGroups["Service"]["setOneShot"] = Effect.fn("KeyGroups.setOneShot")(
    function* (input) {
      yield* mutate((current) =>
        Effect.gen(function* () {
          yield* keysOf(current, input.group);
          const { oneShotGroup: previous, ...rest } = current;
          const next: GroupsFile = input.enabled
            ? { ...rest, oneShotGroup: input.group }
            : previous === input.group
              ? rest
              : current;
          return [next, undefined] as const;
        }),
      );
    },
  );

  const oneShotRoute: KeyGroups["Service"]["oneShotRoute"] = Effect.gen(function* () {
    const current = yield* load();
    const group = current.oneShotGroup;
    if (group === undefined) return Option.none();
    const keys = groupKeys(current, group);
    const now = yield* Clock.currentTimeMillis;
    const states = yield* Ref.get(runtime);
    const picked = pickKey(
      keys ?? [],
      (id) => states.get(runtimeKey(group, id)) ?? freshRuntime,
      now,
    );
    if (picked._tag === "Unavailable") return Option.none();
    return Option.some({ group, clientKey: yield* clientKey(group), port: config.port });
  }).pipe(Effect.withSpan("KeyGroups.oneShotRoute"));

  const clientKey: KeyGroups["Service"]["clientKey"] = Effect.fn("KeyGroups.clientKey")(
    function* (group) {
      // Only known groups get a client key, so a stranger's request cannot create secrets.
      yield* keysOf(yield* load(), group);
      const bytes = yield* secrets
        .getOrCreateRandom(clientSecretName(group), 32)
        .pipe(Effect.mapError(storeError("secret")));
      return `z3k-${Buffer.from(bytes).toString("base64url")}`;
    },
  );

  const acquire: KeyGroups["Service"]["acquire"] = Effect.fn("KeyGroups.acquire")(
    function* (group) {
      while (true) {
        const keys = yield* keysOf(yield* load(), group);
        const now = yield* Clock.currentTimeMillis;
        const states = yield* Ref.get(runtime);
        const picked = pickKey(
          keys,
          (id) => states.get(runtimeKey(group, id)) ?? freshRuntime,
          now,
        );
        if (picked._tag === "Unavailable") return picked;
        const secret = yield* readSecret(group, picked.id);
        if (Option.isSome(secret)) {
          return { _tag: "Key", keyId: picked.id, value: Redacted.make(secret.value) } as const;
        }
        const state = yield* runtimeOf(group, picked.id);
        yield* setRuntime(group, picked.id, { ...state, failed: "Key value missing" });
      }
    },
  );

  const report: KeyGroups["Service"]["report"] = Effect.fn("KeyGroups.report")(function* (input) {
    const now = yield* Clock.currentTimeMillis;
    const state = yield* runtimeOf(input.group, input.keyId);
    yield* setRuntime(
      input.group,
      input.keyId,
      afterResponse(
        state,
        input.status,
        input.retryAfter,
        now,
        isCreditExhausted(input.status, input.errorBody ?? ""),
      ),
    );
  });

  return KeyGroups.of({
    list,
    addKey,
    removeKey,
    setEnabled,
    reorder,
    clientKey,
    setOneShot,
    oneShotRoute,
    importEnvFile,
    acquire,
    report,
  });
});

export const layer = Layer.effect(KeyGroups, make);

/** The service on the server's own secret store: the one layer the route and later RPCs share. */
export const layerLive = layer.pipe(Layer.provide(ServerSecretStore.layer));
