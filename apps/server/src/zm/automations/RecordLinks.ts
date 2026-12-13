/**
 * The link rows (zm-eakh.12.11): which zm record a scheduled task's definition is, what Z3 last
 * applied of it, and the import marker. Split from AutomationStore.ts so a link's own columns
 * change in one place.
 */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export const ensureLinkTables = Effect.fn("zm.automations.ensureLinkTables")(function* () {
  const sql = yield* SqlClient.SqlClient;
  // zm-eakh.12.47.8.11: a task whose definition is a zm record, and what Z3 last applied of it.
  yield* sql`
    CREATE TABLE IF NOT EXISTS zm_automation_links (
      task_id TEXT PRIMARY KEY,
      record_id TEXT NOT NULL UNIQUE,
      listed_rev INTEGER,
      applied_rev INTEGER NOT NULL DEFAULT 0,
      applied_enabled INTEGER,
      failed_rev INTEGER,
      failed_error TEXT,
      agreed_hash TEXT,
      hold TEXT,
      hold_rev INTEGER,
      pending TEXT,
      thread_id TEXT,
      stale INTEGER NOT NULL DEFAULT 0,
      zm_project TEXT NOT NULL DEFAULT ''
    )
  `;
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(zm_automation_links)`;
  if (!columns.some((column) => column.name === "zm_project")) {
    // A link from before links kept their project: stale, so the import finds its record again.
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`ALTER TABLE zm_automation_links ADD COLUMN zm_project TEXT NOT NULL DEFAULT ''`;
          yield* sql`UPDATE zm_automation_links SET stale = 1`;
        }),
      )
      .pipe(
        // Another fiber's migration won the race between the check and the change.
        Effect.catchIf(
          (error) => String(error).includes("duplicate column"),
          () => Effect.void,
        ),
      );
  }
  // One import marker per zm project; the import of each runs on its own.
  yield* sql`CREATE TABLE IF NOT EXISTS zm_automation_imports (project TEXT PRIMARY KEY, done_at TEXT NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS zm_automation_marks (name TEXT PRIMARY KEY, done_at TEXT NOT NULL)`;
});

/** A one-time step this database has run. */
export const marked = Effect.fn("zm.automations.marked")(function* (name: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly n: number }>`
    SELECT COUNT(*) AS n FROM zm_automation_marks WHERE name = ${name}`;
  return (rows[0]?.n ?? 0) > 0;
});

export const mark = Effect.fn("zm.automations.mark")(function* (name: string, at: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO zm_automation_marks (name, done_at) VALUES (${name}, ${at})
    ON CONFLICT (name) DO NOTHING`;
});

export type LinkHold = "auto" | "stop" | "conflict";

/**
 * A local fact zm has not heard yet: a stop, a delete after a thread's, a move after a thread's,
 * and an unpublish (the record tombstoned, the link dropped, the task kept).
 */
export interface LinkPending {
  readonly delete?: true;
  readonly unpublish?: true;
  /** The Z3 project a thread's move took the task to. */
  readonly project?: string;
}

export interface Link {
  readonly taskId: string;
  readonly recordId: string;
  /** The zm project the record is in; empty for a link from before links kept it. */
  readonly zmProject: string;
  readonly listedRev: number | null;
  readonly appliedRev: number;
  /** The last applied record's `enabled`, which a resume restores. */
  readonly appliedEnabled: boolean | null;
  readonly failedRev: number | null;
  readonly failedError: string | null;
  readonly agreedHash: string | null;
  readonly hold: LinkHold | null;
  readonly holdRev: number | null;
  readonly pending: LinkPending | null;
  readonly threadId: string | null;
  readonly stale: boolean;
}

interface LinkDbRow {
  readonly task_id: string;
  readonly record_id: string;
  readonly listed_rev: number | null;
  readonly applied_rev: number;
  readonly applied_enabled: number | null;
  readonly failed_rev: number | null;
  readonly failed_error: string | null;
  readonly agreed_hash: string | null;
  readonly hold: string | null;
  readonly hold_rev: number | null;
  readonly pending: string | null;
  readonly thread_id: string | null;
  readonly stale: number;
  readonly zm_project: string;
}

const PendingJson = Schema.fromJsonString(
  Schema.Struct({
    delete: Schema.optionalKey(Schema.Literal(true)),
    unpublish: Schema.optionalKey(Schema.Literal(true)),
    project: Schema.optionalKey(Schema.String),
  }),
);
const decodePending = Schema.decodeUnknownOption(PendingJson);
const encodePending = Schema.encodeSync(PendingJson);

const toLink = (row: LinkDbRow): Link => ({
  taskId: row.task_id,
  recordId: row.record_id,
  zmProject: row.zm_project,
  listedRev: row.listed_rev,
  appliedRev: row.applied_rev,
  appliedEnabled: row.applied_enabled === null ? null : row.applied_enabled === 1,
  failedRev: row.failed_rev,
  failedError: row.failed_error,
  agreedHash: row.agreed_hash,
  hold: row.hold === "auto" || row.hold === "stop" || row.hold === "conflict" ? row.hold : null,
  holdRev: row.hold_rev,
  pending: row.pending === null ? null : Option.getOrNull(decodePending(row.pending)),
  threadId: row.thread_id,
  stale: row.stale === 1,
});

const fromLink = (link: Link) => ({
  task_id: link.taskId,
  record_id: link.recordId,
  zm_project: link.zmProject,
  listed_rev: link.listedRev,
  applied_rev: link.appliedRev,
  applied_enabled: link.appliedEnabled === null ? null : link.appliedEnabled ? 1 : 0,
  failed_rev: link.failedRev,
  failed_error: link.failedError,
  agreed_hash: link.agreedHash,
  hold: link.hold,
  hold_rev: link.holdRev,
  pending:
    link.pending === null || Object.keys(link.pending).length === 0
      ? null
      : encodePending(link.pending),
  thread_id: link.threadId,
  stale: link.stale ? 1 : 0,
});

export const newLink = (taskId: string, recordId: string, zmProject: string): Link => ({
  taskId,
  recordId,
  zmProject,
  listedRev: null,
  appliedRev: 0,
  appliedEnabled: null,
  failedRev: null,
  failedError: null,
  agreedHash: null,
  hold: null,
  holdRev: null,
  pending: null,
  threadId: null,
  stale: false,
});

export const readLinks = Effect.fn("zm.automations.readLinks")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<LinkDbRow>`SELECT * FROM zm_automation_links`;
  return rows.map(toLink);
});

export const readLink = Effect.fn("zm.automations.readLink")(function* (taskId: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<LinkDbRow>`SELECT * FROM zm_automation_links WHERE task_id = ${taskId}`;
  return rows[0] === undefined ? null : toLink(rows[0]);
});

export const writeLink = Effect.fn("zm.automations.writeLink")(function* (link: Link) {
  const sql = yield* SqlClient.SqlClient;
  const row = fromLink(link);
  yield* sql`
    INSERT INTO zm_automation_links ${sql.insert(row)}
    ON CONFLICT (task_id) DO UPDATE SET
      record_id = excluded.record_id, zm_project = excluded.zm_project, listed_rev = excluded.listed_rev,
      applied_rev = excluded.applied_rev, applied_enabled = excluded.applied_enabled,
      failed_rev = excluded.failed_rev, failed_error = excluded.failed_error,
      agreed_hash = excluded.agreed_hash, hold = excluded.hold, hold_rev = excluded.hold_rev,
      pending = excluded.pending, thread_id = excluded.thread_id, stale = excluded.stale
  `;
});

export const deleteLink = Effect.fn("zm.automations.deleteLink")(function* (taskId: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM zm_automation_links WHERE task_id = ${taskId}`;
});

/** Written last by a project's import; until then no definition write into it is taken. */
export const importDone = Effect.fn("zm.automations.importDone")(function* (project: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly done_at: string;
  }>`SELECT done_at FROM zm_automation_imports WHERE project = ${project}`;
  return rows[0]?.done_at ?? null;
});

export const markImportDone = Effect.fn("zm.automations.markImportDone")(function* (
  project: string,
  at: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO zm_automation_imports (project, done_at) VALUES (${project}, ${at})
    ON CONFLICT (project) DO UPDATE SET done_at = excluded.done_at`;
});

/** Whether any project's import has run, so a rollback has something to undo. */
export const clearImportDone = Effect.fn("zm.automations.clearImportDone")(function* (
  project: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM zm_automation_imports WHERE project = ${project}`;
});

export const anyImportDone = Effect.fn("zm.automations.anyImportDone")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly n: number }>`SELECT COUNT(*) AS n FROM zm_automation_imports`;
  return (rows[0]?.n ?? 0) > 0;
});

/** A rollback to `z3`: every link is stale and the next `zm` start imports each project again. */
export const rollBackLinks = Effect.fn("zm.automations.rollBackLinks")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE zm_automation_links SET stale = 1`;
  yield* sql`DELETE FROM zm_automation_imports`;
});
