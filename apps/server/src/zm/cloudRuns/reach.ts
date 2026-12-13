/**
 * Which cloud environments each login can reach, one cache per server (docs/zm/cloud-runs.md).
 * A read answers from it and lists stale logins in the background: listing a Claude login is a
 * whole claude process. Per-connection handlers hand in the listers; every connection shares it.
 */
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import type { CloudRunTarget, EnvironmentLister, ListedEnvironment } from "./contract.ts";

/** A listing that worked holds this long. */
export const FRESH = Duration.minutes(30);
/** A listing that failed is tried again sooner. */
export const RETRY = Duration.minutes(5);
const LONGEST = Duration.minutes(2);

export interface LoginReach {
  readonly target: CloudRunTarget;
  /** A provider instance id; null is the server's own login. */
  readonly login: string | null;
  readonly label: string;
  /** When the last listing finished; null before the first one. */
  readonly checkedAt: number | null;
  readonly checking: boolean;
  /** Why the last listing failed; its environments are then empty, since none is known. */
  readonly error: string | null;
  readonly environments: ReadonlyArray<ListedEnvironment>;
}

interface Entry {
  checkedAt: number | null;
  checking: boolean;
  error: string | null;
  environments: ReadonlyArray<ListedEnvironment>;
}

export interface Listers {
  readonly listers: ReadonlyArray<{
    readonly target: CloudRunTarget;
    readonly lister: EnvironmentLister;
  }>;
  /** A folder the vendor's CLI trusts, for listers that start it. */
  readonly cwd: Effect.Effect<string, { readonly message: string }>;
}

const keyOf = (target: CloudRunTarget, login: string | null) => `${target}\u0000${login ?? ""}`;

export const make = Effect.fn("zm.cloudRuns.reach.make")(function* (options?: {
  /** Runs after each listing lands, for tests to await. */
  readonly onListed?: Effect.Effect<void>;
}) {
  const scope = yield* Scope.Scope;
  const entries = new Map<string, Entry>();
  // One listing at a time: a Claude listing is a whole claude process.
  const one = yield* Semaphore.make(1);

  const refresh = (
    entry: Entry,
    list: Effect.Effect<ReadonlyArray<ListedEnvironment>, { readonly message: string }>,
  ) =>
    one
      .withPermits(1)(
        list.pipe(
          // Every lister bounds its own wait; this only keeps one that does not from holding the rest.
          Effect.timeoutOrElse({
            duration: LONGEST,
            orElse: () => Effect.fail({ message: "The listing took over two minutes." }),
          }),
          Effect.map((environments) => ({ environments, error: null })),
          Effect.catch((error) => Effect.succeed({ environments: [], error: error.message })),
          Effect.catchDefect(() =>
            Effect.succeed({ environments: [], error: "The listing stopped unexpectedly." }),
          ),
          Effect.flatMap((result) =>
            Clock.currentTimeMillis.pipe(
              Effect.map((now) => {
                entry.checkedAt = now;
                entry.error = result.error;
                entry.environments = result.environments;
              }),
            ),
          ),
          Effect.ensuring(Effect.sync(() => (entry.checking = false))),
        ),
      )
      .pipe(Effect.andThen(options?.onListed ?? Effect.void));

  /** Every login's last known reach; starts a listing for each login whose last one is old. */
  const read = Effect.fn("zm.cloudRuns.reach.read")(function* (input: Listers) {
    const now = yield* Clock.currentTimeMillis;
    const rows: Array<LoginReach> = [];
    for (const { target, lister } of input.listers) {
      const logins = yield* lister.logins.pipe(Effect.orElseSucceed(() => []));
      for (const login of [{ id: null, label: lister.ownLogin }, ...logins]) {
        const key = keyOf(target, login.id);
        let entry = entries.get(key);
        if (entry === undefined) {
          entry = { checkedAt: null, checking: false, error: null, environments: [] };
          entries.set(key, entry);
        }
        const age = entry.error === null ? FRESH : RETRY;
        const due =
          entry.checkedAt === null ||
          now - entry.checkedAt >= Duration.toMillis(Duration.fromInputUnsafe(age));
        if (due && !entry.checking) {
          entry.checking = true;
          const list = input.cwd.pipe(
            Effect.mapError(() => ({ message: "Cannot tell which folder to list from." })),
            Effect.flatMap((cwd) => lister.listEnvironments({ login: login.id, cwd })),
          );
          yield* refresh(entry, list).pipe(Effect.forkIn(scope));
        }
        rows.push({ target, login: login.id, label: login.label, ...entry });
      }
    }
    return rows;
  });

  return { read };
});

export class ZmCloudReach extends Context.Service<
  ZmCloudReach,
  Effect.Success<ReturnType<typeof make>>
>()("t3/zm/cloudRuns/reach/ZmCloudReach") {}

export const layer = Layer.effect(ZmCloudReach, make());
