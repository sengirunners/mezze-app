/**
 * What each thread costs (zm-eakh.16.60, docs/zm/compaction-budget.md): its context now and the
 * tokens its turns spent in the last seven days, read from the provider turn projection. The
 * thread list and header show it, marking a thread whose context is over the compaction budget.
 */
import * as Schema from "effect/Schema";

import { ZM_COMPACTION_BUDGET_TOKENS } from "./compactionBudget.ts";

export const ZM_THREAD_TOKENS_WINDOW_DAYS = 7;

export const ZmThreadTokens = Schema.Struct({
  threadId: Schema.String,
  /** The newest context report of the thread's active provider thread; absent when none reported. */
  contextTokens: Schema.optionalKey(Schema.Number),
  /** Where that session compacts, when its provider reports it (Claude under a window). */
  compactsAtTokens: Schema.optionalKey(Schema.Number),
  /** Input (cache reads and writes included) plus output of turns that ended in the window or still run. */
  weekTokens: Schema.Number,
});
export type ZmThreadTokens = typeof ZmThreadTokens.Type;

/** Every unarchived thread with activity in the window; older threads are left out. */
export const ZmThreadTokensList = Schema.Struct({
  threads: Schema.Array(ZmThreadTokens),
});
export type ZmThreadTokensList = typeof ZmThreadTokensList.Type;

export const ZmThreadTokensInput = Schema.Struct({});
export type ZmThreadTokensInput = typeof ZmThreadTokensInput.Type;

/**
 * The size past which a thread is marked: where its own session compacts when the provider says,
 * else Z3's budget. A thread under "off" or on a provider without a size is held to the budget too.
 */
export function zmThreadTokenLimit(thread: Pick<ZmThreadTokens, "compactsAtTokens">): number {
  return thread.compactsAtTokens ?? ZM_COMPACTION_BUDGET_TOKENS;
}

export function zmThreadOverBudget(
  thread: Pick<ZmThreadTokens, "contextTokens" | "compactsAtTokens">,
): boolean {
  return thread.contextTokens !== undefined && thread.contextTokens > zmThreadTokenLimit(thread);
}

/** "312k", "4.1M": short enough for a sidebar row. */
export function zmShortTokens(count: number): string {
  const thousands = Math.round(count / 1_000);
  if (thousands >= 1_000) {
    const millions = count / 1_000_000;
    return `${millions >= 9.95 ? Math.round(millions) : Math.round(millions * 10) / 10}M`;
  }
  return thousands >= 1 ? `${thousands}k` : String(count);
}
