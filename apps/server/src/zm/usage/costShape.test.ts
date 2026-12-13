import { describe, expect, it } from "@effect/vitest";
import type { UsageRecord } from "@t3tools/provider-core/server/usage";

import { parseClaudeLine } from "../../provider/Drivers/claudeUsage.ts";
import { UsageAggregator } from "../../usage/usageAggregation.ts";
import type { RateTable } from "../../usage/usagePricing.ts";
import { initialZmClaudeScanState } from "./claudeAgent.ts";
import { contextBandIndex, ZM_TOP_SESSION_LIMIT } from "./costShape.ts";

const rates: RateTable = new Map([
  [
    "claude-fable-5",
    {
      inputCostPerToken: 1e-5,
      outputCostPerToken: 5e-5,
      cacheReadCostPerToken: 1e-6,
      cacheCreationCostPerToken: 1.25e-5,
      cacheCreation1hCostPerToken: 2e-5,
      fast: null,
      ultrafast: null,
      contextTiers: [],
    },
  ],
]);

function record(cachedInputTokens: number, overrides: Partial<UsageRecord> = {}): UsageRecord {
  return {
    provider: "claude",
    timestampMs: Date.parse("2026-08-07T04:05:13.944Z"),
    model: "claude-fable-5",
    sessionId: "session-a",
    totals: {
      uncachedInputTokens: 100,
      cachedInputTokens,
      cacheCreationTokens: 10,
      outputTokens: 50,
      reasoningTokens: 0,
    },
    reportedCostUsd: null,
    speed: "standard",
    dedupeKey: null,
    ...overrides,
  };
}

// Input 0.001 + cache write 0.000125 + output 0.0025, plus cache reads at 1e-6 each.
const costAt = (cachedInputTokens: number) => 0.003625 + cachedInputTokens * 1e-6;

function aggregate(records: readonly (UsageRecord | readonly [UsageRecord, string])[]) {
  const aggregator = new UsageAggregator({
    timeZone: "UTC",
    sinceDay: "2026-08-01",
    untilDay: "2026-08-31",
    rates,
  });
  for (const item of records) {
    if (Array.isArray(item)) aggregator.add(item[0], item[1]);
    else aggregator.add(item as UsageRecord);
  }
  return aggregator.finish();
}

describe("Claude agent and cache-write cause", () => {
  const line = (timestamp: string, extra: Record<string, unknown> = {}, id = timestamp) =>
    JSON.stringify({
      type: "assistant",
      timestamp,
      sessionId: "s",
      message: {
        id,
        model: "claude-fable-5",
        usage: { input_tokens: 1, cache_creation_input_tokens: 10, output_tokens: 1 },
      },
      ...extra,
    });

  it("classifies each request by the gap since the same agent's previous one", () => {
    const state = initialZmClaudeScanState();
    const parse = (timestamp: string, extra?: Record<string, unknown>, id?: string) =>
      parseClaudeLine(line(timestamp, extra, id), state).map(({ agentRole, cacheWriteCause }) => [
        agentRole,
        cacheWriteCause,
      ]);
    const subagent = { isSidechain: true, agentId: "a1" };

    expect(parse("2026-08-07T10:00:00.000Z")).toEqual([["main", "start"]]);
    expect(parse("2026-08-07T10:05:00.000Z")).toEqual([["main", "warm"]]);
    // A subagent's first request is a start even while the main agent is warm.
    expect(parse("2026-08-07T10:06:00.000Z", subagent)).toEqual([["subagent", "start"]]);
    expect(parse("2026-08-07T10:06:30.000Z", { isSidechain: true, agentId: "a2" })).toEqual([
      ["subagent", "start"],
    ]);
    expect(parse("2026-08-07T10:11:00.000Z", subagent)).toEqual([["subagent", "warm"]]);
    expect(parse("2026-08-07T10:10:01.000Z")).toEqual([["main", "idle5m"]]);
    expect(parse("2026-08-07T11:10:01.000Z")).toEqual([["main", "idle5m"]]);
    expect(parse("2026-08-07T12:10:02.000Z")).toEqual([["main", "idle1h"]]);
    // A line older than the agent's latest request leaves its clock where it was.
    expect(parse("2026-08-07T12:10:01.000Z")).toEqual([["main", "warm"]]);
    expect(parse("2026-08-07T12:16:02.000Z")).toEqual([["main", "idle5m"]]);
    // A later content block of the same message keeps the clock at the message's first block.
    expect(parse("2026-08-07T13:00:00.000Z", {}, "long-reply")).toEqual([["main", "idle5m"]]);
    expect(parse("2026-08-07T13:04:00.000Z", {}, "long-reply")).toEqual([["main", "warm"]]);
    expect(parse("2026-08-07T13:06:00.000Z")).toEqual([["main", "idle5m"]]);
  });

  it("keeps an advisor model's clock apart from the executor's", () => {
    const state = initialZmClaudeScanState();
    const advisor = {
      type: "advisor_message",
      model: "claude-fable-5-1",
      input_tokens: 1,
      cache_creation_input_tokens: 10,
      output_tokens: 1,
    };
    const parse = (timestamp: string, iterations: readonly unknown[]) =>
      parseClaudeLine(
        JSON.stringify({
          type: "assistant",
          timestamp,
          sessionId: "s",
          message: {
            id: timestamp,
            model: "claude-opus-5-5",
            usage: { input_tokens: 1, output_tokens: 1, iterations },
          },
        }),
        state,
      ).map(({ model, cacheWriteCause }) => [model, cacheWriteCause]);

    expect(parse("2026-08-07T10:00:00.000Z", [advisor])).toEqual([
      ["claude-opus-5-5", "start"],
      ["claude-fable-5-1", "start"],
    ]);
    expect(parse("2026-08-07T10:04:00.000Z", [])).toEqual([["claude-opus-5-5", "warm"]]);
    expect(parse("2026-08-07T10:08:00.000Z", [advisor])).toEqual([
      ["claude-opus-5-5", "warm"],
      ["claude-fable-5-1", "idle5m"],
    ]);
  });

  it("leaves the cause unknown for a line read without reader state", () => {
    const [parsed] = parseClaudeLine(line("2026-08-07T10:00:00.000Z", { isSidechain: true }));
    expect(parsed?.agentRole).toBe("subagent");
    expect(parsed).not.toHaveProperty("cacheWriteCause");
  });
});

describe("Claude cost shape", () => {
  it("bands requests by the sum of their three input totals", () => {
    const at = (context: number) =>
      contextBandIndex({ ...record(0).totals, uncachedInputTokens: context - 10 });
    expect([at(99_999), at(100_000), at(299_999), at(300_000), at(400_000)]).toEqual([
      0, 1, 2, 3, 4,
    ]);
  });

  it("splits Claude cost by context band, agent and cache-write cause, leaving old records unknown", () => {
    const { buckets } = aggregate([
      record(1000, { agentRole: "main", cacheWriteCause: "start" }),
      record(250_000, { agentRole: "subagent", cacheWriteCause: "warm", dedupeKey: "k1" }),
      record(250_000, { agentRole: "subagent", cacheWriteCause: "idle1h", dedupeKey: "k1" }),
      record(450_000, { cacheWriteCause: "idle1h" }),
      record(450_000),
      record(1000, { provider: "codex", model: "gpt-6", agentRole: "main" }),
    ]);
    const claude = buckets.find((bucket) => bucket.provider === "claude");
    const codex = buckets.find((bucket) => bucket.provider === "codex");

    expect(claude?.contextBandCostUsd).toEqual([
      expect.closeTo(costAt(1000)),
      0,
      expect.closeTo(costAt(250_000)),
      0,
      expect.closeTo(2 * costAt(450_000)),
    ]);
    expect(claude?.agentCostUsd).toEqual({
      main: expect.closeTo(costAt(1000)),
      subagent: expect.closeTo(costAt(250_000)),
    });
    // A merged copy keeps its first copy's cause.
    expect(claude?.cacheWriteCauseCostUsd).toEqual({
      start: expect.closeTo(0.000125),
      warm: expect.closeTo(0.000125),
      idle5m: 0,
      idle1h: expect.closeTo(0.000125),
    });
    expect(codex).not.toHaveProperty("contextBandCostUsd");
    expect(codex).not.toHaveProperty("agentCostUsd");
  });

  it("ranks the costliest Claude sessions across days and models, counting each key once", () => {
    const later = Date.parse("2026-08-08T09:00:00.000Z");
    const { topSessions } = aggregate([
      record(100_000, { sessionId: "big", agentRole: "main" }),
      record(200_000, {
        sessionId: "big",
        agentRole: "subagent",
        timestampMs: later,
        model: "claude-opus",
      }),
      record(300_000, { sessionId: "big", agentRole: "subagent", dedupeKey: "copy" }),
      record(300_000, { sessionId: "big", agentRole: "subagent", dedupeKey: "copy" }),
      record(10_000, { sessionId: "small" }),
      record(1_000_000, { provider: "codex", model: "gpt-6", sessionId: "codex-session" }),
      ...Array.from({ length: ZM_TOP_SESSION_LIMIT }, (_, index) =>
        record(0, { sessionId: `tiny-${index}` }),
      ),
    ]);

    expect(topSessions).toHaveLength(ZM_TOP_SESSION_LIMIT);
    expect(topSessions[0]).toEqual({
      provider: "claude",
      sessionId: "big",
      // The unpriced model's request counts as a record without cost.
      costUsd: expect.closeTo(costAt(100_000) + costAt(300_000), 6),
      subagentCostUsd: expect.closeTo(costAt(300_000), 6),
      records: 3,
      // Subagent requests carry their own context, not the thread's.
      peakContextTokens: 100_110,
      lastActiveAt: "2026-08-08T09:00:00.000Z",
    });
    expect(topSessions[1]?.sessionId).toBe("small");
    expect(topSessions.some((session) => session.provider !== "claude")).toBe(false);
  });

  // Clients drop a directory another server owns, so a server-wide cut could hide another's sessions.
  it("keeps the costliest sessions of each transcript directory", () => {
    const { topSessions } = aggregate([
      ...Array.from(
        { length: ZM_TOP_SESSION_LIMIT },
        (_, index) =>
          [record(100_000, { sessionId: `shared-${index}` }), "/shared/.claude"] as const,
      ),
      [record(0, { sessionId: "own" }), "/own/.claude"] as const,
    ]);

    expect(topSessions).toHaveLength(ZM_TOP_SESSION_LIMIT + 1);
    expect(topSessions.find((session) => session.sessionId === "own")?.sourcePath).toBe(
      "/own/.claude",
    );
  });
});
