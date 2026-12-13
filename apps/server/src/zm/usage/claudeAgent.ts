import type { UsageAgentRole, UsageCacheWriteCause } from "@t3tools/provider-core/server/usage";
import * as Schema from "effect/Schema";

/** Per agent in one transcript, keyed by "main", a subagent id or an advisor model: its latest request. */
export const ZmClaudeScanState = Schema.Struct({
  lastRequestAtMs: Schema.mutableKey(Schema.Record(Schema.String, Schema.Finite)),
  lastRequestKey: Schema.mutableKey(Schema.Record(Schema.String, Schema.String)),
});
export type ZmClaudeScanState = typeof ZmClaudeScanState.Type;

export const initialZmClaudeScanState = (): ZmClaudeScanState => ({
  lastRequestAtMs: {},
  lastRequestKey: {},
});

const FIVE_MINUTES_MS = 5 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;

// A gap past each cache lifetime says whether a write rebuilt an expired prefix or only added to it.
function cacheWriteCause(gapMs: number | undefined): UsageCacheWriteCause {
  if (gapMs === undefined) return "start";
  if (gapMs <= FIVE_MINUTES_MS) return "warm";
  return gapMs <= ONE_HOUR_MS ? "idle5m" : "idle1h";
}

/**
 * Which agent sent a Claude transcript line's request, and the gap since that agent's previous
 * request. Subagent lines share the parent's session id; Claude Code marks them `isSidechain` with
 * their own `agentId`. An advisor call runs another model on its own cache, so it keeps its own
 * clock. Without `state` (a line read on its own) the cause is unknown.
 */
export function zmClaudeAgentFields(
  line: Record<string, unknown>,
  request: {
    readonly timestampMs: number;
    readonly dedupeKey: string | null;
    readonly advisorModel?: string;
  },
  state: ZmClaudeScanState | undefined,
): { readonly agentRole: UsageAgentRole; readonly cacheWriteCause?: UsageCacheWriteCause } {
  const subagent = line["isSidechain"] === true;
  const agentRole: UsageAgentRole = subagent ? "subagent" : "main";
  if (state === undefined) return { agentRole };
  const agent = subagent
    ? `subagent:${typeof line["agentId"] === "string" ? line["agentId"] : ""}`
    : "main";
  const key =
    request.advisorModel === undefined ? agent : `${agent}:advisor:${request.advisorModel}`;
  const last = state.lastRequestAtMs[key];
  const cause = cacheWriteCause(last === undefined ? undefined : request.timestampMs - last);
  // Later content blocks of one message repeat its usage; the clock stays at its first block.
  const repeat = request.dedupeKey !== null && state.lastRequestKey[key] === request.dedupeKey;
  if (!repeat && (last === undefined || request.timestampMs > last)) {
    state.lastRequestAtMs = { ...state.lastRequestAtMs, [key]: request.timestampMs };
    if (request.dedupeKey !== null) {
      state.lastRequestKey = { ...state.lastRequestKey, [key]: request.dedupeKey };
    }
  }
  return { agentRole, cacheWriteCause: cause };
}
