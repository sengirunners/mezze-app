import type { EnvironmentId } from "@t3tools/contracts";
import { useRef, useState, useSyncExternalStore } from "react";

import { hqAdapter, hqConnected } from "./hqAdapter";
import type { HqAdapter, HqStatus } from "./hqModel";

export interface HqSnapshot {
  /** The last status HQ answered; kept when a later poll fails, so `error` says it is old. */
  readonly status: HqStatus | null;
  /** Why the latest poll failed; null when it worked. */
  readonly error: string | null;
  /** When `status` was read (epoch ms), for "showing what was true at ...". */
  readonly readAt: number | null;
}

const IDLE: HqSnapshot = { status: null, error: null, readAt: null };
const SLOW_MS = 15_000;
// A move, a standby copy or a silent HQ changes by the second.
const FAST_MS = 3_000;

const busy = (status: HqStatus | null) =>
  status !== null &&
  (status.setup !== null ||
    (status.move !== null && status.move.state !== "done") ||
    status.takeover !== null);

export interface HqStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly get: () => HqSnapshot;
  readonly refresh: () => Promise<void>;
}

/** One poll loop per environment, running only while a surface reads it; its data goes with it. */
export function createHqStore(
  environmentId: EnvironmentId,
  load: () => Promise<HqAdapter> = hqAdapter,
): HqStore {
  let snapshot = IDLE;
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let sequence = 0;

  const publish = (next: HqSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };

  // The newest request wins: an older answer arriving late never overwrites a newer one.
  const refresh = async () => {
    const mineGeneration = generation;
    const mine = ++sequence;
    const current = () => mine === sequence && mineGeneration === generation;
    try {
      const status = await (await load()).status(environmentId);
      if (!current()) return;
      // Same answer as before: no new snapshot, so nothing re-renders.
      if (snapshot.error === null && JSON.stringify(snapshot.status) === JSON.stringify(status)) {
        return;
      }
      publish({ status, error: null, readAt: Date.now() });
    } catch (cause) {
      if (!current()) return;
      publish({
        ...snapshot,
        error:
          cause instanceof Error && cause.message !== "" ? cause.message : "HQ did not answer.",
      });
    }
  };

  const tick = async () => {
    const mine = generation;
    await refresh();
    if (mine !== generation || listeners.size === 0 || !hqConnected) return;
    timer = setTimeout(() => void tick(), busy(snapshot.status) ? FAST_MS : SLOW_MS);
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      if (listeners.size === 1) void tick();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        generation += 1;
        clearTimeout(timer);
        snapshot = IDLE;
      };
    },
    get: () => snapshot,
    refresh,
  };
}

const stores = new Map<EnvironmentId, HqStore>();
const storeFor = (environmentId: EnvironmentId) => {
  let store = stores.get(environmentId);
  if (store === undefined) {
    store = createHqStore(environmentId);
    stores.set(environmentId, store);
  }
  return store;
};

/** HQ's status while the caller is mounted; mount it only while the surface is visible. */
export function useHq(environmentId: EnvironmentId) {
  const store = storeFor(environmentId);
  const snapshot = useSyncExternalStore(store.subscribe, store.get);
  return { ...snapshot, refresh: store.refresh };
}

export const hqCall = async <A>(run: (adapter: HqAdapter) => Promise<A>) => run(await hqAdapter());

/** A read a button starts, such as a dialog's candidates; a newer start drops an older answer. */
export function useHqRequest<A>() {
  const [state, setState] = useState<{
    readonly data: A | null;
    readonly error: string | null;
    readonly pending: boolean;
  }>({ data: null, error: null, pending: false });
  const latest = useRef(0);
  const start = (load: () => Promise<A>) => {
    const mine = ++latest.current;
    setState({ data: null, error: null, pending: true });
    load().then(
      (data) => {
        if (mine === latest.current) setState({ data, error: null, pending: false });
      },
      (cause: unknown) => {
        if (mine === latest.current) {
          setState({
            data: null,
            error: cause instanceof Error ? cause.message : "It did not work.",
            pending: false,
          });
        }
      },
    );
  };
  const reset = () => {
    latest.current += 1;
    setState({ data: null, error: null, pending: false });
  };
  return { ...state, start, reset };
}

/** One action at a time; the screen reads HQ again whether it worked or not. */
export function useHqAction(refresh: () => Promise<void>) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (name: string, action: () => Promise<void>) => {
    setBusy(name);
    setError(null);
    const failure = await action().then(
      () => null,
      (cause: unknown) => (cause instanceof Error ? cause.message : "It did not work."),
    );
    if (failure !== null) setError(failure);
    // Held until HQ is read again, so a button never comes back before the screen is current.
    await refresh();
    setBusy(null);
  };
  return { busy, error, run };
}
