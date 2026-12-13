// oxlint-disable effecttsgo/global-date -- usage cost shapes are plain functions over wall-clock dates, outside Effect.
import {
  USAGE_CONTEXT_BAND_EDGES,
  type UsageBucket,
  type UsageTokenTotals,
  type UsageTopSession,
} from "@t3tools/contracts";
import type { UsageRecord } from "@t3tools/provider-core/server/usage";

/** Per transcript directory. */
export const ZM_TOP_SESSION_LIMIT = 10;

const contextTokens = (totals: UsageTokenTotals) =>
  totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens;

/** Index of the `USAGE_CONTEXT_BAND_EDGES` band holding one request's input-side tokens. */
export function contextBandIndex(totals: UsageTokenTotals): number {
  const context = contextTokens(totals);
  const index = USAGE_CONTEXT_BAND_EDGES.findIndex((edge) => context < edge);
  return index === -1 ? USAGE_CONTEXT_BAND_EDGES.length : index;
}

const roundUsd = (value: number) => Math.round(value * 1e6) / 1e6;

interface PricedRecord {
  readonly costUsd: number;
  readonly categoryCostUsd: { readonly cacheWrite: number } | null;
}

/**
 * Claude only: other providers' records are not one request each. A shaped provider's records
 * must reach the aggregator one by one, since upstream's per-file daily rollups carry no shape.
 */
export const zmShapesUsage = (provider: string): boolean => provider === "claude";

/** One bucket's Claude cost by context band, agent and cache-write cause. */
export class ZmBucketCostShape {
  static forProvider(provider: UsageRecord["provider"]): ZmBucketCostShape | null {
    return zmShapesUsage(provider) ? new ZmBucketCostShape() : null;
  }

  readonly #bands = Array.from({ length: USAGE_CONTEXT_BAND_EDGES.length + 1 }, () => 0);
  readonly #agent = { main: 0, subagent: 0 };
  readonly #causes = { start: 0, warm: 0, idle5m: 0, idle1h: 0 };

  add(record: UsageRecord, priced: PricedRecord): void {
    this.#bands[contextBandIndex(record.totals)]! += priced.costUsd;
    if (record.agentRole !== undefined) this.#agent[record.agentRole] += priced.costUsd;
    if (record.cacheWriteCause !== undefined && priced.categoryCostUsd !== null) {
      this.#causes[record.cacheWriteCause] += priced.categoryCostUsd.cacheWrite;
    }
  }

  finish(): Pick<UsageBucket, "contextBandCostUsd" | "agentCostUsd" | "cacheWriteCauseCostUsd"> {
    const causes = this.#causes;
    return {
      contextBandCostUsd: this.#bands.map(roundUsd),
      agentCostUsd: { main: roundUsd(this.#agent.main), subagent: roundUsd(this.#agent.subagent) },
      cacheWriteCauseCostUsd: {
        start: roundUsd(causes.start),
        warm: roundUsd(causes.warm),
        idle5m: roundUsd(causes.idle5m),
        idle1h: roundUsd(causes.idle1h),
      },
    };
  }
}

interface SessionTally {
  readonly provider: UsageRecord["provider"];
  readonly sourcePath: string;
  readonly sessionId: string;
  costUsd: number;
  subagentCostUsd: number;
  records: number;
  peakContextTokens: number;
  lastActiveAtMs: number;
}

/**
 * The window's costliest sessions of each transcript directory, from records counted once each.
 * Per directory, because a client drops the directories another server owns.
 */
export class ZmTopSessions {
  readonly #sessions = new Map<string, SessionTally>();

  add(sourcePath: string, record: UsageRecord, costUsd: number): void {
    if (record.sessionId.length === 0) return;
    const key = `${record.provider}\u0000${sourcePath}\u0000${record.sessionId}`;
    let tally = this.#sessions.get(key);
    if (tally === undefined) {
      tally = {
        provider: record.provider,
        sourcePath,
        sessionId: record.sessionId,
        costUsd: 0,
        subagentCostUsd: 0,
        records: 0,
        peakContextTokens: 0,
        lastActiveAtMs: record.timestampMs,
      };
      this.#sessions.set(key, tally);
    }
    tally.costUsd += costUsd;
    tally.records += 1;
    tally.lastActiveAtMs = Math.max(tally.lastActiveAtMs, record.timestampMs);
    // A subagent's context is its own, not the thread's.
    if (record.agentRole === "subagent") tally.subagentCostUsd += costUsd;
    else tally.peakContextTokens = Math.max(tally.peakContextTokens, contextTokens(record.totals));
  }

  finish(): readonly UsageTopSession[] {
    const kept = new Map<string, number>();
    return [...this.#sessions.values()]
      .filter((session) => session.costUsd > 0)
      .sort((a, b) => b.costUsd - a.costUsd || a.sessionId.localeCompare(b.sessionId))
      .filter((session) => {
        const count = kept.get(session.sourcePath) ?? 0;
        kept.set(session.sourcePath, count + 1);
        return count < ZM_TOP_SESSION_LIMIT;
      })
      .map((session) => ({
        provider: session.provider,
        ...(session.sourcePath === "" ? {} : { sourcePath: session.sourcePath }),
        sessionId: session.sessionId,
        costUsd: roundUsd(session.costUsd),
        subagentCostUsd: roundUsd(session.subagentCostUsd),
        records: session.records,
        peakContextTokens: session.peakContextTokens,
        lastActiveAt: new Date(session.lastActiveAtMs).toISOString(),
      }));
  }
}
