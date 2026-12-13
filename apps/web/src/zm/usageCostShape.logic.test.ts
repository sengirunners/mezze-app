import { ProviderDriverKind } from "@t3tools/contracts";
import { deriveProviderThread } from "@t3tools/provider-core/server/IdAllocator";
import { describe, expect, it } from "vite-plus/test";

import { claudeProviderThreadId, contextShareFrom } from "./usageCostShape.logic";

describe("usage cost shape", () => {
  // A Claude session id is its thread's native id; a different formula would silently unlink every thread.
  it("derives the provider thread id the server gives a Claude session's thread", () => {
    for (const sessionId of ["19ef0773-ed50-467c-914e-007e3eaebd77", "odd id/with:chars"]) {
      expect(claudeProviderThreadId(sessionId)).toBe(
        deriveProviderThread({
          driver: ProviderDriverKind.make("claudeAgent"),
          nativeThreadId: sessionId,
        }),
      );
    }
  });

  it("shares placed context cost from a band edge, ignoring unknown cost", () => {
    const shape = {
      costUsd: 20,
      contextBands: [1, 2, 3, 4, 10],
      contextUnknown: 5,
      agent: { main: 0, subagent: 0, unknown: 0 },
      agentByModel: [],
      cacheWriteCause: { start: 0, warm: 0, idle5m: 0, idle1h: 0, unknown: 0 },
    };
    expect(contextShareFrom(shape, 300_000)).toBeCloseTo(14 / 20);
    expect(contextShareFrom(shape, 123)).toBeNull();
  });
});
