import type { CswapAccount, CswapAccountList, CswapRawList } from "./schema.ts";

const usageWindow = (
  window: { readonly pct: number; readonly resetsAt?: string | null } | undefined,
) =>
  window === undefined
    ? undefined
    : { pct: window.pct, ...(window.resetsAt ? { resetsAt: window.resetsAt } : {}) };

/** The wire form of `cswap list --json`: no nulls, no org or freshness fields the UI skips. */
export function cswapAccounts(raw: CswapRawList): CswapAccountList {
  return {
    accounts: raw.accounts.map((row) => {
      const fiveHour = usageWindow(row.usage?.fiveHour);
      const sevenDay = usageWindow(row.usage?.sevenDay);
      const account: CswapAccount = {
        number: row.number,
        email: row.email,
        active: row.active,
        disabled: row.disabled === true,
        usageStatus: row.usageStatus,
        ...(row.alias ? { alias: row.alias } : {}),
        ...(fiveHour ? { fiveHour } : {}),
        ...(sevenDay ? { sevenDay } : {}),
      };
      return account;
    }),
  };
}
