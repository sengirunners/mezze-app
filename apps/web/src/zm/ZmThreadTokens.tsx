import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import {
  ZM_THREAD_TOKENS_WINDOW_DAYS,
  type ZmThreadTokens,
  type ZmThreadTokensList,
  zmShortTokens,
  zmThreadOverBudget,
  zmThreadTokenLimit,
} from "@t3tools/zm-client/threadTokens";
import { GaugeIcon } from "lucide-react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";

import { zmThreadTokens } from "./state";

// Every row and the header read the same per-environment list; index it once per answer.
const indexed = new WeakMap<ZmThreadTokensList, ReadonlyMap<string, ZmThreadTokens>>();

function useZmThreadTokens(environmentId: EnvironmentId, threadId: string): ZmThreadTokens | null {
  const list = useEnvironmentQuery(zmThreadTokens({ environmentId, input: {} })).data;
  if (list === null) return null;
  let byThread = indexed.get(list);
  if (byThread === undefined) {
    byThread = new Map(list.threads.map((thread) => [thread.threadId, thread]));
    indexed.set(list, byThread);
  }
  return byThread.get(threadId) ?? null;
}

const fullTokens = (count: number) => `${count.toLocaleString()} tokens`;

function summary(thread: ZmThreadTokens): string {
  const context =
    thread.contextTokens === undefined
      ? "No context size reported yet."
      : `Context now: ${fullTokens(thread.contextTokens)}.`;
  const week = `Used ${fullTokens(thread.weekTokens)} in the last ${ZM_THREAD_TOKENS_WINDOW_DAYS} days.`;
  if (!zmThreadOverBudget(thread)) return `${context} ${week}`;
  const limit = zmThreadTokenLimit(thread);
  const over =
    thread.compactsAtTokens === undefined
      ? `Over the ${fullTokens(limit)} compaction budget: every new message re-reads all of it.`
      : `Past the ${fullTokens(limit)} where this chat compacts; it shortens on its next message.`;
  return `${context} ${week} ${over}`;
}

/** Thread header seam: the context size and the week's tokens, in the warning tone when over. */
export function ZmThreadTokensHeader(props: { threadRef: ScopedThreadRef }) {
  const thread = useZmThreadTokens(props.threadRef.environmentId, props.threadRef.threadId);
  if (thread === null) return null;
  const over = zmThreadOverBudget(thread);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1 text-xs tabular-nums",
              over ? "text-warning-foreground" : "text-muted-foreground",
            )}
          />
        }
      >
        <GaugeIcon aria-hidden className="size-3.5" />
        {thread.contextTokens === undefined ? null : (
          <span>{zmShortTokens(thread.contextTokens)}</span>
        )}
        {thread.contextTokens === undefined ? null : (
          <span aria-hidden className="hidden md:inline">
            ·
          </span>
        )}
        <span className="hidden md:inline">{zmShortTokens(thread.weekTokens)} this week</span>
        {over ? <span className="font-medium">over budget</span> : null}
      </TooltipTrigger>
      <TooltipPopup side="bottom">{summary(thread)}</TooltipPopup>
    </Tooltip>
  );
}

/** Thread list seam beside the row's time: only a thread over the budget gets a mark. */
export function ZmThreadOverBudgetMark(props: { environmentId: EnvironmentId; threadId: string }) {
  const thread = useZmThreadTokens(props.environmentId, props.threadId);
  if (thread === null || !zmThreadOverBudget(thread) || thread.contextTokens === undefined) {
    return null;
  }
  return (
    <span
      data-zm-over-budget
      aria-label={`Context ${fullTokens(thread.contextTokens)}, over budget`}
      className="me-1.5 inline-flex items-center gap-0.5 text-xs font-medium tabular-nums text-warning-foreground"
    >
      <GaugeIcon aria-hidden className="size-3" />
      {zmShortTokens(thread.contextTokens)}
    </span>
  );
}

/** Thread list hover card seam: both numbers for any thread active this week. */
export function ZmThreadTokensLine(props: { environmentId: EnvironmentId; threadId: string }) {
  const thread = useZmThreadTokens(props.environmentId, props.threadId);
  if (thread === null) return null;
  const over = zmThreadOverBudget(thread);
  return (
    <div
      className={cn(
        "flex min-w-0 items-start gap-2",
        over ? "text-warning-foreground" : "text-foreground/75",
      )}
    >
      <GaugeIcon aria-hidden className="mt-0.5 size-3 shrink-0 stroke-current" />
      <div className="min-w-0 flex-1 wrap-break-word">{summary(thread)}</div>
    </div>
  );
}
