import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  githubRepoOf,
  pointsFor,
  rankRepos,
  rankScopes,
  readRank,
  standingOf,
  weeksBetween,
  type RankRun,
  type RankStore,
  type ZmRankTally,
} from "./rank.ts";
import { ZmError } from "./schema.ts";

const utc = (iso: string) => DateTime.makeUnsafe(iso);

interface Pr {
  readonly number: number;
  readonly lines: number;
  readonly mergedAt: string;
  readonly author?: string;
  readonly bot?: boolean;
}

/** A fake `gh api graphql` over `prs`, answering GitHub's search like GitHub does. */
function fakeGh(prs: ReadonlyArray<Pr>, viewer = "octo") {
  const asked: string[] = [];
  const run: RankRun = (_bin, args) => {
    const q = args.find((arg) => arg.startsWith("q="))!.slice(2);
    const first = Number(args.find((arg) => arg.startsWith("first="))!.slice(6));
    const after = Number(args.find((arg) => arg.startsWith("after="))?.slice(6) ?? 0);
    asked.push(q);
    const range = /merged:(\S+)\.\.(\S+)/.exec(q);
    const matching = [...prs]
      .filter(
        (pr) =>
          !range ||
          (pr.mergedAt.slice(0, 10) >= range[1]! && pr.mergedAt.slice(0, 10) <= range[2]!),
      )
      .sort((a, b) => a.mergedAt.localeCompare(b.mergedAt));
    const window = matching.slice(0, 1_000).slice(after, after + first);
    return Effect.succeed(
      JSON.stringify({
        data: {
          viewer: { login: viewer },
          search: {
            issueCount: matching.length,
            pageInfo: {
              hasNextPage: after + first < Math.min(matching.length, 1_000),
              endCursor: String(after + first),
            },
            nodes: window.map((pr) => ({
              number: pr.number,
              title: `PR ${pr.number}`,
              additions: pr.lines,
              deletions: 0,
              createdAt: pr.mergedAt,
              mergedAt: pr.mergedAt,
              repository: { nameWithOwner: "acme/app" },
              author: {
                login: pr.author ?? viewer,
                __typename: pr.bot ? "Bot" : "User",
              },
            })),
          },
        },
      }),
    );
  };
  return { run, asked };
}

function memoryStore() {
  const files = new Map<string, Record<string, Record<string, ZmRankTally>>>();
  const store: RankStore = {
    load: (key) => Effect.succeed(files.get(key) ?? {}),
    save: (key, weeks) => Effect.sync(() => void files.set(key, { ...files.get(key), ...weeks })),
  };
  return { store, files };
}

describe("rank", () => {
  it("scores a PR 10 points plus one per 100 lines, capped at 2,000 lines", () => {
    assert.strictEqual(pointsFor(0, 0), 10);
    assert.strictEqual(pointsFor(150, 99), 12);
    assert.strictEqual(pointsFor(143_000, 900), 30);
  });

  it("splits many repos across searches that fit GitHub's query length", () => {
    const repos = Array.from({ length: 12 }, (_, i) => `an-organisation/repository-${i}`);
    const scopes = rankScopes(repos);
    assert.isAbove(scopes.length, 1);
    for (const scope of scopes)
      assert.isAtMost(`${scope} merged:2026-01-01..2026-01-07`.length, 256);
    assert.strictEqual(scopes.join(" ").match(/repo:/g)?.length, 12);
  });

  it("reads GitHub repos from https and ssh remotes only", () => {
    assert.strictEqual(
      githubRepoOf("https://github.com/example-org/t3code.git\n"),
      "example-org/t3code",
    );
    assert.strictEqual(githubRepoOf("git@github.com:example-org/harbor.git"), "example-org/harbor");
    assert.strictEqual(githubRepoOf("https://gitlab.com/acme/app.git"), undefined);
  });

  it("lists Monday-to-Sunday weeks through the current one", () => {
    const weeks = weeksBetween(utc("2026-11-04T10:00:00Z"), utc("2026-11-16T09:00:00Z"));
    assert.deepStrictEqual(
      weeks.map((week) => [week.key, DateTime.formatIsoDateUtc(week.to)]),
      [
        ["2026-11-02", "2026-11-08"],
        ["2026-11-09", "2026-11-15"],
        ["2026-11-16", "2026-11-22"],
      ],
    );
  });

  it("places you among those with points, ties sharing a place", () => {
    const tally = (points: number) => ({ prs: 1, additions: 0, deletions: 0, points });
    const byAuthor = { a: tally(50), b: tally(30), me: tally(30), c: tally(0) };
    assert.deepStrictEqual(standingOf(byAuthor, "me"), { place: 2, of: 3 });
    assert.deepStrictEqual(standingOf(byAuthor, "nobody"), { place: null, of: 3 });
  });

  it.effect("uses the zm project's repos, else the checkout's own origin", () =>
    Effect.gen(function* () {
      const run =
        (why: string): RankRun =>
        (bin, args) => {
          if (args[1] === "why") return Effect.succeed(why);
          if (args[1] === "ls")
            return Effect.succeed(
              JSON.stringify([
                { slug: "zm", remotes: ["github.com/acme/zm", "github.com/acme/hub"] },
                { slug: "zm-other", remotes: ["github.com/acme/other"] },
              ]),
            );
          if (bin === "git") return Effect.succeed("git@github.com:acme/solo.git\n");
          return Effect.fail(new ZmError({ reason: "command_failed", message: "no" }));
        };
      const bins = { zm: "zm", git: "git" };
      assert.deepStrictEqual(
        yield* rankRepos(run(JSON.stringify({ project: { slug: "zm" } })), bins, "/x"),
        ["acme/zm", "acme/hub"],
      );
      assert.deepStrictEqual(yield* rankRepos(run("{}"), bins, "/x"), ["acme/solo"]);
    }),
  );

  it.effect("ranks you against every human contributor, lifetime and by week", () =>
    Effect.gen(function* () {
      const prs: Pr[] = [
        { number: 1, lines: 0, mergedAt: "2026-11-03T12:00:00Z", author: "ana" },
        { number: 2, lines: 0, mergedAt: "2026-11-04T12:00:00Z", author: "ana" },
        { number: 3, lines: 500, mergedAt: "2026-11-05T12:00:00Z" },
        { number: 4, lines: 0, mergedAt: "2026-11-10T12:00:00Z", author: "bo" },
        { number: 5, lines: 900, mergedAt: "2026-11-16T08:00:00Z" },
        { number: 6, lines: 0, mergedAt: "2026-11-16T08:30:00Z", author: "dependabot", bot: true },
      ];
      const rank = yield* readRank(
        fakeGh(prs).run,
        "gh",
        ["acme/app"],
        memoryStore().store,
        utc("2026-11-16T09:00:00Z"),
      );
      assert.deepStrictEqual(rank.lifetime, { prs: 2, additions: 1_400, deletions: 0, points: 34 });
      assert.deepStrictEqual(rank.standing.lifetime, { place: 1, of: 3 });
      assert.deepStrictEqual(rank.week.points, 19);
      assert.deepStrictEqual(rank.standing.week, { place: 1, of: 1 });
      assert.deepStrictEqual(rank.standing.lastWeek, { place: null, of: 1 });
      assert.deepStrictEqual(
        rank.weeks.map((week) => [week.start, week.points]),
        [
          ["2026-11-02", 15],
          ["2026-11-09", 0],
          ["2026-11-16", 19],
        ],
      );
      assert.deepStrictEqual(
        rank.leaders.lifetime.map((leader) => leader.login),
        ["octo", "ana", "bo"],
      );
      assert.strictEqual(rank.latest?.number, 5);
    }),
  );

  it.effect("splits a week GitHub would cut off, and re-reads only the current week after", () =>
    Effect.gen(function* () {
      // 1,005 in one week: more than one search can answer, so the week is split.
      const prs: Pr[] = [
        ...Array.from({ length: 1_005 }, (_, i) => ({
          number: i + 1,
          lines: 0,
          mergedAt: `2026-11-0${(i % 7) + 2}T12:00:00Z`,
        })),
        { number: 2_001, lines: 0, mergedAt: "2026-11-16T08:00:00Z" },
      ];
      const { store, files } = memoryStore();
      const now = utc("2026-11-16T09:00:00Z");
      const gh = fakeGh(prs);
      const rank = yield* readRank(gh.run, "gh", ["acme/app"], store, now);
      assert.strictEqual(rank.lifetime.prs, 1_006);
      assert.isTrue(gh.asked.some((q) => q.includes("merged:2026-11-02..2026-11-05")));
      // Last week ended under a day ago: search may not have indexed its last merges yet.
      assert.deepStrictEqual(Object.keys(files.get("acme/app") ?? {}), ["2026-11-02"]);
      const again = fakeGh(prs);
      const second = yield* readRank(again.run, "gh", ["acme/app"], store, now);
      assert.strictEqual(second.lifetime.prs, 1_006);
      assert.isFalse(again.asked.some((q) => q.includes("merged:2026-11-02")));
    }),
  );
});
