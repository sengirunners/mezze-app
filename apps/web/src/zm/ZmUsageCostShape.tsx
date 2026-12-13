import { formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import type { MergedUsage } from "@t3tools/shared/usageMerge";
import { Link } from "@tanstack/react-router";
import { useLocale } from "gt-react";

import { UsageShareBar } from "~/components/usage/UsageShareBar";
import { useThreadShells } from "~/state/entities";

import {
  agentSegments,
  cacheWriteCauseSegments,
  claudeProviderThreadId,
  contextBandSegments,
  contextShareFrom,
  threadsByProviderThread,
} from "./usageCostShape.logic";

const BUDGET_TOKENS = 300_000;

/**
 * Where Claude cost goes in the shown window: by request context, main agent or subagent, what
 * made each cache write, and the costliest sessions with their threads (zm-eakh.16.61.3).
 */
export function ZmUsageCostShape(props: { readonly merged: MergedUsage }) {
  const locale = useLocale();
  const shape = props.merged.claudeShape;
  if (shape.costUsd <= 0) return null;
  const usd = (value: number) => formatUsd(value, locale);
  const fromBudget = contextShareFrom(shape, BUDGET_TOKENS);
  const placedAgent = shape.agent.main + shape.agent.subagent;

  return (
    <section aria-label="Where Claude cost goes" className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-medium text-foreground">Where Claude cost goes</h2>
        <p className="text-xs text-muted-foreground">
          Context is each request's input: uncached, cache read and cache written. Unknown is cost
          read before this was recorded, or from a server that does not report it.
        </p>
      </div>
      <div className="grid gap-x-12 gap-y-8 lg:grid-cols-2">
        <UsageShareBar
          label="Claude cost by request context"
          segments={contextBandSegments(shape)}
          format={usd}
          aside={
            fromBudget === null ? undefined : (
              <span className="text-xs text-muted-foreground tabular-nums">
                {formatPercent(fromBudget)} at {formatTokens(BUDGET_TOKENS)} or more
              </span>
            )
          }
        />
        <UsageShareBar
          label="Claude cost by agent"
          segments={agentSegments(shape)}
          format={usd}
          aside={
            placedAgent <= 0 ? undefined : (
              <span className="text-xs text-muted-foreground tabular-nums">
                {formatPercent(shape.agent.subagent / placedAgent)} subagents
              </span>
            )
          }
        />
        <UsageShareBar
          label="Claude cache writes by gap since the agent's last request"
          segments={cacheWriteCauseSegments(shape)}
          format={usd}
        />
      </div>
      {placedAgent > 0 ? <AgentByModel shape={shape} usd={usd} /> : null}
      {props.merged.topSessions.length > 0 ? (
        <TopSessions sessions={props.merged.topSessions} usd={usd} />
      ) : null}
    </section>
  );
}

function AgentByModel(props: {
  readonly shape: MergedUsage["claudeShape"];
  readonly usd: (value: number) => string;
}) {
  const showUnknown = props.shape.agent.unknown >= 0.005;
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-border text-right text-xs text-muted-foreground">
          <th className="w-full py-2 pl-2 text-left font-normal">Claude model</th>
          <th className="py-2 pl-6 font-normal">Main agent</th>
          <th className="py-2 pl-6 font-normal">Subagents</th>
          {showUnknown ? <th className="py-2 pr-2 pl-6 font-normal">Unknown</th> : null}
        </tr>
      </thead>
      <tbody>
        {props.shape.agentByModel.map((row) => (
          <tr
            key={row.model}
            className="border-b border-border/50 text-right whitespace-nowrap text-muted-foreground tabular-nums"
          >
            <td className="py-2.5 pl-2 text-left whitespace-normal text-foreground">{row.model}</td>
            <td className="py-2.5 pl-6 text-foreground">{props.usd(row.main)}</td>
            <td className="py-2.5 pl-6 text-foreground">{props.usd(row.subagent)}</td>
            {showUnknown ? <td className="py-2.5 pr-2 pl-6">{props.usd(row.unknown)}</td> : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function TopSessions(props: {
  readonly sessions: MergedUsage["topSessions"];
  readonly usd: (value: number) => string;
}) {
  const threads = threadsByProviderThread(useThreadShells());
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-medium text-foreground">Costliest Claude sessions</h3>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-right text-xs text-muted-foreground">
            <th className="w-full py-2 pl-2 text-left font-normal">Thread</th>
            <th className="py-2 pl-6 font-normal">Cost</th>
            <th className="hidden py-2 pl-6 font-normal sm:table-cell">Subagents</th>
            <th className="py-2 pr-2 pl-6 font-normal">Peak context</th>
          </tr>
        </thead>
        <tbody>
          {props.sessions.map((session) => {
            const thread = threads.get(claudeProviderThreadId(session.sessionId));
            return (
              <tr
                key={session.sessionId}
                className="border-b border-border/50 text-right whitespace-nowrap text-muted-foreground tabular-nums"
              >
                <td className="py-2.5 pl-2 text-left whitespace-normal">
                  {thread === undefined ? (
                    <span>
                      <span className="font-mono text-xs">{session.sessionId}</span>
                      <span className="block text-xs">Not a thread's current session here</span>
                    </span>
                  ) : (
                    <Link
                      to="/$environmentId/$threadId"
                      params={{
                        environmentId: thread.environmentId,
                        threadId: thread.id,
                      }}
                      className="text-foreground hover:underline"
                    >
                      {thread.title}
                    </Link>
                  )}
                </td>
                <td className="py-2.5 pl-6 text-foreground">{props.usd(session.costUsd)}</td>
                <td className="hidden py-2.5 pl-6 sm:table-cell">
                  {props.usd(session.subagentCostUsd)}
                </td>
                <td className="py-2.5 pr-2 pl-6">{formatTokens(session.peakContextTokens)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">
        A session's cost includes its subagents. Peak context is the main agent's largest request. A
        session links to the thread it is the current session of, in any connected environment;
        sessions Mezze did not start, or that a rollback or /clear replaced, show their id.
      </p>
    </div>
  );
}
