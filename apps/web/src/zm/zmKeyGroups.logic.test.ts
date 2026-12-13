import { describe, expect, it } from "vite-plus/test";

import {
  zmImportSummary,
  zmKeyGroupBaseUrl,
  zmKeyState,
  zmMovedKeyIds,
  zmVisibleGroups,
} from "./zmKeyGroups.logic";

const NOW = Date.parse("2026-11-07T12:00:00Z");
const key = (id: string, extra: object = {}) => ({
  id,
  label: id,
  enabled: true,
  masked: "sk-ant-…aaaa",
  requests: 0,
  ...extra,
});

describe("zm key groups logic", () => {
  it("names a key's state: disabled, then failed, then cooling, else ready", () => {
    expect(zmKeyState(key("a"), NOW).kind).toBe("ready");
    expect(zmKeyState(key("a", { enabled: false, failed: "HTTP 401" }), NOW).kind).toBe("disabled");
    expect(zmKeyState(key("a", { failed: "HTTP 401" }), NOW).label).toBe("Failed: HTTP 401");
    expect(zmKeyState(key("a", { coolingUntil: NOW + 60_000 }), NOW).kind).toBe("cooling");
    expect(
      zmKeyState(key("a", { coolingUntil: NOW + 60_000, lastError: "Credit balance too low" }), NOW)
        .label,
    ).toMatch(/^Cooling until .+ · Credit balance too low$/);
    expect(zmKeyState(key("a", { coolingUntil: NOW - 1 }), NOW).kind).toBe("ready");
  });

  it("moves a key one place and stops at the ends", () => {
    const keys = [key("a"), key("b"), key("c")];
    expect(zmMovedKeyIds(keys, 1, -1)).toEqual(["b", "a", "c"]);
    expect(zmMovedKeyIds(keys, 1, 1)).toEqual(["a", "c", "b"]);
    expect(zmMovedKeyIds(keys, 0, -1)).toBeNull();
    expect(zmMovedKeyIds(keys, 2, 1)).toBeNull();
  });

  it("lists the default group when the server has none, and builds the base URL", () => {
    expect(zmVisibleGroups({ port: 3783, groups: [] })).toEqual([
      { group: "anthropic", keys: [], oneShot: false },
    ]);
    expect(zmKeyGroupBaseUrl(3783, "anthropic")).toBe(
      "http://127.0.0.1:3783/api/zm/key-groups/anthropic",
    );
  });

  it("summarizes an import with counts and masked tails only", () => {
    expect(
      zmImportSummary({
        addedCount: 1,
        skippedCount: 1,
        invalidCount: 1,
        added: ["sk-ant-…bbbb"],
        skipped: ["sk-ant-…aaaa"],
      }),
    ).toBe("Added 1 key (sk-ant-…bbbb) · 1 already in the group (sk-ant-…aaaa) · 1 not usable");
  });
});
