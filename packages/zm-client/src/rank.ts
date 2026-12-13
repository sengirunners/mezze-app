import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { ProjectRemotes, projectRepos } from "./ci.ts";
import { ZmError } from "./schema.ts";

/** The rank the played skins show: merged PRs in a project's repos, yours against everyone's. */
export const ZmRankInput = Schema.Struct({
  /** The project checkout on screen; its zm project (or its own remote) names the repos. */
  cwd: Schema.String,
});
export type ZmRankInput = typeof ZmRankInput.Type;

const ZmRankTally = Schema.Struct({
  prs: Schema.Number,
  additions: Schema.Number,
  deletions: Schema.Number,
  points: Schema.Number,
});
export type ZmRankTally = typeof ZmRankTally.Type;

/** Where you place among the contributors with points; `place` is null with none of your own. */
const ZmRankStanding = Schema.Struct({ place: Schema.NullOr(Schema.Number), of: Schema.Number });

const ZmRankLeader = Schema.Struct({
  login: Schema.String,
  prs: Schema.Number,
  points: Schema.Number,
});

export const ZmRank = Schema.Struct({
  login: Schema.String,
  repos: Schema.Array(Schema.String),
  lifetime: ZmRankTally,
  /** This calendar week so far, Monday 00:00 UTC on. */
  week: ZmRankTally,
  lastWeek: ZmRankTally,
  standing: Schema.Struct({
    lifetime: ZmRankStanding,
    week: ZmRankStanding,
    lastWeek: ZmRankStanding,
  }),
  /** Your points per week, oldest first, ending with this week: streaks and medals read it. */
  weeks: Schema.Array(
    Schema.Struct({ start: Schema.String, prs: Schema.Number, points: Schema.Number }),
  ),
  /** The top few, lifetime and this week. */
  leaders: Schema.Struct({
    lifetime: Schema.Array(ZmRankLeader),
    week: Schema.Array(ZmRankLeader),
  }),
  latest: Schema.NullOr(
    Schema.Struct({
      repo: Schema.String,
      number: Schema.Number,
      title: Schema.String,
      mergedAt: Schema.String,
      points: Schema.Number,
    }),
  ),
});
export type ZmRank = typeof ZmRank.Type;

const BASE_POINTS = 10;
const LINES_PER_POINT = 100;
// A sync merge or a lockfile can change 100k lines; past this a PR earns nothing more.
const LINE_CAP = 2_000;

export const pointsFor = (additions: number, deletions: number) =>
  BASE_POINTS + Math.floor(Math.min(additions + deletions, LINE_CAP) / LINES_PER_POINT);

const GITHUB_URL = /github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;

/** `owner/repo` from a git remote URL (https or ssh), or undefined when it is not GitHub. */
export const githubRepoOf = (remote: string) => GITHUB_URL.exec(remote.trim())?.[1];

const SearchNode = Schema.Struct({
  number: Schema.Number,
  title: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
  createdAt: Schema.String,
  mergedAt: Schema.NullOr(Schema.String),
  repository: Schema.Struct({ nameWithOwner: Schema.String }),
  author: Schema.NullOr(Schema.Struct({ login: Schema.String, __typename: Schema.String })),
});
type SearchNode = typeof SearchNode.Type;

const SearchPage = Schema.Struct({
  data: Schema.Struct({
    viewer: Schema.Struct({ login: Schema.String }),
    search: Schema.Struct({
      issueCount: Schema.Number,
      pageInfo: Schema.Struct({
        hasNextPage: Schema.Boolean,
        endCursor: Schema.NullOr(Schema.String),
      }),
      nodes: Schema.Array(SearchNode),
    }),
  }),
});
type SearchPage = typeof SearchPage.Type;

const SEARCH_QUERY = `query($q: String!, $first: Int!, $after: String) {
  viewer { login }
  search(query: $q, type: ISSUE, first: $first, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest {
      number title additions deletions createdAt mergedAt repository { nameWithOwner }
      author { login __typename }
    } }
  }
}`;

// GitHub's search answers at most this many results for one query.
const SEARCH_LIMIT = 1_000;
const PAGE = 100;
const GH_CONCURRENCY = 6;
// Closed weeks are written to disk this many at a time, so a first read rewrites the file rarely.
const SAVE_BATCH = 20;

/** Runs a binary in `cwd` (when given) and returns stdout; nonzero exits fail. */
export type RankRun = (
  bin: string,
  args: ReadonlyArray<string>,
  cwd?: string,
) => Effect.Effect<string, ZmError>;

const decode =
  <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S, what: string) =>
  (stdout: string) =>
    Schema.decodeEffect(Schema.fromJsonString(schema))(stdout).pipe(
      Effect.mapError(
        (cause) =>
          new ZmError({
            reason: "unexpected_output",
            message: `${what} printed JSON T3 cannot read: ${cause.message}`,
          }),
      ),
    );

const ProjectWhy = Schema.Struct({
  project: Schema.optionalKey(Schema.Struct({ slug: Schema.String })),
});

/** The repos behind `cwd`: every GitHub repo of its zm project, else its own origin remote. */
export const rankRepos = Effect.fn("zm.rank.repos")(function* (
  run: RankRun,
  bins: { readonly zm: string; readonly git: string },
  cwd: string,
) {
  const slug = yield* run(bins.zm, ["project", "why", "--json"], cwd).pipe(
    Effect.flatMap(decode(ProjectWhy, "zm project why")),
    Effect.map((why) => why.project?.slug),
    Effect.orElseSucceed(() => undefined),
  );
  if (slug !== undefined) {
    const projects = yield* run(bins.zm, ["project", "ls", "--json"]).pipe(
      Effect.flatMap(decode(ProjectRemotes, "zm project ls")),
      Effect.orElseSucceed(() => []),
    );
    const repos = projectRepos(projects)
      .filter(({ project }) => project === slug || project.startsWith(`${slug}/`))
      .map(({ repo }) => repo);
    if (repos.length > 0) return repos;
  }
  const origin = yield* run(bins.git, ["remote", "get-url", "origin"], cwd).pipe(
    Effect.orElseSucceed(() => ""),
  );
  const repo = githubRepoOf(origin);
  return repo === undefined ? [] : [repo];
});

const day = DateTime.formatIsoDateUtc;
const addDays = (date: DateTime.Utc, days: number) => DateTime.add(date, { days });
const DAY_MS = 86_400_000;

interface Week {
  /** The Monday it starts, YYYY-MM-DD. */
  readonly key: string;
  readonly from: DateTime.Utc;
  readonly to: DateTime.Utc;
}

/** Weeks, Monday to Sunday in UTC, from `start`'s week through `end`'s. */
export function weeksBetween(start: DateTime.Utc, end: DateTime.Utc): Week[] {
  const weeks: Week[] = [];
  const last = day(end);
  for (let from = DateTime.startOf(start, "week", { weekStartsOn: 1 }); day(from) <= last;) {
    const next = addDays(from, 7);
    weeks.push({ key: day(from), from, to: addDays(next, -1) });
    from = next;
  }
  return weeks;
}

const EMPTY: ZmRankTally = { prs: 0, additions: 0, deletions: 0, points: 0 };

const add = (a: ZmRankTally, b: ZmRankTally): ZmRankTally => ({
  prs: a.prs + b.prs,
  additions: a.additions + b.additions,
  deletions: a.deletions + b.deletions,
  points: a.points + b.points,
});

/** A login's own entry; a plain object would answer "constructor" with Object's. */
const own = (record: Readonly<Record<string, ZmRankTally>>, login: string) =>
  Object.hasOwn(record, login) ? record[login] : undefined;

const isBot = (author: NonNullable<SearchNode["author"]>) =>
  author.__typename === "Bot" || author.login.endsWith("[bot]");

/** Each human author's tally; bots and deleted accounts are left out. */
export function tallyByAuthor(nodes: ReadonlyArray<SearchNode>): Record<string, ZmRankTally> {
  const byAuthor: Record<string, ZmRankTally> = {};
  for (const node of nodes) {
    if (!node.author || isBot(node.author)) continue;
    byAuthor[node.author.login] = add(own(byAuthor, node.author.login) ?? EMPTY, {
      prs: 1,
      additions: node.additions,
      deletions: node.deletions,
      points: pointsFor(node.additions, node.deletions),
    });
  }
  return byAuthor;
}

const sumByAuthor = (parts: ReadonlyArray<Readonly<Record<string, ZmRankTally>>>) => {
  const total: Record<string, ZmRankTally> = {};
  for (const part of parts) {
    for (const [login, value] of Object.entries(part))
      total[login] = add(own(total, login) ?? EMPTY, value);
  }
  return total;
};

/** `login`'s place among authors with points, and how many there are. */
export function standingOf(byAuthor: Readonly<Record<string, ZmRankTally>>, login: string) {
  const scored = Object.values(byAuthor).filter((value) => value.points > 0);
  const mine = own(byAuthor, login)?.points ?? 0;
  return {
    place: mine > 0 ? 1 + scored.filter((value) => value.points > mine).length : null,
    of: scored.length,
  };
}

const LEADERS = 5;
const leadersOf = (byAuthor: Readonly<Record<string, ZmRankTally>>) =>
  Object.entries(byAuthor)
    .filter(([, value]) => value.points > 0)
    .sort(([a, x], [b, y]) => y.points - x.points || a.localeCompare(b))
    .slice(0, LEADERS)
    .map(([login, value]) => ({ login, prs: value.prs, points: value.points }));

type ByAuthor = Readonly<Record<string, ZmRankTally>>;

interface Merged {
  readonly nodes: ReadonlyArray<SearchNode>;
  /** False when GitHub cut a day off at its search limit. */
  readonly complete: boolean;
}

/** Closed weeks' tallies by author, kept so a lifetime rank re-reads only the current week. */
export interface RankStore {
  readonly load: (key: string) => Effect.Effect<Readonly<Record<string, ByAuthor>>>;
  /** Adds closed weeks; called in batches as they finish, so a cut-short first read keeps its progress. */
  readonly save: (key: string, weeks: Readonly<Record<string, ByAuthor>>) => Effect.Effect<void>;
}

// GitHub refuses a search query longer than 256 characters; the date range takes ~30 of them.
const SCOPE_CHARS = 220;

/** `is:pr … repo:a repo:b` scopes, as few as fit GitHub's query length. */
export function rankScopes(repos: ReadonlyArray<string>): string[] {
  const base = "is:pr is:merged";
  const scopes: string[] = [];
  let scope = base;
  for (const repo of repos) {
    const term = ` repo:${repo}`;
    if (scope !== base && scope.length + term.length > SCOPE_CHARS) {
      scopes.push(scope);
      scope = base;
    }
    scope += term;
  }
  if (scope !== base) scopes.push(scope);
  return scopes;
}

/** Reads the rank for `repos`; `now` is passed in so tests can pin the clock. */
export const readRank = Effect.fn("zm.rank.read")(function* (
  run: RankRun,
  gh: string,
  repos: ReadonlyArray<string>,
  store: RankStore,
  now: DateTime.Utc,
) {
  const scopes = rankScopes(repos);
  // A 100-PR page with line counts takes GitHub ~10s; weeks are read side by side, this many at once.
  const permits = yield* Semaphore.make(GH_CONCURRENCY);
  const page = (q: string, first: number, after: string | null) =>
    permits
      .withPermits(1)(
        run(gh, [
          "api",
          "graphql",
          "-f",
          `query=${SEARCH_QUERY}`,
          "-f",
          `q=${q}`,
          "-F",
          `first=${first}`,
          ...(after === null ? [] : ["-f", `after=${after}`]),
        ]),
      )
      .pipe(Effect.flatMap(decode(SearchPage, "gh api graphql")));

  /** Every PR in `scope` merged from `from` through `to`, halving the range while GitHub would cut it off. */
  const mergedIn: (
    scope: string,
    from: DateTime.Utc,
    to: DateTime.Utc,
  ) => Effect.Effect<Merged, ZmError> = Effect.fn("zm.rank.merged")(function* (
    scope: string,
    from: DateTime.Utc,
    to: DateTime.Utc,
  ) {
    const q = `${scope} merged:${day(from)}..${day(to)}`;
    let result: SearchPage = yield* page(q, PAGE, null);
    if (result.data.search.issueCount > SEARCH_LIMIT) {
      if (day(from) !== day(to)) {
        const span = DateTime.toEpochMillis(to) - DateTime.toEpochMillis(from);
        const middle = addDays(from, Math.floor(span / DAY_MS / 2));
        const [early, late] = yield* Effect.all([
          mergedIn(scope, from, middle),
          mergedIn(scope, addDays(middle, 1), to),
        ]);
        return {
          nodes: [...early.nodes, ...late.nodes],
          complete: early.complete && late.complete,
        };
      }
      yield* Effect.logWarning(
        `zm rank: over ${SEARCH_LIMIT} PRs merged on ${day(from)}; GitHub search counts only ${SEARCH_LIMIT}`,
      );
    }
    const complete = result.data.search.issueCount <= SEARCH_LIMIT;
    const nodes = [...result.data.search.nodes];
    while (result.data.search.pageInfo.hasNextPage && result.data.search.pageInfo.endCursor) {
      result = yield* page(q, PAGE, result.data.search.pageInfo.endCursor);
      nodes.push(...result.data.search.nodes);
    }
    return { nodes, complete };
  });

  const merged = (from: DateTime.Utc, to: DateTime.Utc) =>
    Effect.forEach(scopes, (scope) => mergedIn(scope, from, to), {
      concurrency: "unbounded",
    }).pipe(
      Effect.map((parts) => ({
        nodes: parts.flatMap((part) => part.nodes),
        complete: parts.every((part) => part.complete),
      })),
    );

  const firsts = yield* Effect.forEach(
    scopes.length === 0 ? ["is:pr is:merged repo:_/_"] : scopes,
    (scope) => page(`${scope} sort:created-asc`, 1, null),
    { concurrency: "unbounded" },
  );
  const login = firsts[0]!.data.viewer.login;
  const earliest = firsts
    .flatMap((first) => first.data.search.nodes)
    .map((node) => node.createdAt)
    .sort()[0];
  const weeks = weeksBetween(earliest === undefined ? now : DateTime.makeUnsafe(earliest), now);
  const current = weeks.at(-1)!.key;

  const key = [...repos].sort().join(",");
  const cached = scopes.length === 0 ? {} : yield* store.load(key);
  // Search indexes a merge a little late: a week is kept only once it ended a day ago, and never
  // when GitHub cut a day of it off.
  const settled = (week: Week) =>
    DateTime.toEpochMillis(now) > DateTime.toEpochMillis(week.to) + 2 * DAY_MS;
  let unsaved: Record<string, ByAuthor> = {};
  const flush = Effect.suspend(() => {
    const batch = unsaved;
    unsaved = {};
    return Object.keys(batch).length === 0 ? Effect.void : store.save(key, batch);
  });
  const read = yield* Effect.forEach(
    scopes.length === 0 || earliest === undefined ? [] : weeks,
    (week) => {
      const known = settled(week) && Object.hasOwn(cached, week.key) ? cached[week.key] : undefined;
      if (known) return Effect.succeed({ week, nodes: [] as SearchNode[], byAuthor: known });
      return merged(week.from, week.to).pipe(
        Effect.map(({ nodes, complete }) => ({
          week,
          nodes,
          complete,
          byAuthor: tallyByAuthor(nodes),
        })),
        Effect.tap(({ byAuthor, complete }) => {
          if (!complete || !settled(week)) return Effect.void;
          unsaved[week.key] = byAuthor;
          return Object.keys(unsaved).length >= SAVE_BATCH ? flush : Effect.void;
        }),
      );
    },
    { concurrency: "unbounded" },
  );
  yield* flush;

  const byWeek = new Map(read.map((entry) => [entry.week.key, entry.byAuthor]));
  const thisWeek = byWeek.get(current) ?? {};
  const previous = weeks.at(-2)?.key;
  const priorWeek = previous === undefined ? {} : (byWeek.get(previous) ?? {});
  const lifetime = sumByAuthor([...byWeek.values()]);
  // The newest merge of yours this week; older weeks come from the cache without their PRs.
  const newest = read
    .filter((entry) => entry.week.key === current)
    .flatMap((entry) => entry.nodes)
    .filter((node) => node.author?.login === login && node.mergedAt !== null)
    .sort((a, b) => b.mergedAt!.localeCompare(a.mergedAt!))[0];
  return {
    login,
    repos: [...repos],
    lifetime: own(lifetime, login) ?? EMPTY,
    week: own(thisWeek, login) ?? EMPTY,
    lastWeek: own(priorWeek, login) ?? EMPTY,
    standing: {
      lifetime: standingOf(lifetime, login),
      week: standingOf(thisWeek, login),
      lastWeek: standingOf(priorWeek, login),
    },
    weeks: weeks.map((week) => {
      const mine = own(byWeek.get(week.key) ?? {}, login);
      return { start: week.key, prs: mine?.prs ?? 0, points: mine?.points ?? 0 };
    }),
    leaders: { lifetime: leadersOf(lifetime), week: leadersOf(thisWeek) },
    latest:
      newest === undefined
        ? null
        : {
            repo: newest.repository.nameWithOwner,
            number: newest.number,
            title: newest.title,
            mergedAt: newest.mergedAt!,
            points: pointsFor(newest.additions, newest.deletions),
          },
  } satisfies ZmRank;
});

const RankFile = Schema.Record(
  Schema.String,
  Schema.Record(Schema.String, Schema.Record(Schema.String, ZmRankTally)),
);

// Every connection's handlers write the one file; saves take turns.
const rankFileLock = Semaphore.makeUnsafe(1);

/** Closed weeks on disk beside Z3's approver key; none when the server runs on plain T3's home. */
export function makeRankFileStore(fs: FileSystem.FileSystem, path: string | undefined): RankStore {
  const read = Effect.fn("zm.rank.storeRead")(function* () {
    if (path === undefined || !(yield* fs.exists(path))) return {} as typeof RankFile.Type;
    return yield* decode(RankFile, "the rank cache")(yield* fs.readFileString(path));
  });
  return {
    load: (key) =>
      read().pipe(
        Effect.map((file) => (Object.hasOwn(file, key) ? file[key]! : {})),
        Effect.orElseSucceed(() => ({})),
      ),
    save: (key, weeks) => {
      if (path === undefined) return Effect.void;
      // Written beside and renamed, so a reader never sees half a file. An unreadable file is
      // moved aside rather than blocking every save after it.
      const temp = `${path}.tmp`;
      return rankFileLock
        .withPermits(1)(
          read().pipe(
            Effect.catch(() =>
              fs.rename(path, `${path}.bad`).pipe(Effect.as<typeof RankFile.Type>({})),
            ),
            Effect.flatMap((file: typeof RankFile.Type) =>
              fs.makeDirectory(path.slice(0, path.lastIndexOf("/")), { recursive: true }).pipe(
                Effect.andThen(
                  fs.writeFileString(
                    temp,
                    JSON.stringify({
                      ...file,
                      [key]: { ...(Object.hasOwn(file, key) ? file[key] : {}), ...weeks },
                    }),
                  ),
                ),
                Effect.andThen(fs.rename(temp, path)),
              ),
            ),
          ),
        )
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("zm rank: could not save closed weeks", cause),
          ),
        );
    },
  };
}
