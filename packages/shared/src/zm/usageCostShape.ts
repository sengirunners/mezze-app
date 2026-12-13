import {
  USAGE_CONTEXT_BAND_EDGES,
  type UsageBucket,
  type UsageTopSession,
} from "@t3tools/contracts";

export interface AgentCost {
  readonly model: string;
  readonly main: number;
  readonly subagent: number;
  readonly unknown: number;
}

/**
 * Where Claude cost goes. Each `unknown` is cost no reporting server could place: an older server,
 * or records saved before the field existed.
 */
export interface ClaudeCostShape {
  readonly costUsd: number;
  /** One entry per `USAGE_CONTEXT_BAND_EDGES` band. */
  readonly contextBands: readonly number[];
  readonly contextUnknown: number;
  readonly agent: Omit<AgentCost, "model">;
  readonly agentByModel: readonly AgentCost[];
  readonly cacheWriteCause: {
    readonly start: number;
    readonly warm: number;
    readonly idle5m: number;
    readonly idle1h: number;
    readonly unknown: number;
  };
}

export type TopSession = Omit<UsageTopSession, "sourcePath">;

const TOP_SESSIONS_SHOWN = 10;

const emptyBands = () => Array.from({ length: USAGE_CONTEXT_BAND_EDGES.length + 1 }, () => 0);

export const EMPTY_CLAUDE_COST_SHAPE: ClaudeCostShape = {
  costUsd: 0,
  contextBands: emptyBands(),
  contextUnknown: 0,
  agent: { main: 0, subagent: 0, unknown: 0 },
  agentByModel: [],
  cacheWriteCause: { start: 0, warm: 0, idle5m: 0, idle1h: 0, unknown: 0 },
};

/** Sums the Claude buckets `mergeUsage` counts. */
export class ZmClaudeCostShapeMerge {
  #costUsd = 0;
  readonly #bands = emptyBands();
  #bandedCostUsd = 0;
  readonly #byModel = new Map<string, { main: number; subagent: number; costUsd: number }>();
  readonly #causes = { start: 0, warm: 0, idle5m: 0, idle1h: 0 };
  #cacheWriteUsd = 0;

  add(bucket: UsageBucket): void {
    if (bucket.provider !== "claude") return;
    this.#costUsd += bucket.costUsd;
    for (const [index, cost] of (bucket.contextBandCostUsd ?? []).entries()) {
      if (index >= this.#bands.length) break;
      this.#bands[index]! += cost;
      this.#bandedCostUsd += cost;
    }
    const agent = this.#byModel.get(bucket.model) ?? { main: 0, subagent: 0, costUsd: 0 };
    agent.costUsd += bucket.costUsd;
    agent.main += bucket.agentCostUsd?.main ?? 0;
    agent.subagent += bucket.agentCostUsd?.subagent ?? 0;
    this.#byModel.set(bucket.model, agent);
    this.#cacheWriteUsd += bucket.categoryCostUsd?.cacheWrite ?? 0;
    const causes = bucket.cacheWriteCauseCostUsd;
    if (causes !== undefined) {
      this.#causes.start += causes.start;
      this.#causes.warm += causes.warm;
      this.#causes.idle5m += causes.idle5m;
      this.#causes.idle1h += causes.idle1h;
    }
  }

  finish(): ClaudeCostShape {
    const agentByModel = [...this.#byModel]
      .map(([model, agent]) => ({
        model,
        main: agent.main,
        subagent: agent.subagent,
        unknown: Math.max(0, agent.costUsd - agent.main - agent.subagent),
      }))
      .sort((a, b) => b.main + b.subagent + b.unknown - (a.main + a.subagent + a.unknown));
    const sum = (key: "main" | "subagent" | "unknown") =>
      agentByModel.reduce((total, agent) => total + agent[key], 0);
    const causes = this.#causes;
    return {
      costUsd: this.#costUsd,
      contextBands: [...this.#bands],
      contextUnknown: Math.max(0, this.#costUsd - this.#bandedCostUsd),
      agent: { main: sum("main"), subagent: sum("subagent"), unknown: sum("unknown") },
      agentByModel,
      cacheWriteCause: {
        ...causes,
        unknown: Math.max(
          0,
          this.#cacheWriteUsd - causes.start - causes.warm - causes.idle5m - causes.idle1h,
        ),
      },
    };
  }
}

/**
 * Joins each environment's top sessions from the directories `mergeUsage` counts. One session can
 * sit in two directories, such as a copied project, so equal ids add up.
 */
export class ZmTopSessionsMerge {
  readonly #sessions = new Map<string, { -readonly [K in keyof TopSession]: TopSession[K] }>();

  add(sessions: readonly UsageTopSession[]): void {
    for (const { sourcePath: _sourcePath, ...session } of sessions) {
      const key = `${session.provider}\u0000${session.sessionId}`;
      const held = this.#sessions.get(key);
      if (held === undefined) {
        this.#sessions.set(key, { ...session });
        continue;
      }
      held.costUsd += session.costUsd;
      held.subagentCostUsd += session.subagentCostUsd;
      held.records += session.records;
      held.peakContextTokens = Math.max(held.peakContextTokens, session.peakContextTokens);
      if (session.lastActiveAt > held.lastActiveAt) held.lastActiveAt = session.lastActiveAt;
    }
  }

  finish(): readonly TopSession[] {
    return [...this.#sessions.values()]
      .sort((a, b) => b.costUsd - a.costUsd || a.sessionId.localeCompare(b.sessionId))
      .slice(0, TOP_SESSIONS_SHOWN);
  }
}
