const GIB = 1024 ** 3;

/** Past this working set the window is unusable on a 16 GB Mac (zm-emf3 froze at 4.8 GB). */
const LIMIT_BYTES = 2.5 * GIB;
/** A climb this steep is a runaway well before the limit (zm-emf3 gained ~1.3 GB per 30 s). */
const RISE_BYTES = 1 * GIB;
const RISE_WINDOW_MS = 2 * 60_000;
const COOLDOWN_MS = 10 * 60_000;
const MAX_RESTARTS_PER_HOUR = 3;

export interface Sample {
  readonly atMs: number;
  readonly bytes: number;
}

export interface WatchState {
  /** Samples within the rise window, oldest first. */
  readonly samples: ReadonlyArray<Sample>;
  /** When the renderer was last restarted for running away, within the last hour. */
  readonly restarts: ReadonlyArray<number>;
  /** A runaway was already logged as held, so a held stretch logs once. */
  readonly heldLogged: boolean;
}

export const initialWatchState: WatchState = { samples: [], restarts: [], heldLogged: false };

export type Verdict =
  | { readonly action: "none" }
  | { readonly action: "restart" | "held"; readonly reason: "limit" | "rise" };

/**
 * One renderer working-set sample in: restart when it passes the limit or climbs too fast,
 * unless a restart was recent or the hour's budget is spent (then hold, logging once).
 */
export function decide(state: WatchState, sample: Sample): readonly [WatchState, Verdict] {
  const samples = [
    ...state.samples.filter((earlier) => sample.atMs - earlier.atMs <= RISE_WINDOW_MS),
    sample,
  ];
  const restarts = state.restarts.filter((at) => sample.atMs - at < 60 * 60_000);
  const lowest = Math.min(...samples.map((earlier) => earlier.bytes));
  const reason =
    sample.bytes >= LIMIT_BYTES ? "limit" : sample.bytes - lowest >= RISE_BYTES ? "rise" : null;
  if (reason === null) {
    return [{ samples, restarts, heldLogged: false }, { action: "none" }];
  }
  const last = restarts.at(-1);
  const held =
    (last !== undefined && sample.atMs - last < COOLDOWN_MS) ||
    restarts.length >= MAX_RESTARTS_PER_HOUR;
  if (held) {
    return [
      { samples, restarts, heldLogged: true },
      state.heldLogged ? { action: "none" } : { action: "held", reason },
    ];
  }
  // A fresh renderer starts small; the old samples would read as a fall, not a rise.
  return [
    { samples: [], restarts: [...restarts, sample.atMs], heldLogged: false },
    { action: "restart", reason },
  ];
}
