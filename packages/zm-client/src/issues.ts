import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  type ZmBoardGroup,
  type ZmBoardIssue,
  ZmError,
  type ZmIssueBoard,
  type ZmIssueBoardInput,
} from "./schema.ts";

export const BOARD_ISSUE_LIMIT = 250;
const BOARD_GROUP_LIMIT = 40;
const BOARD_DAYS = 30;
// Rows are one line wide; the issue tab carries the full title.
const TITLE_CHARS = 140;

// SQLite date modifier that turns a UTC timestamp into the reader's local time.
const shift = (utcOffset: number) => {
  const minutes = Math.trunc(utcOffset);
  return `'${minutes >= 0 ? "+" : ""}${minutes} minutes'`;
};

const PARENT = `(SELECT d.depends_on_issue_id FROM dependencies d WHERE d.issue_id = i.id AND d.type = 'parent-child' LIMIT 1)`;

/** Issues in play: active or blocked whenever they last changed, and anything touched today. */
export const boardIssuesSql = (utcOffset: number) => {
  const off = shift(utcOffset);
  return `SELECT i.id, i.title, i.status, i.priority, i.assignee, i.updated_at, i.started_at, i.closed_at, ${PARENT} AS parent, (SELECT group_concat(l.label, ' ') FROM labels l WHERE l.issue_id = i.id) AS labels FROM issues i WHERE i.status IN ('in_progress', 'in_review', 'blocked') OR date(i.updated_at, ${off}) >= date('now', ${off}) ORDER BY i.updated_at DESC LIMIT ${BOARD_ISSUE_LIMIT + 1}`;
};

/** Every issue whose children changed in the last 30 days, with its children's closures bucketed. */
export const boardGroupsSql = (utcOffset: number) => {
  const off = shift(utcOffset);
  const closedSince = (days: number) =>
    `SUM(c.status = 'closed' AND date(c.closed_at, ${off}) >= date('now', ${off}${days ? `, '-${days} days'` : ""}))`;
  return `SELECT p.id, p.title, p.status, p.priority, COUNT(*) AS total, SUM(c.status = 'closed') AS done, ${closedSince(BOARD_DAYS - 1)} AS month, ${closedSince(6)} AS week, ${closedSince(0)} AS today, MAX(c.updated_at) AS active_at FROM dependencies d JOIN issues c ON c.id = d.issue_id JOIN issues p ON p.id = d.depends_on_issue_id WHERE d.type = 'parent-child' GROUP BY p.id HAVING MAX(c.updated_at) >= datetime('now', '-${BOARD_DAYS} days') ORDER BY active_at DESC LIMIT ${BOARD_GROUP_LIMIT}`;
};

export const boardDaysSql = (utcOffset: number) => {
  const off = shift(utcOffset);
  return `SELECT date(closed_at, ${off}) AS day, COUNT(*) AS n FROM issues WHERE closed_at IS NOT NULL AND date(closed_at, ${off}) >= date('now', ${off}, '-${BOARD_DAYS - 1} days') GROUP BY day`;
};

const Nullable = <S extends Schema.Top>(schema: S) => Schema.NullOr(schema);

const IssueRow = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.String,
  priority: Nullable(Schema.Number),
  assignee: Nullable(Schema.String),
  updated_at: Nullable(Schema.String),
  started_at: Nullable(Schema.String),
  closed_at: Nullable(Schema.String),
  parent: Nullable(Schema.String),
  labels: Nullable(Schema.String),
});
export type BoardIssueRow = typeof IssueRow.Type;

const GroupRow = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.String,
  priority: Nullable(Schema.Number),
  total: Schema.Number,
  done: Nullable(Schema.Number),
  month: Nullable(Schema.Number),
  week: Nullable(Schema.Number),
  today: Nullable(Schema.Number),
  active_at: Schema.String,
});
export type BoardGroupRow = typeof GroupRow.Type;

const DayRow = Schema.Struct({ day: Schema.String, n: Schema.Number });
export type BoardDayRow = typeof DayRow.Type;

/** `zm inflight --json`, read for what the board needs: bd items carry their bd fields in `extra`. */
const Inflight = Schema.Array(
  Schema.Struct({
    item: Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      project: Schema.optionalKey(Schema.String),
      updated: Schema.optionalKey(Schema.String),
      labels: Schema.optionalKey(Schema.Array(Schema.String)),
      extra: Schema.optionalKey(
        Schema.Struct({
          status: Schema.optionalKey(Schema.String),
          priority: Schema.optionalKey(Schema.Number),
          parent: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
    lease: Schema.optionalKey(
      Schema.Struct({ holder: Schema.String, claimed: Schema.optionalKey(Schema.String) }),
    ),
  }),
);
export type BoardInflight = typeof Inflight.Type;

/** The reader's date at `now`. */
export const localDate = (nowMillis: number, utcOffset: number) =>
  DateTime.formatIsoDateUtc(DateTime.makeUnsafe(nowMillis + utcOffset * 60_000));

/** The `count` dates ending at `today`, oldest first. */
export function lastDates(today: string, count: number): ReadonlyArray<string> {
  const end = DateTime.makeUnsafe(`${today}T00:00:00Z`);
  return Array.from({ length: count }, (_, index) =>
    DateTime.formatIsoDateUtc(DateTime.subtract(end, { days: count - 1 - index })),
  );
}

const clip = (text: string) =>
  text.length <= TITLE_CHARS ? text : `${text.slice(0, TITLE_CHARS).trimEnd()}…`;

const defined = <T extends object>(row: T) =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== null && value !== undefined),
  );

const boardIssue = (slug: string, row: BoardIssueRow, startedToday: boolean): ZmBoardIssue =>
  defined({
    id: row.id,
    title: clip(row.title),
    status: row.status,
    project: slug,
    priority: row.priority,
    holder: row.assignee || null,
    parent: row.parent,
    labels: row.labels ? row.labels.split(" ").filter(Boolean) : null,
    updated_at: row.updated_at,
    started_at: startedToday ? row.started_at : null,
    closed_at: row.closed_at,
  }) as ZmBoardIssue;

const boardGroup = (slug: string, row: BoardGroupRow): ZmBoardGroup =>
  defined({
    id: row.id,
    title: clip(row.title),
    status: row.status,
    project: slug,
    priority: row.priority,
    total: row.total,
    done: row.done ?? 0,
    month: row.month ?? 0,
    week: row.week ?? 0,
    today: row.today ?? 0,
    active_at: row.active_at,
  }) as ZmBoardGroup;

export interface BoardProject {
  readonly slug: string;
  readonly issues: ReadonlyArray<BoardIssueRow>;
  readonly groups: ReadonlyArray<BoardGroupRow>;
  readonly days: ReadonlyArray<BoardDayRow>;
}

/**
 * One board from each project's rows and zm's leases. A lease names the holder of a bd issue,
 * and brings in leased items the rows lack (zm's own `local:` items, or a claim made before
 * bd heard). Leases on projects not in `projects` are left out.
 */
export function assembleBoard(input: {
  readonly today: string;
  readonly utcOffset: number;
  readonly projects: ReadonlyArray<BoardProject>;
  readonly inflight: BoardInflight;
  readonly slugById: ReadonlyMap<string, string>;
}): ZmIssueBoard {
  const dates = lastDates(input.today, BOARD_DAYS);
  const closedByDate = new Map<string, number>();
  for (const row of input.projects.flatMap((project) => project.days)) {
    closedByDate.set(row.day, (closedByDate.get(row.day) ?? 0) + row.n);
  }
  const issues = new Map<string, ZmBoardIssue>();
  for (const project of input.projects) {
    for (const row of project.issues.slice(0, BOARD_ISSUE_LIMIT)) {
      const startedToday =
        row.started_at !== null &&
        localDate(Date.parse(row.started_at), input.utcOffset) === input.today;
      issues.set(row.id, boardIssue(project.slug, row, startedToday));
    }
  }
  const slugs = new Set(input.projects.map((project) => project.slug));
  for (const { item, lease } of input.inflight) {
    if (lease === undefined) continue;
    const id = item.id.replace(/^bd:/, "");
    const existing = issues.get(id);
    if (existing) {
      issues.set(id, { ...existing, holder: lease.holder });
      continue;
    }
    const slug = item.project === undefined ? undefined : input.slugById.get(item.project);
    if (slug === undefined || !slugs.has(slug)) continue;
    const at = lease.claimed ?? item.updated;
    issues.set(
      id,
      defined({
        id,
        title: clip(item.title),
        status: item.extra?.status ?? "in_progress",
        project: slug,
        priority: item.extra?.priority,
        holder: lease.holder,
        parent: item.extra?.parent,
        labels: item.labels?.length ? item.labels : undefined,
        updated_at: at,
        started_at:
          at !== undefined && localDate(Date.parse(at), input.utcOffset) === input.today
            ? at
            : undefined,
      }) as ZmBoardIssue,
    );
  }
  const groups = input.projects
    .flatMap((project) => project.groups.map((row) => boardGroup(project.slug, row)))
    .sort((a, b) => b.active_at.localeCompare(a.active_at))
    .slice(0, BOARD_GROUP_LIMIT);
  return {
    today: input.today,
    closed: dates.map((date) => closedByDate.get(date) ?? 0),
    issues: [...issues.values()],
    groups,
    truncated: input.projects.some((project) => project.issues.length > BOARD_ISSUE_LIMIT),
  };
}

export interface BoardSources {
  readonly projects: Effect.Effect<
    ReadonlyArray<{ readonly id: string; readonly slug: string }>,
    ZmError
  >;
  /** `zm inflight --json`, parsed. */
  readonly inflight: Effect.Effect<unknown, ZmError>;
  /** `bd --project=<slug> sql <sql> --json`, parsed. */
  readonly sql: (slug: string, sql: string) => Effect.Effect<unknown, ZmError>;
}

const decode =
  <S extends Schema.Decoder<unknown>>(schema: S, what: string) =>
  (value: unknown) =>
    Schema.decodeUnknownEffect(schema)(value).pipe(
      Effect.mapError(
        (cause) =>
          new ZmError({
            reason: "unexpected_output",
            message: `${what} printed rows T3 cannot read: ${cause.message}`,
          }),
      ),
    );

const decodeIssues = decode(Schema.Array(IssueRow), "bd sql");
const decodeGroups = decode(Schema.Array(GroupRow), "bd sql");
const decodeDays = decode(Schema.Array(DayRow), "bd sql");
const decodeInflight = decode(Inflight, "zm inflight");

/** Reads the Issues home: three small SQL reads per project and one `zm inflight`. */
export const readIssueBoard = Effect.fn("zm.issueBoard")(function* (
  input: ZmIssueBoardInput,
  sources: BoardSources,
) {
  const projects = yield* sources.projects;
  const slugById = new Map(projects.map((project) => [project.id, project.slug]));
  const slugs = input.project === undefined ? [...slugById.values()] : [input.project];
  const readProject = (slug: string) =>
    Effect.all(
      {
        slug: Effect.succeed(slug),
        issues: sources
          .sql(slug, boardIssuesSql(input.utcOffset))
          .pipe(Effect.flatMap(decodeIssues)),
        groups: sources
          .sql(slug, boardGroupsSql(input.utcOffset))
          .pipe(Effect.flatMap(decodeGroups)),
        days: sources.sql(slug, boardDaysSql(input.utcOffset)).pipe(Effect.flatMap(decodeDays)),
      },
      { concurrency: 3 },
    );
  const [perProject, inflight] = yield* Effect.all(
    [
      Effect.forEach(
        slugs,
        (slug) =>
          // One project without native issues does not sink the rest.
          input.project === undefined
            ? readProject(slug).pipe(
                Effect.map((one) => [one]),
                Effect.orElseSucceed(() => []),
              )
            : readProject(slug).pipe(Effect.map((one) => [one])),
        { concurrency: 4 },
      ),
      sources.inflight.pipe(
        Effect.flatMap(decodeInflight),
        Effect.orElseSucceed((): BoardInflight => []),
      ),
    ],
    { concurrency: 2 },
  );
  const now = yield* Clock.currentTimeMillis;
  return assembleBoard({
    today: localDate(now, input.utcOffset),
    utcOffset: input.utcOffset,
    projects: perProject.flat(),
    inflight,
    slugById,
  });
});
