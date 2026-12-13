import {
  USAGE_CONTRACT_VERSION,
  UsageSummary,
  type EnvironmentId,
  type UsageBucket,
  type UsageDay,
  type UsageTopSession,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { mergeUsage } from "../usageMerge.ts";

const decodeSummary = Schema.decodeUnknownSync(UsageSummary);

function bucket(overrides: Partial<UsageBucket> = {}): UsageBucket {
  return {
    day: "2026-08-07" as UsageDay,
    provider: "claude",
    model: "claude-fable-5",
    totals: {
      uncachedInputTokens: 100,
      cachedInputTokens: 1000,
      cacheCreationTokens: 10,
      outputTokens: 50,
      reasoningTokens: 0,
    },
    costUsd: 10,
    cacheSavingsUsd: 2,
    costSource: "modelPriced",
    records: 5,
    unpricedRecords: 0,
    sessions: 1,
    ...overrides,
  };
}

function environment(
  id: string,
  input: {
    readonly hostId: string;
    readonly buckets: readonly UsageBucket[];
    readonly topSessions: readonly UsageTopSession[];
    readonly readAt?: string;
  },
) {
  const summary = decodeSummary({
    contractVersion: USAGE_CONTRACT_VERSION,
    readAt: input.readAt ?? "2026-08-07T00:00:00.000Z",
    timeZone: "UTC",
    sinceDay: "2026-08-01",
    untilDay: "2026-08-31",
    buckets: input.buckets,
    sources: [
      {
        fingerprint: {
          hostId: input.hostId,
          provider: "claude",
          resolvedHomePath: "/a/.claude",
          volumeId: `vol-${input.hostId}`,
        },
        status: "ok",
        scannedFiles: 1,
        skippedFiles: 0,
        malformedRecords: 0,
        distinctSessions: 1,
        message: null,
      },
    ],
    pricing: { status: "fresh", source: "litellm", fetchedAt: null, knownModels: 10 },
    scanDurationMs: 1,
    topSessions: input.topSessions,
  });
  return { environmentId: id as EnvironmentId, label: id, summary };
}

const session = (sessionId: string, costUsd: number, sourcePath?: string): UsageTopSession => ({
  provider: "claude",
  ...(sourcePath === undefined ? {} : { sourcePath }),
  sessionId,
  costUsd,
  subagentCostUsd: 1,
  records: 2,
  peakContextTokens: costUsd * 1000,
  lastActiveAt: `2026-08-0${costUsd}T00:00:00.000Z`,
});

describe("Claude cost shape across environments", () => {
  it("counts the directories mergeUsage counts, with older servers and records unknown", () => {
    const shaped = bucket({
      sourcePath: "/a/.claude",
      categoryCostUsd: { input: 1, cacheRead: 2, cacheWrite: 4, output: 3 },
      contextBandCostUsd: [1, 2, 3, 0, 4],
      agentCostUsd: { main: 5, subagent: 3 },
      cacheWriteCauseCostUsd: { start: 1, warm: 1, idle5m: 0.5, idle1h: 0.5 },
    });
    const merged = mergeUsage(
      [
        environment("env-a", {
          hostId: "mac",
          buckets: [shaped],
          topSessions: [session("s1", 6, "/a/.claude"), session("s2", 3, "/a/.claude")],
        }),
        // An older scan of the same directory: neither its buckets nor its sessions count.
        environment("env-dup", {
          hostId: "mac",
          buckets: [shaped],
          topSessions: [session("s1", 6, "/a/.claude")],
          readAt: "2026-08-06T00:00:00.000Z",
        }),
        // A server from before the cost shape, plus a session also seen elsewhere.
        environment("env-old", {
          hostId: "linux",
          buckets: [bucket({ costUsd: 5 })],
          topSessions: [session("s2", 4)],
        }),
      ],
      USAGE_CONTRACT_VERSION,
    );

    expect(merged.claudeShape).toEqual({
      costUsd: 15,
      contextBands: [1, 2, 3, 0, 4],
      contextUnknown: 5,
      agent: { main: 5, subagent: 3, unknown: 7 },
      agentByModel: [{ model: "claude-fable-5", main: 5, subagent: 3, unknown: 7 }],
      cacheWriteCause: { start: 1, warm: 1, idle5m: 0.5, idle1h: 0.5, unknown: 1 },
    });
    expect(merged.topSessions).toEqual([
      {
        provider: "claude",
        sessionId: "s2",
        costUsd: 7,
        subagentCostUsd: 2,
        records: 4,
        peakContextTokens: 4000,
        lastActiveAt: "2026-08-04T00:00:00.000Z",
      },
      session("s1", 6),
    ]);
  });
});
