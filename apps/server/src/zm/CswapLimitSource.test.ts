import { CswapRawList } from "@t3tools/zm-client/schema";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "@effect/vitest";

import { cswapLimitSnapshot } from "./CswapLimitSource.ts";

const raw = Schema.decodeSync(Schema.fromJsonString(CswapRawList))(
  JSON.stringify({
    schemaVersion: 1,
    accounts: [
      {
        number: 1,
        email: "work@example.com",
        alias: "work",
        active: false,
        usageStatus: "ok",
        usageFetchedAt: "2026-11-05T05:18:40Z",
        usage: {
          fiveHour: { pct: 0.0, resetsAt: null, countdown: "" },
          sevenDay: { pct: 98.0, resetsAt: "2026-11-06T13:59:59.591683+00:00" },
          scoped: [{ pct: 56.0, name: "Fable" }],
        },
      },
      {
        number: 2,
        email: "personal@example.com",
        active: true,
        disabled: true,
        usageStatus: "relogin_required",
        usage: null,
      },
    ],
  }),
);

describe("cswapLimitSnapshot", () => {
  it("maps cswap's real 5h/7d use onto Claude limit windows, and flags logins without usage", () => {
    const snapshot = cswapLimitSnapshot(raw, "2026-11-05T06:00:00.000Z");
    expect(snapshot.kind).toBe("cswap");
    expect(snapshot.accounts).toEqual([
      {
        id: "1",
        driver: "claudeAgent",
        email: "work@example.com",
        plan: "work",
        usageLimits: {
          checkedAt: "2026-11-05T05:18:40.000Z",
          windows: [
            {
              id: "five-hour",
              kind: "session",
              label: "5 hours",
              usedPercent: 0,
              windowDurationMins: 300,
            },
            {
              id: "seven-day",
              kind: "weekly",
              label: "7 days",
              usedPercent: 98,
              windowDurationMins: 10_080,
              resetsAt: "2026-11-06T13:59:59.591Z",
            },
          ],
        },
      },
      {
        id: "2",
        driver: "claudeAgent",
        email: "personal@example.com",
        usageLimits: {
          checkedAt: "2026-11-05T06:00:00.000Z",
          windows: [],
          unavailable: { reason: "probeFailed", message: "cswap: relogin_required" },
        },
      },
    ]);
  });
});
