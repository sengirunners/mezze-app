import { type ModelSelection, ProviderDriverKind, type ServerProvider } from "@t3tools/contracts";
import { parseZmModel } from "@t3tools/provider-zm/server";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";

import type { ProjectionLimitRecoveryCandidate } from "../../orchestration-v2/ProjectionStore.ts";

const ZM = ProviderDriverKind.make("zm");

// Only limits hit this recently move accounts, so turning the setting on never wakes old threads.
export const ACCOUNT_SWITCH_WINDOW_MS = 10 * 60 * 1000;

/**
 * Z3's gate on moving a limited thread to another account. zm threads move by agent instead
 * (zmAgentSwitchSelection). Claude reports every 429 as usage_limit, so only a usage refresh
 * taken after the failure that shows a spent window proves the account is out.
 */
export function zmMaySwitchAccount(
  thread: Pick<
    ProjectionLimitRecoveryCandidate,
    "modelSelection" | "latestRunCompletedAt" | "updatedAt"
  >,
  providers: ReadonlyArray<ServerProvider>,
  nowMs: number,
): boolean {
  const provider = providers.find((entry) => entry.instanceId === thread.modelSelection.instanceId);
  if (provider === undefined || provider.driver === ZM || provider.usageLimits === undefined)
    return false;
  const failedAtMs = DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt);
  return (
    Date.parse(provider.usageLimits.checkedAt) >= failedAtMs &&
    exhaustedUsageWindow(provider, nowMs, thread.modelSelection.model) !== undefined
  );
}

/** A limited selection's key in the sweep's limitedUntil: per zm agent, else per account. */
export function zmLimitKey(
  selection: ModelSelection,
  providers: ReadonlyArray<ServerProvider>,
): string {
  const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
  return provider?.driver === ZM
    ? `${selection.instanceId}#${parseZmModel(selection.model).agent}`
    : selection.instanceId;
}

/**
 * A limited zm thread goes on with the instance's other agent, which zm hands the history
 * (continue_from). undefined: not a zm thread; null: no agent left that is not limited too,
 * so a thread never bounces between two spent agents.
 */
export function zmAgentSwitchSelection(
  selection: ModelSelection,
  providers: ReadonlyArray<ServerProvider>,
  limitedUntil: ReadonlyMap<string, number>,
  nowMs: number,
): ModelSelection | null | undefined {
  const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
  if (provider?.driver !== ZM) return undefined;
  if (!provider.enabled) return null;
  const current = parseZmModel(selection.model).agent;
  const next = provider.models
    .map((model) => parseZmModel(model.slug).agent)
    .find(
      (agent) =>
        agent !== current && (limitedUntil.get(`${selection.instanceId}#${agent}`) ?? 0) <= nowMs,
    );
  return next === undefined ? null : { instanceId: selection.instanceId, model: next };
}

// Claude's and Codex's usage windows are five hours: a zm agent with no known reset is
// treated as spent that long, so a thread never bounces back onto it sooner.
const ZM_LIMIT_FALLBACK_MS = 5 * 60 * 60 * 1000;

/** Until when the sweep holds a limited key: the reset, or a fallback window when none is known. */
export function zmLimitedUntil(
  key: string,
  resetMs: number,
  nowMs: number,
  fallbackMs: number,
): number {
  const zmAgent = key.includes("#");
  // A zm agent's reset already past is stale: holding it no time at all would let a thread bounce.
  if (Number.isFinite(resetMs) && (!zmAgent || resetMs > nowMs)) return resetMs;
  return nowMs + (zmAgent ? ZM_LIMIT_FALLBACK_MS : fallbackMs);
}
