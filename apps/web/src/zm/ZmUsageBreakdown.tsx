import type { EnvironmentId, UsageSummaryInput } from "@t3tools/contracts";
import { formatPercent, formatTokens } from "@t3tools/shared/usageFormat";
import {
  type AccountLimit,
  type EstimatedLimitShare,
  type ZmUsageDimension,
  accountTotals,
  estimatedLimitShares,
  groupUsage,
} from "@t3tools/zm-client/usage";
import { useState } from "react";

import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";

import { zmCswapAccounts, zmUsageBreakdown } from "./state";

const DIMENSIONS: readonly { readonly value: ZmUsageDimension; readonly label: string }[] = [
  { value: "person", label: "Person" },
  { value: "jobKind", label: "Job kind" },
  { value: "job", label: "Job" },
  { value: "machine", label: "Machine" },
  { value: "account", label: "Account" },
];

const MAX_ROWS = 15;

const ESTIMATE_NOTE =
  "Estimated from token share: this row's share of the account's tokens over the last 5 hours or 7 days, times cswap's real use of that limit.";

/**
 * Tokens by person, job, machine and Claude account, from this server's zm (zm-eakh.16.11).
 * zm sees every machine's sessions, so it reads from the primary environment only.
 */
export function ZmUsageBreakdown(props: { readonly window: UsageSummaryInput }) {
  const environmentId = usePrimaryEnvironmentId();
  return environmentId === null ? null : (
    <ZmUsageBreakdownFor environmentId={environmentId} window={props.window} />
  );
}

function ZmUsageBreakdownFor(props: {
  readonly environmentId: EnvironmentId;
  readonly window: UsageSummaryInput;
}) {
  const [dimension, setDimension] = useState<ZmUsageDimension>("person");
  const { sinceDay, untilDay, timeZone } = props.window;
  const usage = useEnvironmentQuery(
    zmUsageBreakdown({
      environmentId: props.environmentId,
      input: { sinceDay, untilDay, timeZone },
    }),
  );
  const cswap = useEnvironmentQuery(
    zmCswapAccounts({ environmentId: props.environmentId, input: {} }),
  );
  const { failure } = usage;
  if (failure !== null && "reason" in failure && failure.reason === "not_installed") return null;

  const rows = usage.data?.rows ?? [];
  const groups = groupUsage(rows, dimension);
  const total = groups.reduce((sum, group) => sum + group.tokens, 0);
  const peak = groups[0]?.tokens ?? 0;
  const limits = new Map<string, AccountLimit>(
    (cswap.data?.accounts ?? []).map((account) => [
      account.email,
      {
        ...(account.fiveHour ? { fiveHourPct: account.fiveHour.pct } : {}),
        ...(account.sevenDay ? { sevenDayPct: account.sevenDay.pct } : {}),
      },
    ]),
  );
  const totals = accountTotals(rows);
  const fromLog = rows.some((row) => row.accountSource === "cswapLog");
  const sessionTotals = rows.some((row) => row.sessionTotals);
  const withoutTokens = usage.data?.sessionsWithoutTokens ?? 0;

  return (
    <section aria-label="Usage by person, job and account" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-medium text-foreground">Who and what</h2>
        <ToggleGroup
          aria-label="Group usage by"
          variant="segmented"
          value={[dimension]}
          onValueChange={(next) => {
            const value = DIMENSIONS.find((option) => option.value === next[0]);
            if (value) setDimension(value.value);
          }}
        >
          {DIMENSIONS.map((option) => (
            <Toggle key={option.value} value={option.value}>
              {option.label}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>

      {usage.data === null ? (
        <p className="py-4 text-sm text-muted-foreground">
          {usage.error ?? "Reading zm sessions…"}
        </p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-right text-xs text-muted-foreground">
              <th className="w-full py-2 pl-2 text-left font-normal">
                {DIMENSIONS.find((option) => option.value === dimension)?.label}
              </th>
              <th className="py-2 pl-6 font-normal">
                {dimension === "account" ? "Limits (cswap)" : "Limit share"}
              </th>
              <th className="hidden py-2 pl-6 font-normal sm:table-cell">Sessions</th>
              <th className="hidden py-2 pl-6 font-normal sm:table-cell">Share</th>
              <th className="py-2 pr-2 pl-6 font-normal">Tokens</th>
            </tr>
          </thead>
          <tbody>
            {groups.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-6 text-center text-muted-foreground">
                  No zm sessions with tokens in this window.
                </td>
              </tr>
            ) : (
              groups.slice(0, MAX_ROWS).map((group) => (
                <tr
                  key={group.label}
                  className="border-b border-border/50 text-right whitespace-nowrap text-muted-foreground tabular-nums"
                >
                  <td className="py-2.5 pl-2 text-left whitespace-normal text-foreground">
                    {group.label}
                    <div aria-hidden className="mt-1.5 h-0.5 max-w-48">
                      <div
                        className="h-full rounded-full bg-primary/70"
                        style={{ width: `max(0.5rem, ${(group.tokens / peak) * 100}%)` }}
                      />
                    </div>
                  </td>
                  <td className="py-2.5 pl-6 text-xs">
                    {dimension === "account" ? (
                      <AccountLimitCell limit={limits.get(group.label)} />
                    ) : (
                      <EstimatedShareCell shares={estimatedLimitShares(group, totals, limits)} />
                    )}
                  </td>
                  <td className="hidden py-2.5 pl-6 sm:table-cell">{group.sessions}</td>
                  <td className="hidden py-2.5 pl-6 sm:table-cell">
                    {formatPercent(total > 0 ? group.tokens / total : 0)}
                  </td>
                  <td className="py-2.5 pr-2 pl-6 text-foreground">{formatTokens(group.tokens)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      )}

      {usage.data !== null ? (
        <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
          <li>
            Counts sessions zm knows, on every machine. Sessions zm never saw are only in the totals
            above.
          </li>
          {dimension === "account" ? null : (
            <li>Limit share is estimated from token share; hover a figure for how.</li>
          )}
          {sessionTotals ? (
            <li>Other machines count each session's whole total, as zm recorded it.</li>
          ) : null}
          {withoutTokens > 0 ? (
            <li>
              {withoutTokens} sessions on other machines have no token total yet, so they are left
              out.
            </li>
          ) : null}
          {fromLog ? (
            <li>
              Where zm did not record the Claude account at spawn, the account is the one cswap had
              switched to when the session started.
            </li>
          ) : null}
        </ul>
      ) : null}
    </section>
  );
}

const pct = (value: number | undefined) => (value === undefined ? "–" : `${Math.round(value)}%`);

function AccountLimitCell(props: { readonly limit: AccountLimit | undefined }) {
  if (props.limit === undefined) return <span>–</span>;
  return (
    <span>
      5h {pct(props.limit.fiveHourPct)} · 7d {pct(props.limit.sevenDayPct)}
    </span>
  );
}

function EstimatedShareCell(props: { readonly shares: readonly EstimatedLimitShare[] }) {
  const [first, ...rest] = props.shares;
  if (first === undefined) return <span>–</span>;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="cursor-help underline decoration-dotted underline-offset-2">
            ≈ 7d {pct(first.sevenDayPct)} of {first.account}
            {rest.length > 0 ? ` +${rest.length}` : ""}
          </span>
        }
      />
      <TooltipPopup>
        <p className="mb-1">{ESTIMATE_NOTE}</p>
        {props.shares.map((share) => (
          <p key={share.account} className="tabular-nums">
            {share.account}: 5h {pct(share.fiveHourPct)} · 7d {pct(share.sevenDayPct)}
          </p>
        ))}
      </TooltipPopup>
    </Tooltip>
  );
}
