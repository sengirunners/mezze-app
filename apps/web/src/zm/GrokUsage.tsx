import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";

import { serverEnvironment } from "~/state/server";

import { UsageMeter } from "./UsageMeter";

/** Grok Build logins that report usage. Its driver id is still `cursor`. */
export function useGrokUsage(environmentId: EnvironmentId) {
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? [];
  return providers.flatMap((provider) => {
    if (provider.driver !== "cursor" || !provider.enabled) return [];
    const reported = (provider.usageLimits?.windows ?? []).flatMap((window) =>
      window.usedPercent === undefined ? [] : [{ ...window, usedPercent: window.usedPercent }],
    );
    // "Overall" averages the separate allowances, so it can look fine while one is spent.
    const pools = reported.filter((window) => window.id !== "totalPercentUsed");
    const windows = pools.length > 0 ? pools : reported;
    if (windows.length === 0) return [];
    return [
      {
        id: provider.instanceId,
        name: provider.auth.email ?? provider.displayName ?? "Grok Build",
        meters: windows.map((window) => ({
          id: window.id,
          label:
            windows.length === 1 && window.windowDurationMins
              ? `${Math.round(window.windowDurationMins / 1440)}d`
              : window.label,
          window: {
            pct: window.usedPercent,
            ...(window.resetsAt ? { resetsAt: window.resetsAt } : {}),
          },
        })),
      },
    ];
  });
}

export function GrokUsageSection(props: { accounts: ReturnType<typeof useGrokUsage> }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="px-2 pb-1 font-medium text-sm">Grok accounts</p>
      <ul className="flex flex-col gap-0.5" aria-label="Grok accounts">
        {props.accounts.map((account) => (
          <li key={account.id} className="flex flex-col gap-0.5 px-2 py-1">
            <span className="truncate text-sm">{account.name}</span>
            <span className="flex gap-3">
              {account.meters.map((meter) => (
                <UsageMeter key={meter.id} label={meter.label} window={meter.window} />
              ))}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
