// Fake desk data for the preview route and the component tests: no zm needed.
import type {
  DeskAsk,
  DeskBlock,
  DeskJob,
  SeriesPoint,
  SharedRun,
} from "@t3tools/zm-client/deskBlocks";

export const DESK_FIXTURE_NOW = Date.parse("2026-11-18T12:00:00Z");

const DAY_MS = 86_400_000;
const daysAgo = (days: number, hour = 9) =>
  new Date(DESK_FIXTURE_NOW - days * DAY_MS + (hour - 12) * 3_600_000).toISOString();

/** One reading a day at 06:00, the last `endDaysAgo` days back. */
const series = (values: ReadonlyArray<number>, endDaysAgo = 0): ReadonlyArray<SeriesPoint> =>
  values.map((v, index) => ({ t: daysAgo(values.length - 1 - index + endDaysAgo, 6), v }));

const run = (
  id: string,
  daysBack: number,
  status: SharedRun["status"],
  extra: Partial<SharedRun> = {},
): SharedRun => ({
  id,
  trigger: "scheduled",
  status,
  started_at: daysAgo(daysBack, 6),
  ended_at: new Date(Date.parse(daysAgo(daysBack, 6)) + 94_000).toISOString(),
  ...extra,
});

const RANK: DeskBlock = {
  type: "stat",
  title: "Answer-engine rank",
  as_of: daysAgo(0, 6),
  order: 1,
  fresh_for: "36h",
  value: 7,
  unit: "of 20",
  target: 5,
  points: series([14, 13, 13, 11, 10, 9, 9, 8, 8, 7]),
};

const CLICKS: DeskBlock = {
  type: "series",
  title: "Paid clicks a day",
  as_of: daysAgo(0, 7),
  order: 2,
  unit: "clicks",
  points: series([212, 240, 198, 260, 281, 255, 290, 310, 296, 322, 301, 340, 355, 349]),
};

const SPEND: DeskBlock = {
  type: "series",
  title: "Ad spend a day",
  as_of: daysAgo(0, 7),
  order: 3,
  unit: "USD",
  chart: "bar",
  points: series([41, 44, 39, 52, 48, 47, 55]),
};

const PAGES: DeskBlock = {
  type: "table",
  title: "Pages that moved up",
  as_of: daysAgo(0, 7),
  order: 4,
  columns: ["Page", "Query", "Rank", "Change"],
  rows: [
    ["/rooms/walk-in-clinic", "walk-in clinic software", 4, 3],
    ["/pricing", "clinic scheduling price", 7, 2],
    ["/blog/no-show-rates", "reduce no-shows", 11, 6],
    ["/compare/qgenda", "qgenda alternative", 9, -1],
  ],
};

const FOUND: DeskBlock = {
  type: "text",
  title: "What we found",
  as_of: daysAgo(0, 7),
  order: 5,
  alert: { level: "warn", text: "One landing page lost its top-3 spot." },
  markdown:
    "Three pages moved **up** this week and one fell.\n\n- `/pricing` gained two places after the copy change.\n- `/compare/qgenda` slipped one; see the [audit notes](https://example.com/audit).\n\nNext: re-check Friday.",
};

const VIDEOS: DeskBlock = {
  type: "items",
  title: "Nightly explainers",
  as_of: daysAgo(0, 2),
  order: 6,
  items: Array.from({ length: 8 }, (_, index) => ({
    title: `Daily briefing, day -${index}`,
    url: `https://example.com/briefing/${index}`,
    at: daysAgo(index, 2),
    kind: "video" as const,
    ...(index === 0 ? { note: "Fable planning, desk pages" } : {}),
  })),
};

const STALE: DeskBlock = {
  type: "stat",
  title: "Content published",
  as_of: daysAgo(3, 6),
  order: 7,
  fresh_for: "24h",
  value: 18,
  points: series([12, 13, 15, 15, 18], 3),
};

const PAYING: DeskBlock = {
  type: "stat",
  title: "Paying accounts",
  as_of: daysAgo(0, 6),
  order: 1,
  fresh_for: "36h",
  value: 44,
  target: 60,
  points: series([31, 33, 35, 36, 38, 40, 41, 44]),
};

const NEW_PER_WEEK: DeskBlock = {
  type: "stat",
  title: "New this week",
  as_of: daysAgo(0, 6),
  order: 2,
  value: 3,
  target: 5,
  points: series([5, 2, 4, 3]),
};

const COLLECTED: DeskBlock = {
  type: "stat",
  title: "Money collected this month",
  as_of: daysAgo(0, 6),
  order: 3,
  unit: "USD",
  value: 0,
};

const STATUS: DeskBlock = {
  type: "text",
  title: "Status",
  as_of: daysAgo(0, 6),
  order: 4,
  alert: { level: "warn", text: "Ad spend is $282 for 1 signup." },
  markdown: "Paying accounts are **44** of **60**. Watcher: Dana.",
};

export const DESK_FIXTURE_JOBS: ReadonlyArray<DeskJob> = [
  {
    id: "desk-summary",
    name: "sengi-marketing-summary",
    title: "Marketing desk summary",
    header: true,
    owner: "Dana",
    home: "office-mac",
    health: "healthy",
    failureReason: null,
    sharing: { state: "on" },
    runs: [run("s2", 0, "succeeded", { result: "Summary posted." }), run("s1", 1, "succeeded")],
    unreadableRuns: 0,
    lastRunAt: null,
    blocks: { paying: PAYING, new: NEW_PER_WEEK, collected: COLLECTED, status: STATUS },
  },
  {
    id: "answer-rank",
    name: "sengi-answer-rank",
    title: "Where we rank in answer engines",
    header: false,
    owner: "Dana",
    home: "office-mac",
    health: "healthy",
    failureReason: null,
    sharing: { state: "on" },
    runs: [
      run("r10", 0, "succeeded", {
        result: "Rank 7 of 20, up from 8.",
        url: "https://example.com/out/10",
        outcome: "acted",
        engine: "claude-sonnet-5-5",
      }),
      run("r9", 1, "succeeded", { result: "Rank 8 of 20, no change.", outcome: "noop" }),
      run("r8", 2, "skipped", { result: "Already ran today." }),
      run("r7", 3, "succeeded", {
        result: "Rank 9 of 20, up from 10.",
        url: "https://example.com/out/7",
      }),
    ],
    unreadableRuns: 0,
    lastRunAt: null,
    blocks: { rank: RANK, found: FOUND, pages: PAGES },
  },
  {
    id: "ads-tuner",
    name: "sengi-ads-tuner",
    title: "Ad bid tuner",
    header: false,
    owner: "Sam",
    home: "studio-mini",
    health: "degraded",
    failureReason: "The ad account login expired, so no bids were changed.",
    sharing: { state: "on" },
    runs: [
      run("a5", 0, "failed", { reason: "The ad account login expired, so no bids were changed." }),
      run("a4", 1, "failed"),
      run("a3", 2, "succeeded", { result: "Lowered 3 bids, raised 1.", outcome: "acted" }),
      run("a2", 3, "succeeded", { result: "No change.", outcome: "noop" }),
      run("a1", 4, "lost"),
    ],
    unreadableRuns: 0,
    lastRunAt: null,
    blocks: { clicks: CLICKS, spend: SPEND },
  },
  {
    id: "content-digest",
    name: "sengi-content-digest",
    title: "Weekly content digest",
    header: false,
    owner: "Sam",
    home: "studio-mini",
    health: "healthy",
    failureReason: null,
    sharing: { state: "on" },
    runs: [
      run("c2", 0, "succeeded", { result: "Published 2 posts." }),
      run("c1", 3, "succeeded", { result: "Published 1 post." }),
    ],
    unreadableRuns: 0,
    lastRunAt: null,
    blocks: { published: STALE },
  },
  {
    id: "explainer",
    name: "nightly-explainer",
    title: null,
    header: false,
    owner: "Dana",
    home: "office-mac",
    health: "paused",
    failureReason: null,
    sharing: { state: "on" },
    runs: [
      run("e1", 1, "succeeded", {
        result: "Rendered a 94 s video.",
        url: "https://example.com/briefing/0",
      }),
    ],
    unreadableRuns: 0,
    lastRunAt: null,
    blocks: { videos: VIDEOS },
  },
  {
    // Healthy only means its settings loaded: nothing is recorded, so it sits in its own fold.
    id: "signup-webhook",
    name: "signup-webhook",
    title: "Welcome email on signup",
    header: false,
    owner: "Sam",
    home: "studio-mini",
    health: "healthy",
    failureReason: null,
    sharing: { state: "on" },
    runs: [],
    unreadableRuns: 0,
    lastRunAt: null,
    blocks: {},
  },
  {
    id: "quarterly-report",
    name: "quarterly-report",
    title: "Quarterly report",
    header: false,
    owner: "Dana",
    home: "office-mac",
    health: "healthy",
    failureReason: null,
    sharing: { state: "on" },
    runs: [],
    unreadableRuns: 0,
    lastRunAt: null,
    blocks: {},
  },
  {
    id: "receipts",
    name: "receipts-sync",
    title: null,
    header: false,
    owner: "Dana",
    home: "office-mac",
    health: "healthy",
    failureReason: null,
    sharing: { state: "off", by: "Dana", at: daysAgo(1, 10) },
    runs: [],
    unreadableRuns: 0,
    lastRunAt: null,
    blocks: {},
  },
];

export const DESK_FIXTURE_ASKS: ReadonlyArray<DeskAsk> = [
  {
    id: "01JASK0000000000000000A",
    jobId: "ads-tuner",
    title: "Raise the daily ad budget to $60?",
  },
];
