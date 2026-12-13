import { assert, describe, it } from "@effect/vitest";

import casesFile from "../contract/desk-blocks.cases.json" with { type: "json" };

import {
  type DeskBlock,
  type DeskJob,
  type SeriesBlock,
  type StatBlock,
  deskNeeds,
  freshForMs,
  isRfc3339,
  isStale,
  jobsSummary,
  layoutBlocks,
  itemKey,
  newestItems,
  plotSeries,
  statChange,
  validateBlock,
  validateFeedPost,
  validateRun,
  validateRunsPost,
} from "./deskBlocks.ts";

interface Case {
  readonly name: string;
  readonly validate: "block" | "feed" | "run" | "runs";
  readonly input: unknown;
  readonly ok: boolean;
  readonly code?: string;
  readonly path?: string;
}

// The marker forms are described in the file's `about`; zm's Go test expands them the same way.
const expand = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(expand);
  if (typeof value !== "object" || value === null) return value;
  const record = value as Record<string, unknown>;
  if (typeof record.$repeat === "string") {
    return `${record.prefix ?? ""}${record.$repeat.repeat(record.times as number)}`;
  }
  if (typeof record.$points === "number") {
    return Array.from({ length: record.$points }, (_, index) => ({
      t: `2026-11-01T${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}:00Z`,
      v: index,
    }));
  }
  return Object.fromEntries(Object.entries(record).map(([key, entry]) => [key, expand(entry)]));
};

const { cases } = casesFile as { readonly cases: ReadonlyArray<Case> };

const validators = {
  block: validateBlock,
  feed: validateFeedPost,
  run: validateRun,
  runs: validateRunsPost,
};

describe("the shared desk-block cases", () => {
  it("have unique names", () => {
    assert.strictEqual(new Set(cases.map((entry) => entry.name)).size, cases.length);
  });

  it.each(cases)("$name", (entry) => {
    const result = validators[entry.validate](expand(entry.input));
    assert.strictEqual(result.ok, entry.ok);
    if (!result.ok) {
      assert.strictEqual(result.code, entry.code);
      assert.strictEqual(result.path, entry.path);
    }
  });
});

describe("time and duration syntax", () => {
  it("reads RFC 3339 with real dates only", () => {
    assert.isTrue(isRfc3339("2028-02-29T23:59:59Z"));
    assert.isFalse(isRfc3339("2026-02-29T00:00:00Z"));
    assert.isFalse(isRfc3339("2026-11-18T24:00:00Z"));
    assert.isFalse(isRfc3339("2026-11-18 04:00:00Z"));
  });

  it("turns fresh_for into milliseconds", () => {
    assert.strictEqual(freshForMs("90m"), 5_400_000);
    assert.strictEqual(freshForMs("2d"), 172_800_000);
    assert.isNull(freshForMs("1w"));
    assert.isNull(freshForMs("1000000s"));
  });
});

const NOW = Date.parse("2026-11-18T12:00:00Z");
const base = { title: "T", as_of: "2026-11-18T04:00:00Z" } as const;
const text = (extra: Partial<DeskBlock> = {}): DeskBlock =>
  ({ ...base, type: "text", markdown: "x", ...extra }) as DeskBlock;

describe("layout", () => {
  it("is stale only past as_of plus fresh_for", () => {
    assert.isFalse(isStale(text(), NOW));
    assert.isFalse(isStale(text({ fresh_for: "9h" }), NOW));
    assert.isTrue(isStale(text({ fresh_for: "7h" }), NOW));
  });

  it("orders blocks by order, then key, with unordered last", () => {
    const keys = layoutBlocks(
      { b: text(), a: text(), z: text({ order: 1 }), y: text({ order: -1 }) },
      NOW,
    ).map((entry) => entry.key);
    assert.deepStrictEqual(keys, ["y", "z", "a", "b"]);
  });

  it("reports a stat's change since the last reading", () => {
    const stat = (
      value: number,
      asOf: string,
      history: ReadonlyArray<[string, number]>,
    ): StatBlock => ({
      ...base,
      as_of: asOf,
      type: "stat",
      value,
      points: history.map(([t, v]) => ({ t, v })),
    });
    const A = "2026-11-17T00:00:00Z";
    const B = "2026-11-18T00:00:00Z";
    const C = "2026-11-19T00:00:00Z";
    // The last point is stamped with as_of: it is the value, so compare with the one before.
    assert.strictEqual(
      statChange(
        stat(12, C, [
          [A, 8],
          [B, 10],
          [C, 12],
        ]),
      ),
      2,
    );
    // A history that lags (its last point is older than as_of) is compared with directly.
    assert.strictEqual(
      statChange(
        stat(5, C, [
          [A, 3],
          [B, 5],
        ]),
      ),
      0,
    );
    assert.isNull(statChange(stat(12, C, [])));
    assert.isNull(statChange(stat(12, C, [[C, 12]])));
  });

  it("lists items newest first, one per url", () => {
    const item = (url: string, at: string) => ({ title: url, url, at, kind: "link" as const });
    const shown = newestItems({
      ...base,
      type: "items",
      items: [
        item("https://a", "2026-11-01T00:00:00Z"),
        item("https://b", "2026-11-03T00:00:00Z"),
        item("https://a", "2026-11-02T00:00:00Z"),
      ],
    });
    assert.deepStrictEqual(
      shown.map((entry) => [entry.url, entry.at]),
      [
        ["https://b", "2026-11-03T00:00:00Z"],
        ["https://a", "2026-11-02T00:00:00Z"],
      ],
    );
  });

  it("keeps items by their own key; with none, one per link", () => {
    const item = (title: string, at: string, key?: string) => ({
      title,
      url: "https://www.youtube.com/watch",
      at,
      kind: "video" as const,
      ...(key === undefined ? {} : { key }),
    });
    const shown = newestItems({
      ...base,
      type: "items",
      items: [
        item("Part 1", "2026-11-01T00:00:00Z", "v1"),
        item("Part 1", "2026-11-02T00:00:00Z", "v2"),
        item("Part 1", "2026-11-03T00:00:00Z", "v1"),
        item("Build running", "2026-11-04T00:00:00Z"),
        item("Build failed", "2026-11-05T00:00:00Z"),
      ],
    });
    assert.deepStrictEqual(
      shown.map((entry) => [entry.title, entry.at]),
      [
        ["Build failed", "2026-11-05T00:00:00Z"],
        ["Part 1", "2026-11-03T00:00:00Z"],
        ["Part 1", "2026-11-02T00:00:00Z"],
      ],
    );
    assert.equal(new Set(shown.map(itemKey)).size, shown.length);
  });

  it("takes an optional item key of one line, and no other extra field", () => {
    const item = {
      title: "t",
      url: "https://a.example/x",
      at: "2026-11-01T00:00:00Z",
      kind: "link",
    };
    const check = (extra: Record<string, unknown>) =>
      validateBlock({ ...base, type: "items", items: [{ ...item, ...extra }] });
    assert.isTrue(check({ key: "abc" }).ok);
    assert.isFalse(check({ key: "a\nb" }).ok);
    assert.isFalse(check({ key: "k".repeat(49) }).ok);
    assert.isFalse(check({ id: "abc" }).ok);
  });

  it("scales points into the box, and centres a flat series", () => {
    const series = (values: ReadonlyArray<number>): SeriesBlock["points"] =>
      values.map((v, index) => ({ t: `2026-11-0${index + 1}T00:00:00Z`, v }));
    const box = { width: 102, height: 52 };
    assert.deepStrictEqual(plotSeries(series([0, 10]), box), [
      { x: 2, y: 50 },
      { x: 100, y: 2 },
    ]);
    assert.deepStrictEqual(plotSeries(series([5, 5]), box), [
      { x: 2, y: 26 },
      { x: 100, y: 26 },
    ]);
    assert.deepStrictEqual(plotSeries(series([5]), box), [{ x: 51, y: 26 }]);
    // Values near the float limit do not overflow the span.
    const huge = plotSeries(series([-1.7e308, 1.7e308]), box);
    assert.deepStrictEqual(huge, [
      { x: 2, y: 50 },
      { x: 100, y: 2 },
    ]);
  });
});

const run = (id: string, status: "succeeded" | "failed" = "succeeded") =>
  ({
    id,
    trigger: "scheduled",
    status,
    started_at: "2026-11-18T04:00:00Z",
    ended_at: "2026-11-18T04:01:00Z",
  }) as const;

const job = (id: string, extra: Partial<DeskJob> = {}): DeskJob => ({
  id,
  name: id,
  title: null,
  header: false,
  owner: "Sam",
  home: "studio",
  health: "healthy",
  failureReason: null,
  sharing: { state: "on" },
  runs: [run("r1")],
  unreadableRuns: 0,
  lastRunAt: null,
  blocks: {},
  ...extra,
});

describe("what needs you", () => {
  it("lists failing and paused jobs, asks, alerts and stale blocks, and nothing else", () => {
    const needs = deskNeeds(
      [
        job("healthy"),
        job("broken", { health: "degraded", failureReason: "The login expired." }),
        job("mute", { health: "degraded" }),
        job("held", { health: "paused" }),
        job("asking"),
        job("blocks", {
          blocks: {
            warn: text({ title: "Rank", alert: { level: "act", text: "Dropped 4", ask: "A1" } }),
            old: text({ title: "Clicks", fresh_for: "1h" }),
            fine: text(),
          },
        }),
      ],
      [{ id: "A2", jobId: "asking", title: "Approve the ad budget?" }],
      NOW,
    );
    assert.deepStrictEqual(
      needs.map((need) => [need.kind, need.jobName, need.text, need.askId]),
      [
        ["failing", "broken", "The login expired.", undefined],
        ["failing", "mute", "Failing, reason not available", undefined],
        ["paused", "held", "Paused", undefined],
        ["ask", "asking", "Approve the ad budget?", "A2"],
        ["stale", "blocks", "Clicks is out of date", undefined],
        ["alert", "blocks", "Rank: Dropped 4", "A1"],
      ],
    );
  });

  it("shows nothing a job shared once its sharing is off", () => {
    const needs = deskNeeds(
      [
        job("hidden", {
          health: "degraded",
          failureReason: "Secret reason.",
          sharing: { state: "off", by: "Dana", at: "x" },
          blocks: { warn: text({ alert: { level: "act", text: "Secret" } }) },
        }),
      ],
      [],
      NOW,
    );
    assert.deepStrictEqual(
      needs.map((need) => need.text),
      ["Failing, reason not available"],
    );
  });

  it("sums the jobs in one line", () => {
    assert.strictEqual(
      jobsSummary([job("a"), job("b", { sharing: { state: "off", by: "Dana", at: "x" } })]),
      "2 jobs, all healthy; 1 not shared",
    );
    assert.strictEqual(jobsSummary([job("a", { health: "paused" })]), "1 job, 1 not healthy");
  });

  it("does not call a job with no run recorded healthy, and the counts add up", () => {
    const ran = job("ran");
    const noRun = (id: string, extra: Partial<DeskJob> = {}) => job(id, { runs: [], ...extra });
    assert.strictEqual(jobsSummary([ran, noRun("a")]), "2 jobs, 1 no run recorded");
    assert.strictEqual(jobsSummary([noRun("a"), noRun("b")]), "2 jobs, 2 no run recorded");
    assert.strictEqual(
      jobsSummary([ran, noRun("a"), noRun("b", { health: "degraded" })]),
      "3 jobs, 1 not healthy, 1 no run recorded",
    );
    // A run in its machine's health post, or a job that is not shared, is not "no run recorded".
    assert.strictEqual(
      jobsSummary([noRun("a", { lastRunAt: "2026-11-17T09:00:00Z" })]),
      "1 job, all healthy",
    );
    assert.strictEqual(
      jobsSummary([noRun("a", { sharing: { state: "off", by: "Dana", at: "x" } })]),
      "1 job, all healthy; 1 not shared",
    );
  });

  it("does not call a healthy job with a failed or unreadable run all healthy", () => {
    const failed = job("f", { runs: [run("r2", "failed")] });
    assert.strictEqual(
      jobsSummary([job("a"), failed]),
      "2 jobs, 1 with a failed or unreadable run",
    );
    assert.strictEqual(
      jobsSummary([job("a", { unreadableRuns: 1 })]),
      "1 job, 1 with a failed or unreadable run",
    );
  });

  it("raises no need for a job with no run recorded", () => {
    assert.deepStrictEqual(deskNeeds([job("a", { runs: [] })], [], NOW), []);
  });
});
