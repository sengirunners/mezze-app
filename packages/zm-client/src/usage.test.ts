import { describe, expect, it } from "vite-plus/test";

import {
  accountTotals,
  aggregateUsage,
  attributeSession,
  estimatedLimitShares,
  groupUsage,
  parseCswapLog,
  parseAliasList,
  personAliases,
  personName,
  sessionUsages,
  type SessionUsage,
  type ZmUsageRow,
  type ZmUsageSession,
} from "./usage.ts";

const session = (overrides: Partial<ZmUsageSession> = {}): ZmUsageSession => ({
  id: "a1",
  machine: "ivos-macbook-pro",
  agent: "claude",
  state: "ended",
  started: "2026-11-04T10:00:00Z",
  updated: "2026-11-04T11:00:00Z",
  who: { kind: "human", name: "ivo" },
  ...overrides,
});

const switches = [
  { atMs: Date.parse("2026-11-04T08:00:00Z"), account: "dev@example.com" },
  { atMs: Date.parse("2026-11-04T12:00:00Z"), account: "ivo@example.com" },
];

describe("personName", () => {
  it("names a zm identity, an owner Mac and a group mailbox as the same person", () => {
    expect(["ivo", "ivo-mac", "ivo-group", "Ivo"].map((raw) => personName(raw))).toEqual([
      "Ivo",
      "Ivo",
      "Ivo",
      "Ivo",
    ]);
    expect(["bea", "bea-mac/d616e600", "vida"].map((raw) => personName(raw))).toEqual([
      "Bea",
      "Bea",
      "Vida",
    ]);
  });

  it("folds in the other names zm lists for a person, with or without a machine suffix", () => {
    const aliases = personAliases([
      { name: "ivo", names: ["ivo", "ivo-login"] },
      { name: "bea", aliases: ["Bea-Work"] },
    ]);
    expect(
      ["ivo-login", "ivo-login-mac", "bea-work", "vida"].map((raw) => personName(raw, aliases)),
    ).toEqual(["Ivo", "Ivo", "Bea", "Vida"]);
    expect(personName("ivo-box", parseAliasList(" Ivo-Box = ivo ,junk,=x,y="))).toBe("Ivo");
  });
});

describe("attributeSession", () => {
  it.each([
    {
      name: "an interactive session: its who, its bead, the account cswap had switched to",
      session: session({ work: "bd:zm-eakh.16.11" }),
      expected: {
        person: "Ivo",
        jobKind: "interactive",
        job: "zm-eakh.16.11",
        account: "dev@example.com",
        accountSource: "cswapLog",
      },
    },
    {
      name: "a farm task whose dispatcher zm did not record: the box is not a person",
      session: session({
        machine: "dev-03",
        who: { kind: "human", name: "dev-03" },
        title: "farm harbor-d5t41.68.3.3 task 12494",
        agent: "codex",
      }),
      expected: {
        person: "Farm (owner not recorded)",
        jobKind: "farm",
        job: "harbor-d5t41.68.3.3",
        accountSource: "none",
      },
    },
    {
      name: "recorded fields win: the dispatcher's owner Mac, the job kind and the account at spawn",
      session: session({
        machine: "dev-02",
        who: { kind: "human", name: "dev-02" },
        title: "farm harbor-x task 1",
        for: "bea-mac",
        account: "developers@example.com",
      }),
      expected: {
        person: "Bea",
        jobKind: "farm",
        job: "harbor-x",
        account: "developers@example.com",
        accountSource: "recorded",
      },
    },
    {
      name: "a timer job names itself",
      session: session({
        job_kind: "timer",
        name: "nightly-backup",
        started: "2026-11-04T13:00:00Z",
      }),
      expected: {
        person: "Ivo",
        jobKind: "timer",
        job: "nightly-backup",
        account: "ivo@example.com",
        accountSource: "cswapLog",
      },
    },
    {
      name: "an unknown recorded job kind falls back to what the session shows",
      session: session({ job_kind: "someday", started: "2026-11-04T07:00:00Z" }),
      expected: { person: "Ivo", jobKind: "interactive", accountSource: "none" },
    },
  ])("$name", ({ session, expected }) => {
    expect(attributeSession(session, { cswapSwitches: switches })).toEqual(expected);
  });

  it("a standing-task run is the task's job, and its owner's when recorded", () => {
    expect(
      attributeSession(session({ who: { kind: "human", name: "ivo" } }), {
        standing: { taskTitle: "Lane supervisor", owner: "bea" },
        cswapSwitches: [],
      }),
    ).toEqual({
      person: "Bea",
      jobKind: "standing",
      job: "Lane supervisor",
      accountSource: "none",
    });
  });
});

describe("parseCswapLog", () => {
  it("reads switches in time order and names accounts from their adds", () => {
    const log = [
      "2026-10-30 08:47:55,891 - INFO - Added account 1: developers@example.com (org: x)",
      "2026-11-04 21:40:45,901 - INFO - Switched from account 1 to 5",
      "2026-11-04 11:18:35,474 - INFO - Switched from account 2 to 1",
      "2026-11-05 12:05:22,098 - WARNING - Usage fetch failed for account 5: http-429",
      "not a log line",
    ].join("\n");
    const parsed = parseCswapLog(log);
    expect(parsed.switches.map((entry) => entry.number)).toEqual([1, 5]);
    expect(parsed.switches[0]!.atMs).toBe(Date.parse("2026-11-04T11:18:35.474"));
    expect([...parsed.emails]).toEqual([[1, "developers@example.com"]]);
  });
});

describe("aggregateUsage", () => {
  const NOW = Date.parse("2026-11-05T12:00:00Z");
  const window = {
    sinceDay: "2026-11-04",
    untilDay: "2026-11-05",
    dayOf: (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "UTC" }).format(ms),
    nowMs: NOW,
  };
  const tokens = (input: number, output = 0) => ({ input, cacheRead: 0, cacheWrite: 0, output });
  const usage = (
    overrides: Partial<ZmUsageSession>,
    records: SessionUsage["records"],
  ): SessionUsage => {
    const s = session(overrides);
    return { session: s, attribution: attributeSession(s, { cswapSwitches: [] }), records };
  };

  it("sums one row per person, job, machine, account and provider", () => {
    const result = aggregateUsage(
      [
        usage({ id: "a", work: "bd:b-1" }, [
          { timestampMs: Date.parse("2026-11-05T11:00:00Z"), totals: tokens(100, 10) },
          // Before the window and the 7-day limit window: not counted anywhere.
          { timestampMs: Date.parse("2026-10-20T11:00:00Z"), totals: tokens(5000) },
        ]),
        usage({ id: "b", work: "bd:b-1" }, [
          // Three days old: outside the window, inside the 7-day share.
          { timestampMs: Date.parse("2026-11-02T11:00:00Z"), totals: tokens(7) },
          { timestampMs: Date.parse("2026-11-04T09:00:00Z"), totals: tokens(50) },
        ]),
        usage({ id: "c", work: "bd:b-2" }, [
          { timestampMs: Date.parse("2026-11-04T09:00:00Z"), totals: tokens(1) },
        ]),
      ],
      window,
    );
    expect(result.sessionsWithoutTokens).toBe(0);
    expect(
      result.rows.map((row) => [row.job, row.tokens.input, row.sessions, row.last5h, row.last7d]),
    ).toEqual([
      ["b-1", 150, 2, 110, 167],
      ["b-2", 1, 1, 0, 1],
    ]);
  });

  it("counts a session from another machine by zm's recorded total while it was alive", () => {
    const remote = (id: string, started: string, ended: string, recorded = true) =>
      usage(
        {
          id,
          machine: "dev-01",
          started,
          ended,
          ...(recorded
            ? { tokens: { input: 40, cache_read: 30, cache_write: 20, output: 10 } }
            : {}),
        },
        null,
      );
    const result = aggregateUsage(
      [
        remote("in", "2026-11-03T22:00:00Z", "2026-11-04T02:00:00Z"),
        remote("before", "2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z"),
        remote("missing", "2026-11-05T09:00:00Z", "2026-11-05T10:00:00Z", false),
      ],
      window,
    );
    expect(result.rows).toEqual([
      expect.objectContaining({
        machine: "dev-01",
        tokens: { input: 40, cacheRead: 30, cacheWrite: 20, output: 10 },
        sessions: 1,
        sessionTotals: true,
        last5h: 0,
        last7d: 100,
      }),
    ]);
    expect(result.sessionsWithoutTokens).toBe(1);
  });
});

describe("sessionUsages", () => {
  it("joins transcript records by machine and id, since short ids repeat across machines", () => {
    const here = session({ id: "01a1ad34", agent: "codex", runtime_id: "01a1ad34-4120" });
    const farm = session({ id: "01a1ad34", agent: "codex", machine: "dev-03" });
    const records = [
      { timestampMs: 0, totals: { input: 1, cacheRead: 0, cacheWrite: 0, output: 0 } },
    ];
    const joined = sessionUsages([here, farm], {
      records: new Map([["ivos-macbook-pro/01a1ad34", records]]),
      standing: new Map([["01a1ad34-4120", { taskTitle: "Nightly triage" }]]),
      cswapSwitches: [],
    });
    expect(joined.map((usage) => [usage.records, usage.attribution.jobKind])).toEqual([
      [records, "standing"],
      [null, "interactive"],
    ]);
  });
});

describe("groupUsage and estimatedLimitShares", () => {
  const row = (overrides: Partial<ZmUsageRow>): ZmUsageRow => ({
    person: "Ivo",
    jobKind: "interactive",
    machine: "mac",
    accountSource: "recorded",
    provider: "claude",
    tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
    last5h: 0,
    last7d: 0,
    sessions: 1,
    sessionTotals: false,
    ...overrides,
  });
  const rows = [
    row({
      person: "Ivo",
      account: "a@x",
      tokens: { input: 60, cacheRead: 0, cacheWrite: 0, output: 0 },
      last5h: 10,
      last7d: 60,
    }),
    row({
      person: "Bea",
      account: "a@x",
      tokens: { input: 30, cacheRead: 0, cacheWrite: 0, output: 0 },
      last5h: 30,
      last7d: 30,
    }),
    row({
      person: "Bea",
      account: "b@x",
      tokens: { input: 10, cacheRead: 0, cacheWrite: 0, output: 0 },
      last5h: 0,
      last7d: 10,
    }),
    row({ person: "Bea", tokens: { input: 5, cacheRead: 0, cacheWrite: 0, output: 0 } }),
    row({
      person: "Bea",
      provider: "codex",
      tokens: { input: 4, cacheRead: 0, cacheWrite: 0, output: 0 },
    }),
  ];

  it("groups by a dimension, most tokens first, with unrecorded values named", () => {
    expect(groupUsage(rows, "person").map((g) => [g.label, g.tokens, g.sessions])).toEqual([
      ["Ivo", 60, 1],
      ["Bea", 49, 4],
    ]);
    expect(groupUsage(rows, "account").map((g) => g.label)).toEqual([
      "a@x",
      "b@x",
      "Claude account not recorded",
      "Codex",
    ]);
  });

  it("scales each account's real % by the group's token share of that account", () => {
    const bea = groupUsage(rows, "person").find((g) => g.label === "Bea")!;
    const limits = new Map([
      ["a@x", { fiveHourPct: 40, sevenDayPct: 90 }],
      ["b@x", { sevenDayPct: 20 }],
    ]);
    expect(estimatedLimitShares(bea, accountTotals(rows), limits)).toEqual([
      // 30 of a@x's 40 tokens in 5h, 30 of its 90 in 7d.
      { account: "a@x", fiveHourPct: 30, sevenDayPct: 30 },
      // All of b@x's 7d tokens; no 5h figure from cswap.
      { account: "b@x", sevenDayPct: 20 },
    ]);
  });
});
