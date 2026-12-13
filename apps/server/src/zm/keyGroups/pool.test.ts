import { describe, expect, it } from "vite-plus/test";

import {
  afterResponse,
  freshRuntime,
  isCreditExhausted,
  isKeyFault,
  parseRetryAfter,
  pickKey,
  type KeyRuntime,
} from "./pool.ts";

const keys = [
  { id: "a", enabled: true },
  { id: "b", enabled: false },
  { id: "c", enabled: true },
  { id: "d", enabled: true },
];
const states = (overrides: Record<string, Partial<KeyRuntime>>) => (id: string) => ({
  ...freshRuntime,
  ...overrides[id],
});

describe("key pool", () => {
  it("fills in order and skips disabled, cooling and failed keys", () => {
    expect(pickKey(keys, states({}), 0)).toEqual({ _tag: "Key", id: "a" });
    expect(pickKey(keys, states({ a: { coolingUntil: 5_000 } }), 0)).toEqual({
      _tag: "Key",
      id: "c",
    });
    expect(
      pickKey(keys, states({ a: { coolingUntil: 5_000 }, c: { failed: "HTTP 401" } }), 0),
    ).toEqual({ _tag: "Key", id: "d" });
    expect(pickKey(keys, states({ a: { coolingUntil: 5_000 } }), 5_000)).toEqual({
      _tag: "Key",
      id: "a",
    });
  });

  it("answers the earliest retry when every key is cooling, and 503 when all are failed", () => {
    const cooling = states({
      a: { coolingUntil: 30_000 },
      c: { coolingUntil: 10_500 },
      d: { failed: "HTTP 401" },
    });
    expect(pickKey(keys, cooling, 0)).toEqual({
      _tag: "Unavailable",
      status: 429,
      retryAfterSeconds: 11,
    });
    const failed = states({ a: { failed: "x" }, c: { failed: "x" }, d: { failed: "x" } });
    expect(pickKey(keys, failed, 0)).toMatchObject({ _tag: "Unavailable", status: 503 });
  });

  it("cools on 429 and 529 by retry-after seconds, an HTTP date or the default; fails on 401 only", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(afterResponse(freshRuntime, 429, "7", now).coolingUntil).toBe(now + 7_000);
    expect(
      afterResponse(freshRuntime, 529, "Thu, 01 Jan 2026 00:00:30 GMT", now).coolingUntil,
    ).toBe(now + 30_000);
    expect(afterResponse(freshRuntime, 429, undefined, now).coolingUntil).toBe(now + 60_000);
    expect(afterResponse(freshRuntime, 429, "0", now).coolingUntil).toBe(now + 1_000);
    expect(afterResponse(freshRuntime, 401, undefined, now)).toMatchObject({
      failed: "HTTP 401",
      requests: 1,
    });
    // A 403 is about the request, not the key.
    expect(afterResponse(freshRuntime, 403, undefined, now)).toEqual({
      ...freshRuntime,
      requests: 1,
    });
    expect(isKeyFault(403, false)).toBe(false);
    expect(afterResponse(freshRuntime, 200, undefined, now)).toMatchObject({
      coolingUntil: 0,
      failed: undefined,
      requests: 1,
    });
    expect(afterResponse(freshRuntime, 400, undefined, now, true)).toMatchObject({
      coolingUntil: now + 600_000,
      failed: undefined,
    });
    const low = "Your credit balance is too low to access the Anthropic API.";
    expect(isCreditExhausted(400, low)).toBe(true);
    expect(isCreditExhausted(400, "max_tokens is required")).toBe(false);
    expect(isCreditExhausted(429, low)).toBe(false);
    expect(parseRetryAfter("soon", now)).toBeUndefined();
  });
});
