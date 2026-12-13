/** Picking and cooling for a key group's pool: pure, so the proxy and its tests share one rule. */

export interface PoolKey {
  readonly id: string;
  readonly enabled: boolean;
}

export interface KeyRuntime {
  readonly coolingUntil: number;
  readonly failed: string | undefined;
  readonly lastError: string | undefined;
  readonly requests: number;
}

export const freshRuntime: KeyRuntime = {
  coolingUntil: 0,
  failed: undefined,
  lastError: undefined,
  requests: 0,
};

export type Pick =
  | { readonly _tag: "Key"; readonly id: string }
  | {
      readonly _tag: "Unavailable";
      // 429 when a key will recover on its own; 503 when every key is disabled or failed.
      readonly status: 429 | 503;
      readonly retryAfterSeconds: number | undefined;
    };

const DEFAULT_COOLDOWN_MS = 60_000;
const MIN_COOLDOWN_MS = 1_000;
// An account out of credit stays out until someone tops it up, so probe it rarely.
const CREDIT_COOLDOWN_MS = 600_000;

/** Anthropic answers 400 when the account's credit runs out; that is the key's fault, not the request's. */
export const isCreditExhausted = (status: number, body: string) =>
  status === 400 && /credit balance is too low/i.test(body);

/** `Retry-After` is whole seconds or an HTTP date. */
export const parseRetryAfter = (header: string | undefined, now: number): number | undefined => {
  const value = header?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value) * 1_000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
};

/** First enabled key that is neither cooling nor failed. */
export const pickKey = (
  keys: ReadonlyArray<PoolKey>,
  runtime: (id: string) => KeyRuntime,
  now: number,
): Pick => {
  let earliest: number | undefined;
  for (const key of keys) {
    if (!key.enabled) continue;
    const state = runtime(key.id);
    if (state.failed !== undefined) continue;
    if (state.coolingUntil <= now) return { _tag: "Key", id: key.id };
    earliest = earliest === undefined ? state.coolingUntil : Math.min(earliest, state.coolingUntil);
  }
  return earliest === undefined
    ? { _tag: "Unavailable", status: 503, retryAfterSeconds: undefined }
    : {
        _tag: "Unavailable",
        status: 429,
        retryAfterSeconds: Math.max(1, Math.ceil((earliest - now) / 1_000)),
      };
};

/** Statuses that mean this key, not the request, is the problem: the proxy tries the next key. */
export const isKeyFault = (status: number, creditExhausted: boolean) =>
  creditExhausted || status === 429 || status === 529 || status === 401;

/** 429, 529 and an exhausted credit balance cool the key; 401 fails it until it is re-enabled. */
export const afterResponse = (
  state: KeyRuntime,
  status: number,
  retryAfter: string | undefined,
  now: number,
  creditExhausted = false,
): KeyRuntime => {
  const counted = { ...state, requests: state.requests + 1 };
  if (creditExhausted) {
    return {
      ...counted,
      coolingUntil: now + CREDIT_COOLDOWN_MS,
      lastError: "Credit balance too low",
    };
  }
  if (status === 429 || status === 529) {
    const wait = parseRetryAfter(retryAfter, now) ?? DEFAULT_COOLDOWN_MS;
    return {
      ...counted,
      coolingUntil: now + Math.max(MIN_COOLDOWN_MS, wait),
      lastError: `HTTP ${status}`,
    };
  }
  if (status === 401) {
    return { ...counted, failed: `HTTP ${status}`, lastError: `HTTP ${status}` };
  }
  return counted;
};
