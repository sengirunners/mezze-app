import {
  ProviderDriverKind,
  UsageLimitSourceId,
  type ServerProviderUsageWindow,
  type UsageLimitSourceAccount,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts";
import { CswapRawList } from "@t3tools/zm-client/schema";
import { cswapBinary, runZmJson } from "@t3tools/zm-client/server";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

const SOURCE_ID = UsageLimitSourceId.make("cswap");
const CLAUDE = ProviderDriverKind.make("claudeAgent");

type CswapRawAccount = CswapRawList["accounts"][number];

const isoOrUndefined = (value: string | null | undefined) => {
  if (!value) return undefined;
  const parsed = DateTime.make(value);
  return Option.isSome(parsed) ? DateTime.formatIso(parsed.value) : undefined;
};

const usageWindow = (
  id: string,
  kind: ServerProviderUsageWindow["kind"],
  label: string,
  windowDurationMins: number,
  window: { readonly pct: number; readonly resetsAt?: string | null | undefined } | undefined,
): ServerProviderUsageWindow[] => {
  if (window === undefined) return [];
  const resetsAt = isoOrUndefined(window.resetsAt);
  return [
    {
      id,
      kind,
      label,
      usedPercent: Math.min(100, Math.max(0, window.pct)),
      windowDurationMins,
      ...(resetsAt ? { resetsAt } : {}),
    },
  ];
};

const account = (row: CswapRawAccount, checkedAt: string): UsageLimitSourceAccount => {
  const windows = [
    ...usageWindow("five-hour", "session", "5 hours", 300, row.usage?.fiveHour),
    ...usageWindow("seven-day", "weekly", "7 days", 10_080, row.usage?.sevenDay),
  ];
  return {
    id: String(row.number),
    driver: CLAUDE,
    ...(row.email.trim() ? { email: row.email.trim() } : {}),
    ...(row.alias?.trim() ? { plan: row.alias.trim() } : {}),
    usageLimits: {
      checkedAt: isoOrUndefined(row.usageFetchedAt) ?? checkedAt,
      windows,
      ...(row.usageStatus === "ok" && windows.length > 0
        ? {}
        : {
            unavailable: {
              reason: "probeFailed" as const,
              message: `cswap: ${row.usageStatus === "ok" ? "no usage yet" : row.usageStatus}`,
            },
          }),
    },
  };
};

/** `cswap list --json` as a usage limit source: every Claude login cswap holds, with its real 5h/7d use. */
export function cswapLimitSnapshot(raw: CswapRawList, checkedAt: string): UsageLimitSourceSnapshot {
  return {
    id: SOURCE_ID,
    kind: "cswap",
    label: "cswap",
    checkedAt,
    accounts: raw.accounts.map((row) => account(row, checkedAt)),
  };
}

/** Null when cswap is not installed, so machines without it show no source at all. */
export const readCswapLimitSource = Effect.fn("zm.readCswapLimitSource")(function* () {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const result = yield* runZmJson(["list", "--json"], CswapRawList, cswapBinary()).pipe(
    Effect.result,
  );
  if (result._tag === "Success") return cswapLimitSnapshot(result.success, checkedAt);
  if (result.failure.reason === "not_installed") return null;
  const snapshot: UsageLimitSourceSnapshot = {
    id: SOURCE_ID,
    kind: "cswap",
    label: "cswap",
    checkedAt,
    accounts: [],
    error: result.failure.message,
  };
  return snapshot;
});
