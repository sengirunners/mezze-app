/**
 * The automations brick's tables (zm-eakh.16): a run row per firing and the file fields T3's
 * scheduled task has no column for. Upstream's `scheduled_tasks` stays the store of the task;
 * these rows hang off its id and are swept when the task goes.
 */
import { AutomationSetting } from "@t3tools/zm-client/automationRecords";
import {
  AUTO_PAUSE_AFTER_FAILURES,
  type AutomationAction,
  AutomationDigest,
  type AutomationHealth,
  type AutomationRun,
  type AutomationRunOutcome,
  type AutomationRunStatus,
  type AutomationRunTrigger,
  DESK_SLUG,
  ZM_PROJECT_SLUG,
} from "@t3tools/zm-client/automations";
import { ModelSelection } from "@t3tools/contracts";
import { DESK_LIMITS } from "@t3tools/zm-client/deskBlocks";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { isOfflineError } from "./offline.ts";
import { ensureLinkTables } from "./RecordLinks.ts";

export const ensureTables = Effect.fn("zm.automations.ensureTables")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS zm_automation_runs (
      run_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      trigger TEXT NOT NULL,
      status TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      thread_id TEXT,
      message_id TEXT,
      result TEXT,
      error TEXT,
      url TEXT,
      counted INTEGER NOT NULL DEFAULT 0,
      created_by TEXT,
      session_key TEXT,
      target_handle TEXT,
      target_project TEXT,
      target_request_id TEXT,
      target_acquire TEXT,
      target_ask TEXT,
      engine TEXT,
      engine_attempts TEXT
    )
  `;
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(zm_automation_runs)`;
  if (!columns.some((column) => column.name === "created_by")) {
    yield* sql`ALTER TABLE zm_automation_runs ADD COLUMN created_by TEXT`;
  }
  if (!columns.some((column) => column.name === "session_key")) {
    yield* sql`ALTER TABLE zm_automation_runs ADD COLUMN session_key TEXT`;
  }
  // `action: run` rows: the zm run target handle the row settles by, and its zm project.
  if (!columns.some((column) => column.name === "target_handle")) {
    yield* sql`ALTER TABLE zm_automation_runs ADD COLUMN target_handle TEXT`;
  }
  if (!columns.some((column) => column.name === "target_project")) {
    yield* sql`ALTER TABLE zm_automation_runs ADD COLUMN target_project TEXT`;
  }
  if (!columns.some((column) => column.name === "target_request_id")) {
    yield* sql`ALTER TABLE zm_automation_runs ADD COLUMN target_request_id TEXT`;
  }
  if (!columns.some((column) => column.name === "target_acquire")) {
    yield* sql`ALTER TABLE zm_automation_runs ADD COLUMN target_acquire TEXT`;
  }
  // `approve: owner` rows: the zm ask the firing waits on before it acquires.
  if (!columns.some((column) => column.name === "target_ask")) {
    yield* sql`ALTER TABLE zm_automation_runs ADD COLUMN target_ask TEXT`;
  }
  // `engine-fallback`: the model the run is on now, and the engines it left with their reasons.
  if (!columns.some((column) => column.name === "engine")) {
    yield* sql`ALTER TABLE zm_automation_runs ADD COLUMN engine TEXT`;
  }
  if (!columns.some((column) => column.name === "engine_attempts")) {
    yield* sql`ALTER TABLE zm_automation_runs ADD COLUMN engine_attempts TEXT`;
  }
  // zm-n7bt: the outcome judge's reading of an agent run (acted | noop | held).
  if (!columns.some((column) => column.name === "outcome")) {
    yield* sql`ALTER TABLE zm_automation_runs ADD COLUMN outcome TEXT`;
  }
  // zm-7amz.5.6: whether a settled run's shared row was built: queued, off (the job was not
  // shared), or invalid (its fields did not pass the desk's check).
  if (!columns.some((column) => column.name === "shared")) {
    yield* sql`ALTER TABLE zm_automation_runs ADD COLUMN shared TEXT`;
  }
  // The outcome judge's sentence about an agent run: what its shared row says it did.
  if (!columns.some((column) => column.name === "outcome_line")) {
    yield* sql`ALTER TABLE zm_automation_runs ADD COLUMN outcome_line TEXT`;
  }
  // zm-eakh.16.52.3: the `{key: value}` settings an `action: run` firing handed its script, as
  // JSON; a later edit to the job leaves the row as it ran.
  if (!columns.some((column) => column.name === "settings")) {
    yield* sql`ALTER TABLE zm_automation_runs ADD COLUMN settings TEXT`;
  }
  yield* sql`CREATE INDEX IF NOT EXISTS zm_automation_runs_task_started_idx ON zm_automation_runs(task_id, started_at)`;
  yield* sql`CREATE INDEX IF NOT EXISTS zm_automation_runs_status_idx ON zm_automation_runs(status)`;
  yield* sql`CREATE INDEX IF NOT EXISTS zm_automation_runs_unshared_idx ON zm_automation_runs(ended_at) WHERE shared IS NULL`;
  yield* sql`CREATE INDEX IF NOT EXISTS zm_automation_runs_session_idx ON zm_automation_runs(task_id, session_key)`;
  yield* sql`
    CREATE TABLE IF NOT EXISTS zm_automation_meta (
      task_id TEXT PRIMARY KEY,
      meta_json TEXT NOT NULL,
      auto_paused_at TEXT,
      health_reset_at TEXT,
      incident_at TEXT,
      repaired_at TEXT
    )
  `;
  const metaColumns = yield* sql<{ readonly name: string }>`PRAGMA table_info(zm_automation_meta)`;
  if (!metaColumns.some((column) => column.name === "incident_at")) {
    yield* sql`ALTER TABLE zm_automation_meta ADD COLUMN incident_at TEXT`;
  }
  if (!metaColumns.some((column) => column.name === "repaired_at")) {
    yield* sql`ALTER TABLE zm_automation_meta ADD COLUMN repaired_at TEXT`;
  }
  // Fix lanes (zm-eakh.16.35): the agent fixing the task now, its starts in the last day, and the
  // Decisions ask that stands for a person meanwhile.
  for (const column of [
    "fix_thread_id",
    "fix_message_id",
    "fix_started_at",
    "fix_starts_json",
    "ask_id",
    "ask_by_z3",
    "answered_ask_id",
    // zm-eakh.16.36: the failure a fix agent last took (where its streak began, and its first
    // line), the live bead holding the failure, and a `signal` bead found closed.
    "heal_flip",
    "heal_key",
    "held_by",
    "signal_closed",
    // zm-n7bt: when Z3 last asked about a run of no-ops; an acted run clears it.
    "noop_notified_at",
    // zm-wgqc: the owner's answer the running fix agent carries, given back if it is cut off.
    "fix_answer_ask_id",
  ]) {
    if (!metaColumns.some((existing) => existing.name === column)) {
      yield* sql.unsafe(`ALTER TABLE zm_automation_meta ADD COLUMN ${column} TEXT`);
    }
  }
  yield* sql`
    CREATE TABLE IF NOT EXISTS zm_automation_digests (
      task_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      digest_json TEXT NOT NULL,
      PRIMARY KEY (task_id, created_at)
    )
  `;
  // zm-7amz.5.6: what a shared job's desk has not been sent yet. A run's row is replaced by id;
  // each publish is one feed patch, kept in order, so a stat's points and items all arrive.
  yield* sql`
    CREATE TABLE IF NOT EXISTS zm_automation_pending_runs (
      run_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      row_json TEXT NOT NULL,
      queued_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS zm_automation_pending_blocks (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL,
      run_id TEXT,
      blocks_json TEXT NOT NULL,
      queued_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS zm_automation_pending_runs_task_idx ON zm_automation_pending_runs(task_id)`;
  yield* sql`CREATE INDEX IF NOT EXISTS zm_automation_pending_blocks_task_idx ON zm_automation_pending_blocks(task_id, seq)`;
  // zm-7amz.5.7: the forward loop's view of each job (fields on ForwardState). writeMeta alone
  // writes off_count, so a save during a pass is never lost.
  yield* sql`
    CREATE TABLE IF NOT EXISTS zm_automation_forward (
      task_id TEXT PRIMARY KEY,
      zm_sharing TEXT NOT NULL,
      file_off INTEGER NOT NULL DEFAULT 0,
      off_count INTEGER NOT NULL DEFAULT 0,
      off_handled INTEGER NOT NULL DEFAULT 0,
      backfilled INTEGER NOT NULL DEFAULT 0,
      failures INTEGER NOT NULL DEFAULT 0,
      retry_at TEXT,
      feed_json TEXT
    )
  `;
  // Each stretch a job was off (until null: still off), its file's or zm's own (source): a run
  // that ended in one never leaves the home, however late its row is built.
  yield* sql`
    CREATE TABLE IF NOT EXISTS zm_automation_off_stretches (
      task_id TEXT NOT NULL,
      source TEXT NOT NULL,
      off_since TEXT NOT NULL,
      off_until TEXT
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS zm_automation_off_stretches_task_idx ON zm_automation_off_stretches(task_id)`;
  yield* ensureLinkTables();
});

const Concurrency = Schema.Literals(["skip", "allow"]);

/** Stored as JSON; every field optional so older rows and hand edits still decode. */
const StoredMeta = Schema.Struct({
  description: Schema.optional(Schema.NullOr(Schema.String)),
  labels: Schema.optional(Schema.Array(Schema.String)),
  family: Schema.optional(Schema.NullOr(Schema.String)),
  desk: Schema.optional(Schema.NullOr(Schema.String)),
  share: Schema.optional(Schema.Literals(["on", "off"])),
  /** The zm project this job is published into; none keeps it on this machine. */
  team: Schema.optional(Schema.NullOr(Schema.String)),
  action: Schema.optional(Schema.Literals(["agent", "run", "report"])),
  run: Schema.optional(Schema.Unknown),
  skills: Schema.optional(Schema.Array(Schema.String)),
  /** What a finished run must have done; the agent answers it with a `DONE:` line. */
  done: Schema.optional(Schema.Array(Schema.String)),
  target: Schema.optional(Schema.NullOr(Schema.String)),
  timeoutMinutes: Schema.optional(Schema.NullOr(Schema.Number)),
  concurrency: Schema.optional(Concurrency),
  /** `catch-up` as written: how late a missed time-of-day firing may still run once. */
  catchUp: Schema.optional(Schema.NullOr(Schema.String)),
  safeOutputs: Schema.optional(Schema.Unknown),
  owner: Schema.optional(Schema.NullOr(Schema.String)),
  /** The bead this job's red reports to: a failure is its signal, not trouble. */
  signal: Schema.optional(Schema.NullOr(Schema.String)),
  /** `digest.every` as written: `<N> runs` or `<N>d`. */
  digest: Schema.optional(Schema.NullOr(Schema.String)),
  /** `approve: owner` of an `action: run` task: a zm ask gates each firing's acquire. */
  approve: Schema.optional(Schema.NullOr(Schema.Literal("owner"))),
  /** The zm project whose repos `{{scope.repos}}` and scope filters read. */
  scope: Schema.optional(Schema.NullOr(Schema.String)),
  /** `on.schedule` as written, and the zone its times are in (null: this server's zone). */
  scheduleText: Schema.optional(Schema.NullOr(Schema.String)),
  scheduleSpec: Schema.optional(Schema.Unknown),
  scheduleTimezone: Schema.optional(Schema.NullOr(Schema.String)),
  /** What the text compiled to when saved: a task that no longer matches was edited elsewhere. */
  compiledSchedule: Schema.optional(Schema.Unknown),
  /** `on.manual: true` with no schedule: stored as a webhook only Run now (or its URL) fires. */
  manual: Schema.optional(Schema.Boolean),
  /** `on.webhook.preset`: the source preset the file's webhook fields refine (zm-eakh.16.3). */
  preset: Schema.optional(Schema.NullOr(Schema.String)),
  /** `on.webhook.session-key`: events whose key renders the same continue one thread. */
  sessionKey: Schema.optional(Schema.NullOr(Schema.String)),
  /** `on.webhook` keys this format does not know, kept for the round trip. */
  webhookExtra: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  /** The body was empty; the task holds a placeholder prompt because T3 requires one. */
  emptyBody: Schema.optional(Schema.Boolean),
  /** A task that starts no agent named no engine; the task holds a placeholder. */
  noEngine: Schema.optional(Schema.Boolean),
  /** `engine-fallback`: engines an agent run moves to, in order, when its engine runs out. */
  engineFallback: Schema.optional(Schema.Array(ModelSelection)),
  /** `settings`: the job's typed settings, each as written (a type Z3 does not know is kept). */
  settings: Schema.optional(Schema.Record(Schema.String, AutomationSetting)),
  /** Frontmatter keys this format does not know, kept so a round trip loses nothing. */
  extra: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
const StoredMetaJson = Schema.fromJsonString(StoredMeta);
const decodeStoredMeta = Schema.decodeUnknownOption(StoredMetaJson);
const encodeStoredMeta = Schema.encodeSync(StoredMetaJson);

export interface AutomationMeta {
  readonly description: string | null;
  readonly labels: ReadonlyArray<string>;
  readonly family: string | null;
  readonly desk: string | null;
  readonly share: "on" | "off";
  readonly team: string | null;
  readonly action: AutomationAction;
  readonly run: unknown;
  readonly skills: ReadonlyArray<string>;
  readonly done: ReadonlyArray<string>;
  readonly target: string | null;
  readonly timeoutMinutes: number | null;
  readonly concurrency: "skip" | "allow";
  readonly catchUp: string | null;
  readonly safeOutputs: unknown;
  readonly owner: string | null;
  readonly signal: string | null;
  readonly digest: string | null;
  readonly approve: "owner" | null;
  readonly scope: string | null;
  readonly scheduleText: string | null;
  readonly scheduleSpec: unknown;
  readonly scheduleTimezone: string | null;
  readonly compiledSchedule: unknown;
  readonly manual: boolean;
  readonly preset: string | null;
  readonly sessionKey: string | null;
  readonly webhookExtra: Readonly<Record<string, unknown>>;
  readonly emptyBody: boolean;
  readonly noEngine: boolean;
  readonly engineFallback: ReadonlyArray<ModelSelection>;
  /** The file's `settings`; an `action: run` script gets their values as `--settings-json`. */
  readonly settings: Readonly<Record<string, AutomationSetting>>;
  readonly extra: Readonly<Record<string, unknown>>;
}

export const DEFAULT_META: AutomationMeta = {
  description: null,
  labels: [],
  family: null,
  desk: null,
  share: "on",
  team: null,
  action: "agent",
  run: undefined,
  skills: [],
  done: [],
  target: null,
  timeoutMinutes: null,
  concurrency: "skip",
  catchUp: null,
  safeOutputs: undefined,
  owner: null,
  signal: null,
  digest: null,
  approve: null,
  scope: null,
  scheduleText: null,
  scheduleSpec: undefined,
  scheduleTimezone: null,
  compiledSchedule: undefined,
  manual: false,
  preset: null,
  sessionKey: null,
  webhookExtra: {},
  emptyBody: false,
  noEngine: false,
  engineFallback: [],
  settings: {},
  extra: {},
};

const decodeMeta = (json: string | null | undefined): AutomationMeta => {
  const stored = json == null ? Option.none() : decodeStoredMeta(json);
  if (Option.isNone(stored)) return DEFAULT_META;
  const value = stored.value;
  // A file saved before `desk`, `share` and `team` were keys kept them in `extra`.
  const { desk: oldDesk, share: oldShare, team: oldTeam, ...extra } = value.extra ?? {};
  const liftDesk = typeof oldDesk === "string" && DESK_SLUG.test(oldDesk);
  const liftShare = ["on", "off", true, false].includes(oldShare as string | boolean);
  const liftTeam = typeof oldTeam === "string" && ZM_PROJECT_SLUG.test(oldTeam);
  return {
    description: value.description ?? null,
    labels: value.labels ?? [],
    family: value.family ?? null,
    desk: value.desk ?? (liftDesk ? (oldDesk as string) : null),
    share: value.share ?? (liftShare && (oldShare === "off" || oldShare === false) ? "off" : "on"),
    team: value.team ?? (liftTeam ? (oldTeam as string) : null),
    action: value.action ?? "agent",
    run: value.run,
    skills: value.skills ?? [],
    done: value.done ?? [],
    target: value.target ?? null,
    timeoutMinutes: value.timeoutMinutes ?? null,
    concurrency: value.concurrency ?? "skip",
    catchUp: value.catchUp ?? null,
    safeOutputs: value.safeOutputs,
    owner: value.owner ?? null,
    signal: value.signal ?? null,
    digest: value.digest ?? null,
    approve: value.approve ?? null,
    scope: value.scope ?? null,
    scheduleText: value.scheduleText ?? null,
    scheduleSpec: value.scheduleSpec,
    scheduleTimezone: value.scheduleTimezone ?? null,
    compiledSchedule: value.compiledSchedule,
    manual: value.manual ?? false,
    preset: value.preset ?? null,
    sessionKey: value.sessionKey ?? null,
    webhookExtra: value.webhookExtra ?? {},
    emptyBody: value.emptyBody ?? false,
    noEngine: value.noEngine ?? false,
    engineFallback: value.engineFallback ?? [],
    settings: value.settings ?? {},
    extra: {
      ...extra,
      ...(oldDesk === undefined || liftDesk ? {} : { desk: oldDesk }),
      ...(oldShare === undefined || liftShare ? {} : { share: oldShare }),
      ...(oldTeam === undefined || liftTeam ? {} : { team: oldTeam }),
    },
  };
};

const encodeMeta = (meta: AutomationMeta): string => encodeStoredMeta(meta);

export interface MetaRow {
  readonly meta: AutomationMeta;
  readonly autoPausedAt: string | null;
  readonly healthResetAt: string | null;
  /** When the task's current run of failures began; null while it is not failing. */
  readonly incidentAt: string | null;
  /** When Z3 last rewrote the task's prompt to repair it. */
  readonly repairedAt: string | null;
  /** The fix agent started for the current trouble, until Z3 has read how it ended. */
  readonly fixLane: FixLane | null;
  /** When fix agents started, newest last; only the last day's count against the cap. */
  readonly fixStarts: ReadonlyArray<string>;
  /** The open Decisions ask that stands for a person while no agent is fixing the task. */
  readonly askId: string | null;
  /** Z3 filed that ask itself (its choice `b` turns the job off), not a fix agent. */
  readonly askByZ3: boolean;
  /** An ask the owner answered: the next fix agent reads it and starts past the day's cap. */
  readonly answeredAskId: string | null;
  /** Where the streak a fix agent last took began: one agent per flip to failing. */
  readonly healFlip: string | null;
  /** That failure's first line: the same failure flipping again gets no second agent. */
  readonly healKey: string | null;
  /** A live bead someone works on holds the failure; Z3 waits for it to close. */
  readonly heldBy: string | null;
  /** The file's `signal` bead, found closed: its red is trouble again. */
  readonly signalClosed: string | null;
  /** When Z3 asked about the current run of no-ops; null until it does, and after an acted run. */
  readonly noopNotifiedAt: string | null;
}

export interface FixLane {
  readonly threadId: string;
  readonly messageId: string;
  readonly startedAt: string;
  readonly answeredAskId: string | null;
}

interface MetaDbRow {
  readonly task_id: string;
  readonly meta_json: string;
  readonly auto_paused_at: string | null;
  readonly health_reset_at: string | null;
  readonly incident_at: string | null;
  readonly repaired_at: string | null;
  readonly fix_thread_id: string | null;
  readonly fix_message_id: string | null;
  readonly fix_started_at: string | null;
  readonly fix_answer_ask_id: string | null;
  readonly fix_starts_json: string | null;
  readonly ask_id: string | null;
  readonly ask_by_z3: string | null;
  readonly answered_ask_id: string | null;
  readonly heal_flip: string | null;
  readonly heal_key: string | null;
  readonly held_by: string | null;
  readonly signal_closed: string | null;
  readonly noop_notified_at: string | null;
}

const StartsJson = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeStarts = Schema.decodeUnknownOption(StartsJson);
const encodeStarts = Schema.encodeSync(StartsJson);

const toMetaRow = (row: MetaDbRow | undefined): MetaRow => ({
  meta: decodeMeta(row?.meta_json),
  autoPausedAt: row?.auto_paused_at ?? null,
  healthResetAt: row?.health_reset_at ?? null,
  incidentAt: row?.incident_at ?? null,
  repairedAt: row?.repaired_at ?? null,
  fixLane:
    row?.fix_thread_id != null && row.fix_message_id != null && row.fix_started_at != null
      ? {
          threadId: row.fix_thread_id,
          messageId: row.fix_message_id,
          startedAt: row.fix_started_at,
          answeredAskId: row.fix_answer_ask_id ?? null,
        }
      : null,
  fixStarts:
    row?.fix_starts_json == null
      ? []
      : Option.getOrElse(decodeStarts(row.fix_starts_json), () => []),
  askId: row?.ask_id ?? null,
  askByZ3: row?.ask_by_z3 === "1",
  answeredAskId: row?.answered_ask_id ?? null,
  healFlip: row?.heal_flip ?? null,
  healKey: row?.heal_key ?? null,
  heldBy: row?.held_by ?? null,
  signalClosed: row?.signal_closed ?? null,
  noopNotifiedAt: row?.noop_notified_at ?? null,
});

export const readMeta = Effect.fn("zm.automations.readMeta")(function* (taskId: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<MetaDbRow>`SELECT * FROM zm_automation_meta WHERE task_id = ${taskId}`;
  return toMetaRow(rows[0]);
});

/** A task with no row yet. */
export const EMPTY_META_ROW: MetaRow = toMetaRow(undefined);

export const readAllMeta = Effect.fn("zm.automations.readAllMeta")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<MetaDbRow>`SELECT * FROM zm_automation_meta`;
  return new Map(rows.map((row) => [row.task_id, toMetaRow(row)]));
});

export const writeMeta = Effect.fn("zm.automations.writeMeta")(function* (
  taskId: string,
  meta: AutomationMeta,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`
        INSERT INTO zm_automation_meta (task_id, meta_json) VALUES (${taskId}, ${encodeMeta(meta)})
        ON CONFLICT (task_id) DO UPDATE SET meta_json = excluded.meta_json
      `;
      // `share: off`: nothing waiting for the desk leaves the home, and the forward loop learns of
      // it even when the file is back on before it looks.
      const now = DateTime.formatIso(yield* DateTime.now);
      if (meta.share === "off") {
        yield* dropPending(taskId);
        yield* sql`
          INSERT INTO zm_automation_forward (task_id, zm_sharing, off_count) VALUES (${taskId}, 'on', 1)
          ON CONFLICT (task_id) DO UPDATE SET off_count = off_count + 1
        `;
        yield* openOffStretch(taskId, "file", now);
      } else {
        // Only the file's own stretch: zm's off holds until zm's share answers.
        yield* sql`
          UPDATE zm_automation_off_stretches SET off_until = ${now}
          WHERE task_id = ${taskId} AND source = 'file' AND off_until IS NULL
        `;
      }
    }),
  );
});

/** Sets only a job's `team`, with none of a file save's side effects. */
export const setTeam = Effect.fn("zm.automations.setTeam")(function* (
  taskId: string,
  team: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const { meta } = yield* readMeta(taskId);
  yield* sql`
    INSERT INTO zm_automation_meta (task_id, meta_json) VALUES (${taskId}, ${encodeMeta({ ...meta, team })})
    ON CONFLICT (task_id) DO UPDATE SET meta_json = excluded.meta_json
  `;
});

export const markAutoPaused = Effect.fn("zm.automations.markAutoPaused")(function* (
  taskId: string,
  at: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO zm_automation_meta (task_id, meta_json, auto_paused_at)
    VALUES (${taskId}, ${encodeMeta(DEFAULT_META)}, ${at})
    ON CONFLICT (task_id) DO UPDATE SET auto_paused_at = excluded.auto_paused_at
  `;
});

export const setIncident = Effect.fn("zm.automations.setIncident")(function* (
  taskId: string,
  at: string | null,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO zm_automation_meta (task_id, meta_json, incident_at)
    VALUES (${taskId}, ${encodeMeta(DEFAULT_META)}, ${at})
    ON CONFLICT (task_id) DO UPDATE SET incident_at = excluded.incident_at,
      answered_ask_id = CASE WHEN excluded.incident_at IS NULL THEN NULL
        ELSE zm_automation_meta.answered_ask_id END
  `;
});

export const markRepaired = Effect.fn("zm.automations.markRepaired")(function* (
  taskId: string,
  at: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO zm_automation_meta (task_id, meta_json, repaired_at)
    VALUES (${taskId}, ${encodeMeta(DEFAULT_META)}, ${at})
    ON CONFLICT (task_id) DO UPDATE SET repaired_at = excluded.repaired_at
  `;
});

/**
 * A fix agent is about to start: it counts against the day's cap even if its launch fails, so a
 * broken launch is not retried every pass, and it uses up the owner's answer it carries.
 */
export const recordFixAttempt = Effect.fn("zm.automations.recordFixAttempt")(function* (
  taskId: string,
  starts: ReadonlyArray<string>,
  flip: { readonly at: string; readonly key: string },
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO zm_automation_meta (task_id, meta_json, fix_starts_json, heal_flip, heal_key)
    VALUES (${taskId}, ${encodeMeta(DEFAULT_META)}, ${encodeStarts(starts)}, ${flip.at}, ${flip.key})
    ON CONFLICT (task_id) DO UPDATE SET
      fix_starts_json = excluded.fix_starts_json, answered_ask_id = NULL,
      heal_flip = excluded.heal_flip, heal_key = excluded.heal_key
  `;
});

/**
 * A fix agent the network cut off: its start is taken back, its flip is free for the next, and
 * the owner's answer it carried goes to the next.
 */
export const refundFixAttempt = Effect.fn("zm.automations.refundFixAttempt")(function* (
  taskId: string,
  starts: ReadonlyArray<string>,
  answered: string | null,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE zm_automation_meta SET fix_starts_json = ${encodeStarts(starts)}, heal_flip = NULL,
      answered_ask_id = COALESCE(${answered}, answered_ask_id)
    WHERE task_id = ${taskId}
  `;
});

/** A flip Z3 handled without an agent (a repeat of a failure one took, or a signal's report). */
export const markFlip = Effect.fn("zm.automations.markFlip")(function* (
  taskId: string,
  flip: string | null,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO zm_automation_meta (task_id, meta_json, heal_flip)
    VALUES (${taskId}, ${encodeMeta(DEFAULT_META)}, ${flip})
    ON CONFLICT (task_id) DO UPDATE SET heal_flip = excluded.heal_flip
  `;
});

/**
 * The bead holding the task's failure (null: none). Its holder closing it ends the hold and
 * forgets the failure agents took, so the job gets an agent again if it still fails.
 */
export const setHeldBy = Effect.fn("zm.automations.setHeldBy")(function* (
  taskId: string,
  bead: string | null,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO zm_automation_meta (task_id, meta_json, held_by)
    VALUES (${taskId}, ${encodeMeta(DEFAULT_META)}, ${bead})
    ON CONFLICT (task_id) DO UPDATE SET held_by = excluded.held_by,
      heal_flip = CASE WHEN excluded.held_by IS NULL THEN NULL ELSE zm_automation_meta.heal_flip END,
      heal_key = CASE WHEN excluded.held_by IS NULL THEN NULL ELSE zm_automation_meta.heal_key END
  `;
});

/**
 * The `signal` bead was found closed (null: open again, or none). Closed while the job is red,
 * the reported flip is forgotten, so it is trouble an agent takes.
 */
export const setSignalClosed = Effect.fn("zm.automations.setSignalClosed")(function* (
  taskId: string,
  bead: string | null,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE zm_automation_meta
    SET signal_closed = ${bead},
        heal_flip = CASE WHEN ${bead} IS NULL THEN heal_flip ELSE NULL END
    WHERE task_id = ${taskId}
  `;
});

/** The fix agent started: it is the task's lane until Z3 reads how it ended. */
export const startFixLane = Effect.fn("zm.automations.startFixLane")(function* (
  taskId: string,
  lane: FixLane,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE zm_automation_meta
    SET fix_thread_id = ${lane.threadId}, fix_message_id = ${lane.messageId},
        fix_started_at = ${lane.startedAt}, fix_answer_ask_id = ${lane.answeredAskId}
    WHERE task_id = ${taskId}
  `;
});

/** Z3 read how the lane ended. */
export const endFixLane = Effect.fn("zm.automations.endFixLane")(function* (taskId: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE zm_automation_meta
    SET fix_thread_id = NULL, fix_message_id = NULL, fix_started_at = NULL,
      fix_answer_ask_id = NULL
    WHERE task_id = ${taskId}
  `;
});

/** The ask standing for a person (null: none open); `answered` hands one to the next lane. */
export const setAsk = Effect.fn("zm.automations.setAsk")(function* (
  taskId: string,
  askId: string | null,
  options: { readonly answered?: string | null; readonly byZ3?: boolean } = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const byZ3 = options.byZ3 === true ? "1" : null;
  const answered = options.answered ?? null;
  yield* sql`
    INSERT INTO zm_automation_meta (task_id, meta_json, ask_id, ask_by_z3, answered_ask_id)
    VALUES (${taskId}, ${encodeMeta(DEFAULT_META)}, ${askId}, ${byZ3}, ${answered})
    ON CONFLICT (task_id) DO UPDATE SET
      ask_id = excluded.ask_id, ask_by_z3 = excluded.ask_by_z3,
      answered_ask_id = COALESCE(excluded.answered_ask_id, zm_automation_meta.answered_ask_id)
  `;
});

/**
 * The trouble is over by a decision, not a success: a person paused the task, or a fix agent
 * retired it. Its failures so far stop counting, and nothing stands for it any more.
 */
export const closeIncident = Effect.fn("zm.automations.closeIncident")(function* (taskId: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE zm_automation_meta
    SET auto_paused_at = NULL, incident_at = NULL, ask_id = NULL, answered_ask_id = NULL,
        held_by = NULL,
        health_reset_at = COALESCE(
          (SELECT MAX(started_at) FROM zm_automation_runs WHERE task_id = ${taskId}),
          health_reset_at
        )
    WHERE task_id = ${taskId}
  `;
});

/** A recovered job's stored answer is about trouble that has passed: it starts no later agent. */
export const forgetAnswer = Effect.fn("zm.automations.forgetAnswer")(function* (taskId: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE zm_automation_meta SET answered_ask_id = NULL WHERE task_id = ${taskId}`;
});

/** A person turned an auto-paused task back on: runs so far no longer count against it. */
export const resetHealth = Effect.fn("zm.automations.resetHealth")(function* (taskId: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE zm_automation_meta
    SET auto_paused_at = NULL,
        incident_at = NULL,
        health_reset_at = (SELECT MAX(started_at) FROM zm_automation_runs WHERE task_id = ${taskId})
    WHERE task_id = ${taskId} AND auto_paused_at IS NOT NULL
  `;
});

const FAILED_STATUSES: ReadonlySet<AutomationRunStatus> = new Set(["failed", "expired", "lost"]);

interface RunDbRow {
  readonly run_id: string;
  readonly task_id: string;
  readonly trigger: string;
  readonly status: string;
  readonly started_at: string;
  readonly ended_at: string | null;
  readonly thread_id: string | null;
  readonly message_id: string | null;
  readonly result: string | null;
  readonly error: string | null;
  readonly url: string | null;
  readonly created_by: string | null;
  readonly target_handle: string | null;
  readonly target_project: string | null;
  readonly target_request_id: string | null;
  readonly target_acquire: string | null;
  readonly target_ask: string | null;
  readonly engine: string | null;
  readonly engine_attempts: string | null;
  readonly outcome: string | null;
  readonly outcome_line?: string | null;
  readonly settings?: string | null;
}

const EngineAttempt = Schema.Struct({ engine: Schema.String, reason: Schema.String });
type EngineAttempt = typeof EngineAttempt.Type;
const AttemptsJson = Schema.fromJsonString(Schema.Array(EngineAttempt));
const decodeAttempts = Schema.decodeUnknownOption(AttemptsJson);
const encodeAttempts = Schema.encodeSync(AttemptsJson);
const BlocksJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeRunSettings = Schema.decodeUnknownOption(BlocksJson);
const encodeBlocksJson = Schema.encodeSync(BlocksJson);

export interface StoredRun extends AutomationRun {
  readonly messageId: string | null;
  /** An `action: run` row's zm run target handle (`run:<binding>/<id>`). */
  readonly targetHandle: string | null;
  /** The zm project the run was started in, when the target named one. */
  readonly targetProject: string | null;
  /** Set while acquire's answer was lost: settle asks again with it to learn the handle. */
  readonly targetRequestId: string | null;
  /** The acquire call's payload as first made, for a pending row's retry. */
  readonly targetAcquire: string | null;
  /** The zm ask an `approve: owner` firing waits on; null once decided (or never gated). */
  readonly targetAsk: string | null;
  readonly fellBackFrom: ReadonlyArray<EngineAttempt>;
  /** The outcome judge's plain sentence about what an agent run did; never its own words. */
  readonly outcomeLine?: string | null;
}

const OUTCOMES: ReadonlySet<string> = new Set(["acted", "noop", "held"]);
const TRIGGERS: ReadonlySet<string> = new Set(["scheduled", "manual", "webhook", "report"]);
const STATUSES: ReadonlySet<string> = new Set([
  "running",
  "succeeded",
  "failed",
  "expired",
  "skipped",
  "lost",
]);

const toRun = (row: RunDbRow): StoredRun => ({
  id: row.run_id,
  taskId: row.task_id,
  trigger: TRIGGERS.has(row.trigger) ? (row.trigger as AutomationRunTrigger) : "unknown",
  status: STATUSES.has(row.status) ? (row.status as AutomationRunStatus) : "lost",
  startedAt: row.started_at,
  endedAt: row.ended_at,
  threadId: row.thread_id,
  messageId: row.message_id,
  targetHandle: row.target_handle,
  targetProject: row.target_project,
  targetRequestId: row.target_request_id,
  targetAcquire: row.target_acquire,
  targetAsk: row.target_ask,
  result: row.result,
  error: row.error,
  url: row.url,
  createdBy: row.created_by,
  engine: row.engine,
  fellBackFrom:
    row.engine_attempts == null
      ? []
      : Option.getOrElse(decodeAttempts(row.engine_attempts), () => []),
  outcome:
    row.outcome !== null && OUTCOMES.has(row.outcome)
      ? (row.outcome as AutomationRunOutcome)
      : null,
  outcomeLine: row.outcome_line ?? null,
  settings: row.settings == null ? null : Option.getOrNull(decodeRunSettings(row.settings)),
});

export const publicRun = ({
  messageId: _messageId,
  targetHandle: _targetHandle,
  targetProject: _targetProject,
  targetRequestId: _targetRequestId,
  targetAcquire: _targetAcquire,
  targetAsk: _targetAsk,
  outcomeLine: _outcomeLine,
  fellBackFrom,
  outcome,
  settings,
  ...run
}: StoredRun): AutomationRun => ({
  ...run,
  ...(fellBackFrom.length === 0 ? {} : { fellBackFrom }),
  ...(outcome == null ? {} : { outcome }),
  ...(settings == null ? {} : { settings }),
});

/** One line, short enough for a list row. */
const oneLine = (text: string | null | undefined, max = 200): string | null => {
  if (text == null) return null;
  const line =
    text
      .split("\n")
      // An agent's last message is Markdown; a row shows the words, not "## " or "- ".
      .map((part) => part.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|>\s*)?/, "").trim())
      .find((part) => part.length > 0) ?? "";
  if (line.length === 0) return null;
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

export interface NewRun {
  readonly taskId: string;
  /** The task's createdBy, for usage attribution (zm-eakh.16.11). */
  readonly createdBy: string;
  readonly trigger: AutomationRunTrigger;
  readonly status: AutomationRunStatus;
  readonly startedAt: string;
  readonly endedAt?: string | null;
  readonly threadId?: string | null;
  readonly messageId?: string | null;
  readonly result?: string | null;
  readonly error?: string | null;
  readonly url?: string | null;
  /** The rendered `session-key`, hashed; the thread a later event with it continues. */
  readonly sessionKey?: string | null;
  readonly targetHandle?: string | null;
  readonly targetProject?: string | null;
  readonly targetRequestId?: string | null;
  readonly targetAcquire?: string | null;
  readonly targetAsk?: string | null;
  readonly engine?: string | null;
  /** The `{key: value}` settings handed to the script, as JSON (`settingsJsonOf`). */
  readonly settings?: string | null;
}

const runIdFor = (taskId: string, startedAt: string) => `run:${taskId}:${startedAt}`;

/**
 * One row per firing. A second record of the same firing is ignored, except that the hooks'
 * record replaces one `reconcile` wrote from the task alone (trigger `unknown`).
 */
export const insertRun = Effect.fn("zm.automations.insertRun")(function* (run: NewRun) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO zm_automation_runs (
      run_id, task_id, trigger, status, started_at, ended_at, thread_id, message_id, result, error, url,
      created_by, session_key, target_handle, target_project, target_request_id,
      target_acquire, target_ask, engine, settings
    ) VALUES (
      ${runIdFor(run.taskId, run.startedAt)}, ${run.taskId}, ${run.trigger}, ${run.status},
      ${run.startedAt}, ${run.endedAt ?? null}, ${run.threadId ?? null}, ${run.messageId ?? null},
      ${oneLine(run.result)}, ${oneLine(run.error, 500)}, ${run.url ?? null}, ${run.createdBy},
      ${run.sessionKey ?? null}, ${run.targetHandle ?? null}, ${run.targetProject ?? null},
      ${run.targetRequestId ?? null}, ${run.targetAcquire ?? null}, ${run.targetAsk ?? null},
      ${run.engine ?? null}, ${run.settings ?? null}
    )
    ON CONFLICT (run_id) DO UPDATE SET
      trigger = excluded.trigger, status = excluded.status, ended_at = excluded.ended_at,
      thread_id = excluded.thread_id, message_id = excluded.message_id,
      result = excluded.result, error = excluded.error, url = excluded.url,
      created_by = excluded.created_by, session_key = excluded.session_key,
      target_handle = excluded.target_handle, target_project = excluded.target_project,
      target_request_id = excluded.target_request_id,
      target_acquire = excluded.target_acquire, target_ask = excluded.target_ask,
      engine = excluded.engine, settings = excluded.settings, counted = 0, shared = NULL
    WHERE zm_automation_runs.trigger = 'unknown' AND excluded.trigger <> 'unknown'
  `;
});

/** The live thread an earlier event with this session key started, or null to start one. */
export const sessionThread = Effect.fn("zm.automations.sessionThread")(function* (
  taskId: string,
  sessionKey: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly thread_id: string }>`
    SELECT runs.thread_id FROM zm_automation_runs AS runs
    JOIN orchestration_v2_projection_threads AS threads ON threads.thread_id = runs.thread_id
    WHERE runs.task_id = ${taskId} AND runs.session_key = ${sessionKey}
      AND threads.deleted_at IS NULL
    ORDER BY runs.started_at DESC LIMIT 1
  `;
  return rows[0]?.thread_id ?? null;
});

export const finishRun = Effect.fn("zm.automations.finishRun")(function* (input: {
  readonly runId: string;
  readonly status: AutomationRunStatus;
  readonly endedAt: string;
  readonly result: string | null;
  readonly error: string | null;
  /** The model the turn ran on, when the thread says; null keeps the one recorded. */
  readonly engine?: string | null;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE zm_automation_runs
    SET status = ${input.status}, ended_at = ${input.endedAt},
        result = ${oneLine(input.result)}, error = ${oneLine(input.error, 500)},
        engine = COALESCE(${input.engine ?? null}, engine)
    WHERE run_id = ${input.runId} AND status = 'running'
  `;
});

/** A continuation in the run's thread carries it on: the row settles by that turn. */
export const followRun = Effect.fn("zm.automations.followRun")(function* (
  runId: string,
  fromMessageId: string,
  messageId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE zm_automation_runs SET message_id = ${messageId}
    WHERE run_id = ${runId} AND status = 'running' AND message_id = ${fromMessageId}
  `;
});

/**
 * The run moved to its next engine in a fresh thread: it settles by that thread from now on.
 * False: the row ended, or another pass moved it, meanwhile.
 */
export const fallBack = Effect.fn("zm.automations.fallBack")(function* (input: {
  readonly runId: string;
  readonly fromMessageId: string;
  readonly threadId: string;
  readonly messageId: string;
  readonly engine: string;
  readonly attempts: ReadonlyArray<EngineAttempt>;
}) {
  const sql = yield* SqlClient.SqlClient;
  const changed = yield* sql<{ readonly run_id: string }>`
    UPDATE zm_automation_runs
    SET thread_id = ${input.threadId}, message_id = ${input.messageId}, engine = ${input.engine},
        engine_attempts = ${encodeAttempts(input.attempts)}
    WHERE run_id = ${input.runId} AND status = 'running' AND message_id = ${input.fromMessageId}
    RETURNING run_id
  `;
  return changed.length > 0;
});

/** A pending run learned its handle: it settles by status from now on. False: it had ended. */
export const setRunHandle = Effect.fn("zm.automations.setRunHandle")(function* (
  runId: string,
  handle: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const changed = yield* sql<{ readonly run_id: string }>`
    UPDATE zm_automation_runs
    SET target_handle = ${handle}, target_request_id = NULL, target_acquire = NULL,
        result = ${`Started ${handle}`}
    WHERE run_id = ${runId} AND status = 'running'
    RETURNING run_id
  `;
  return changed.length > 0;
});

/** `target_ask` while the firing is still opening its ask: the row exists before zm is called. */
export const ASK_OPENING = "opening";

/** The ask opened: the row waits on it. False: the row ended meanwhile, so the ask is unwanted. */
export const setRunAsk = Effect.fn("zm.automations.setRunAsk")(function* (
  runId: string,
  askId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const changed = yield* sql<{ readonly run_id: string }>`
    UPDATE zm_automation_runs
    SET target_ask = ${askId}, result = 'Waiting for the owner to approve this run.'
    WHERE run_id = ${runId} AND status = 'running' AND target_ask = ${ASK_OPENING}
    RETURNING run_id
  `;
  return changed.length > 0;
});

/** One row by id, or null. */
export const getRun = Effect.fn("zm.automations.getRun")(function* (runId: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<RunDbRow>`SELECT * FROM zm_automation_runs WHERE run_id = ${runId}`;
  return rows[0] === undefined ? null : toRun(rows[0]);
});

/** The id a firing's row gets. */
export const runIdOf = runIdFor;

/**
 * The owner approved: the row is a running run from `now` on (its time limit counts from the
 * approval, not the firing). False: the row ended meanwhile.
 */
export const startApprovedRun = Effect.fn("zm.automations.startApprovedRun")(function* (
  runId: string,
  handle: string,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const changed = yield* sql<{ readonly run_id: string }>`
    UPDATE zm_automation_runs
    SET target_handle = ${handle}, target_ask = NULL, target_acquire = NULL, started_at = ${now},
        result = ${`Started ${handle}`}
    WHERE run_id = ${runId} AND status = 'running' AND target_ask IS NOT NULL
    RETURNING run_id
  `;
  return changed.length > 0;
});

/** Approved, but zm did not say whether acquire started: settle asks again by request id. */
export const pendApprovedRun = Effect.fn("zm.automations.pendApprovedRun")(function* (
  runId: string,
  requestId: string,
  now: string,
  zmSaid: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const result = `Waiting for zm to confirm the run started. zm said: ${zmSaid}`;
  yield* sql`
    UPDATE zm_automation_runs
    SET target_request_id = ${requestId}, target_ask = NULL, started_at = ${now},
        result = ${result}
    WHERE run_id = ${runId} AND status = 'running' AND target_ask IS NOT NULL
  `;
});

export const runningRuns = Effect.fn("zm.automations.runningRuns")(function* (taskId?: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows =
    taskId === undefined
      ? yield* sql<RunDbRow>`SELECT * FROM zm_automation_runs WHERE status = 'running'`
      : yield* sql<RunDbRow>`SELECT * FROM zm_automation_runs WHERE status = 'running' AND task_id = ${taskId}`;
  return rows.map(toRun);
});

export const listRuns = Effect.fn("zm.automations.listRuns")(function* (
  taskId: string,
  limit: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<RunDbRow>`
    SELECT * FROM zm_automation_runs WHERE task_id = ${taskId}
    ORDER BY started_at DESC LIMIT ${limit}
  `;
  return rows.map(toRun);
});

/** The newest runs a streak can read: not skips, not manual runs, newest first. */
export const streakRuns = Effect.fn("zm.automations.streakRuns")(function* (
  taskId: string,
  limit: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<RunDbRow>`
    SELECT * FROM zm_automation_runs
    WHERE task_id = ${taskId} AND status != 'skipped' AND trigger != 'manual'
    ORDER BY started_at DESC LIMIT ${limit}
  `;
  return rows.map(toRun);
});

/** The newest `perTask` runs of every task, newest first. */
export const recentRuns = Effect.fn("zm.automations.recentRuns")(function* (perTask: number) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<RunDbRow>`
    SELECT * FROM (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY task_id ORDER BY started_at DESC) AS position
      FROM zm_automation_runs
    ) WHERE position <= ${perTask}
    ORDER BY task_id, started_at DESC
  `;
  const byTask = new Map<string, StoredRun[]>();
  for (const row of rows) {
    const runs = byTask.get(row.task_id) ?? [];
    runs.push(toRun(row));
    byTask.set(row.task_id, runs);
  }
  return byTask;
});

/** The agent's last message in a run's turn, in full; null for a run with no thread. */
export const finalReply = Effect.fn("zm.automations.finalReply")(function* (run: StoredRun) {
  if (run.threadId === null || run.messageId === null) return null;
  const sql = yield* SqlClient.SqlClient;
  const [last] = yield* sql<{ readonly text: string | null }>`
    SELECT json_extract(m.payload_json, '$.text') AS text
    FROM orchestration_v2_projection_messages m
    JOIN orchestration_v2_projection_runs r ON r.run_id = m.run_id
    WHERE r.thread_id = ${run.threadId}
      AND json_extract(r.payload_json, '$.userMessageId') = ${run.messageId}
      AND m.role = 'assistant'
    ORDER BY m.created_at DESC, m.message_id DESC LIMIT 1
  `;
  return last?.text ?? null;
});

/**
 * Agent runs the outcome judge has not read: succeeded on a schedule or webhook since `since`,
 * with a reply to read, oldest first. `action: run` and reporting jobs start no agent.
 */
export const unjudgedRuns = Effect.fn("zm.automations.unjudgedRuns")(function* (
  since: string,
  limit: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<RunDbRow>`
    SELECT runs.* FROM zm_automation_runs AS runs
    LEFT JOIN zm_automation_meta AS meta ON meta.task_id = runs.task_id
    WHERE runs.status = 'succeeded' AND runs.outcome IS NULL AND runs.message_id IS NOT NULL
      AND runs.trigger IN ('scheduled', 'webhook') AND runs.ended_at >= ${since}
      AND COALESCE(json_extract(meta.meta_json, '$.action'), 'agent') = 'agent'
    ORDER BY runs.ended_at ASC LIMIT ${limit}
  `;
  return rows.map(toRun);
});

export const setOutcome = Effect.fn("zm.automations.setOutcome")(function* (
  runId: string,
  outcome: AutomationRunOutcome,
  line: string | null = null,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE zm_automation_runs SET outcome = ${outcome}, outcome_line = ${line} WHERE run_id = ${runId}
  `;
});

export const setNoopNotified = Effect.fn("zm.automations.setNoopNotified")(function* (
  taskId: string,
  at: string | null,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO zm_automation_meta (task_id, meta_json, noop_notified_at)
    VALUES (${taskId}, ${encodeMeta(DEFAULT_META)}, ${at})
    ON CONFLICT (task_id) DO UPDATE SET noop_notified_at = excluded.noop_notified_at
  `;
});

/** Ended runs (not skips) that ended after `since`, newest first. */
export const runsEndedSince = Effect.fn("zm.automations.runsEndedSince")(function* (
  taskId: string,
  since: string | null,
  limit: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<RunDbRow>`
    SELECT * FROM zm_automation_runs
    WHERE task_id = ${taskId} AND status NOT IN ('running', 'skipped')
      AND (${since} IS NULL OR ended_at > ${since})
    ORDER BY started_at DESC LIMIT ${limit}
  `;
  return rows.map(toRun);
});

const DigestJson = Schema.fromJsonString(AutomationDigest);
const decodeDigest = Schema.decodeUnknownOption(DigestJson);
const encodeDigest = Schema.encodeSync(DigestJson);

export const insertDigest = Effect.fn("zm.automations.insertDigest")(function* (
  taskId: string,
  digest: AutomationDigest,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT OR REPLACE INTO zm_automation_digests (task_id, created_at, digest_json)
    VALUES (${taskId}, ${digest.at}, ${encodeDigest(digest)})
  `;
});

/** Each task's newest digest. */
export const latestDigests = Effect.fn("zm.automations.latestDigests")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly task_id: string; readonly digest_json: string }>`
    SELECT task_id, digest_json FROM (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY task_id ORDER BY created_at DESC) AS position
      FROM zm_automation_digests
    ) WHERE position = 1
  `;
  const latest = new Map<string, AutomationDigest>();
  for (const row of rows) {
    const digest = decodeDigest(row.digest_json);
    if (Option.isSome(digest)) latest.set(row.task_id, digest.value);
  }
  return latest;
});

/** Terminal runs that health has not looked at yet; marks them looked at. */
export const takeUncountedTasks = Effect.fn("zm.automations.takeUncountedTasks")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly task_id: string }>`
    UPDATE zm_automation_runs SET counted = 1
    WHERE counted = 0 AND status NOT IN ('running', 'skipped')
    RETURNING task_id
  `;
  return [...new Set(rows.map((row) => row.task_id))];
});

/** The failures in a row, ignoring offline errors, skips and runs before a health reset. */
export const failingStreak = <Run extends AutomationRun>(
  runs: ReadonlyArray<Run>,
  healthResetAt: string | null,
): ReadonlyArray<Run> => {
  const streak: Run[] = [];
  for (const run of runs) {
    if (healthResetAt !== null && run.startedAt <= healthResetAt) break;
    if (run.status === "running" || run.status === "skipped") continue;
    if (run.status === "failed" && isOfflineError(run.error)) continue;
    if (!FAILED_STATUSES.has(run.status)) break;
    streak.push(run);
  }
  return streak;
};

export const failureStreak = (
  runs: ReadonlyArray<AutomationRun>,
  healthResetAt: string | null,
): number => failingStreak(runs, healthResetAt).length;

/**
 * Judged agent runs in a row that found nothing, newest first, whatever fired them. An acted or
 * failed run ends it; skips, manual runs and unjudged or held runs are stepped over.
 */
export const noopStreak = (runs: ReadonlyArray<AutomationRun>): number => {
  let streak = 0;
  for (const run of runs) {
    if (run.status === "running" || run.status === "skipped" || run.trigger === "manual") continue;
    if (FAILED_STATUSES.has(run.status)) break;
    if (run.outcome === "acted") break;
    if (run.outcome === "noop") streak += 1;
  }
  return streak;
};

/** The file's `noop: expected`: a job that is meant to find nothing most runs is never asked about. */
export const noopExpected = (meta: AutomationMeta) => meta.extra["noop"] === "expected";

/** The newest settled run since a health reset failed offline: degraded, but not toward a pause. */
export const failingOffline = (
  runs: ReadonlyArray<AutomationRun>,
  healthResetAt: string | null,
): boolean => {
  for (const run of runs) {
    if (healthResetAt !== null && run.startedAt <= healthResetAt) return false;
    if (run.status === "running" || run.status === "skipped") continue;
    return run.status === "failed" && isOfflineError(run.error);
  }
  return false;
};

export const healthOf = (input: {
  readonly enabled: boolean;
  readonly failureStreak: number;
  readonly offline: boolean;
}): AutomationHealth =>
  !input.enabled ? "paused" : input.failureStreak > 0 || input.offline ? "degraded" : "healthy";

export const shouldAutoPause = (input: {
  readonly enabled: boolean;
  readonly action: AutomationAction;
  readonly failureStreak: number;
  /** Z3 repaired it within the day: its first failure pauses it again. */
  readonly repairedRecently: boolean;
  /** Its red is a report to a bead (`signal`). */
  readonly signal: boolean;
}) =>
  // A reporting job runs elsewhere, and a signal job's red is its report: pausing either would
  // only drop its reports.
  input.enabled &&
  input.action !== "report" &&
  !input.signal &&
  input.failureStreak >= (input.repairedRecently ? 1 : AUTO_PAUSE_AFTER_FAILURES);

const RUNS_KEPT_PER_TASK = 200;
const DIGESTS_KEPT_PER_TASK = 10;
/** Feed patches a job keeps waiting when nothing forwards them. */
const PENDING_PATCHES_KEPT = 200;

/** Drops rows of deleted tasks and old runs; a linked task's row may be lost and rebuilt. */
export const sweep = Effect.fn("zm.automations.sweep")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM zm_automation_runs WHERE task_id NOT IN (SELECT task_id FROM scheduled_tasks)
    AND task_id NOT IN (SELECT task_id FROM zm_automation_links)`;
  yield* sql`DELETE FROM zm_automation_meta WHERE task_id NOT IN (SELECT task_id FROM scheduled_tasks)
    AND task_id NOT IN (SELECT task_id FROM zm_automation_links)`;
  yield* sql`DELETE FROM zm_automation_digests WHERE task_id NOT IN (SELECT task_id FROM scheduled_tasks)
    AND task_id NOT IN (SELECT task_id FROM zm_automation_links)`;
  yield* sql`DELETE FROM zm_automation_pending_runs WHERE task_id NOT IN (SELECT task_id FROM scheduled_tasks)
    AND task_id NOT IN (SELECT task_id FROM zm_automation_links)`;
  yield* sql`DELETE FROM zm_automation_pending_blocks WHERE task_id NOT IN (SELECT task_id FROM scheduled_tasks)
    AND task_id NOT IN (SELECT task_id FROM zm_automation_links)`;
  yield* sql`DELETE FROM zm_automation_forward WHERE task_id NOT IN (SELECT task_id FROM scheduled_tasks)
    AND task_id NOT IN (SELECT task_id FROM zm_automation_links)`;
  yield* sql`DELETE FROM zm_automation_off_stretches WHERE task_id NOT IN (SELECT task_id FROM scheduled_tasks)
    AND task_id NOT IN (SELECT task_id FROM zm_automation_links)`;
  // A run's row is built within a day of its end (the share pass looks back 24 h), so a week of
  // closed stretches covers every late one.
  yield* sql`
    DELETE FROM zm_automation_off_stretches
    WHERE off_until IS NOT NULL AND off_until < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')
  `;
  // Nothing drains these for a task with no live link (a home that keeps its definitions in Z3):
  // zm keeps the newest 30 runs, so older ones would never be read, and patches are capped.
  yield* sql`
    DELETE FROM zm_automation_pending_runs WHERE run_id IN (
      SELECT run_id FROM (
        SELECT run_id, ROW_NUMBER() OVER (PARTITION BY task_id ORDER BY queued_at DESC, run_id DESC) AS position
        FROM zm_automation_pending_runs
        WHERE task_id NOT IN (SELECT task_id FROM zm_automation_links WHERE stale = 0)
      ) WHERE position > ${DESK_LIMITS.runsPerPost}
    )
  `;
  yield* sql`
    DELETE FROM zm_automation_pending_blocks WHERE seq IN (
      SELECT seq FROM (
        SELECT seq, ROW_NUMBER() OVER (PARTITION BY task_id ORDER BY seq DESC) AS position
        FROM zm_automation_pending_blocks
        WHERE task_id NOT IN (SELECT task_id FROM zm_automation_links WHERE stale = 0)
      ) WHERE position > ${PENDING_PATCHES_KEPT}
    )
  `;
  yield* sql`
    DELETE FROM zm_automation_digests WHERE (task_id, created_at) IN (
      SELECT task_id, created_at FROM (
        SELECT task_id, created_at,
          ROW_NUMBER() OVER (PARTITION BY task_id ORDER BY created_at DESC) AS position
        FROM zm_automation_digests
      ) WHERE position > ${DIGESTS_KEPT_PER_TASK}
    )
  `;
  yield* sql`
    DELETE FROM zm_automation_runs WHERE run_id IN (
      SELECT run_id FROM (
        SELECT run_id, ROW_NUMBER() OVER (PARTITION BY task_id ORDER BY started_at DESC) AS position
        FROM zm_automation_runs
      ) WHERE position > ${RUNS_KEPT_PER_TASK}
    )
  `;
});

/**
 * Whether a task shares: a task with no row yet shares (its file has no `share`), and a row that
 * no longer decodes does not, since reading it as the default would share a `share: off` job.
 */
export const readShare = Effect.fn("zm.automations.readShare")(function* (taskId: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly meta_json: string }>`
    SELECT meta_json FROM zm_automation_meta WHERE task_id = ${taskId}
  `;
  if (row === undefined) return "on" as const;
  if (Option.isNone(decodeStoredMeta(row.meta_json))) return "off" as const;
  return decodeMeta(row.meta_json).share;
});

/** Starts a stretch the job is off, unless one from the same source is open already. */
const openOffStretch = Effect.fn("zm.automations.openOffStretch")(function* (
  taskId: string,
  source: "file" | "zm",
  since: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO zm_automation_off_stretches (task_id, source, off_since)
    SELECT ${taskId}, ${source}, ${since}
    WHERE NOT EXISTS (
      SELECT 1 FROM zm_automation_off_stretches
      WHERE task_id = ${taskId} AND source = ${source} AND off_until IS NULL
    )
  `;
});

/**
 * zm's sharing has been off since `offAt`: runs that ended since then are marked off and their
 * waiting rows and patches dropped. Anything queued before it waits for sharing to return.
 */
export const markZmOff = Effect.fn("zm.automations.markZmOff")(function* (
  taskId: string,
  offAt: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* openOffStretch(taskId, "zm", offAt);
      yield* sql`
        DELETE FROM zm_automation_pending_runs
        WHERE task_id = ${taskId} AND run_id IN (
          SELECT run_id FROM zm_automation_runs WHERE task_id = ${taskId} AND ended_at >= ${offAt}
        )
      `;
      yield* sql`
        DELETE FROM zm_automation_pending_blocks WHERE task_id = ${taskId} AND queued_at >= ${offAt}
      `;
      yield* sql`
        UPDATE zm_automation_runs SET shared = 'off'
        WHERE task_id = ${taskId} AND shared = 'queued' AND ended_at >= ${offAt}
      `;
    }),
  );
});

/** zm took the home's share: its own off stretch ends. */
export const closeZmOffStretch = Effect.fn("zm.automations.closeZmOffStretch")(function* (
  taskId: string,
  at: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE zm_automation_off_stretches SET off_until = ${at}
    WHERE task_id = ${taskId} AND source = 'zm' AND off_until IS NULL
  `;
});

/** What waits for the desk of a job whose sharing was turned off is dropped. */
const dropPending = Effect.fn("zm.automations.dropPending")(function* (taskId: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM zm_automation_pending_runs WHERE task_id = ${taskId}`;
  yield* sql`DELETE FROM zm_automation_pending_blocks WHERE task_id = ${taskId}`;
});

/**
 * Settled runs since `since` whose shared row is not built yet, oldest first. A succeeded agent
 * run waits for its outcome until `holdUnjudgedSince` (null: never waits; judging is off).
 */
export const unsharedRuns = Effect.fn("zm.automations.unsharedRuns")(function* (input: {
  readonly since: string;
  readonly holdUnjudgedSince: string | null;
  readonly limit: number;
}) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<RunDbRow>`
    SELECT runs.* FROM zm_automation_runs AS runs
    LEFT JOIN zm_automation_meta AS meta ON meta.task_id = runs.task_id
    WHERE runs.shared IS NULL AND runs.status <> 'running' AND runs.ended_at IS NOT NULL
      AND runs.ended_at >= ${input.since}
      AND NOT (
        ${input.holdUnjudgedSince} IS NOT NULL AND runs.ended_at > ${input.holdUnjudgedSince}
        AND runs.status = 'succeeded' AND runs.outcome IS NULL AND runs.message_id IS NOT NULL
        AND runs.trigger IN ('scheduled', 'webhook')
        AND COALESCE(json_extract(meta.meta_json, '$.action'), 'agent') = 'agent'
      )
    ORDER BY runs.ended_at ASC LIMIT ${input.limit}
  `;
  return rows.map(toRun);
});

/**
 * zm-7amz.5.15: a waiting row queued before links were checked can carry any host or path.
 * `keep` answers the link the current rule lets through (null: none); a waiting row loses its
 * `url` when `keep` gives anything else.
 */
export const stripUnshareableUrls = Effect.fn("zm.automations.stripUnshareableUrls")(function* (
  keep: (url: string) => string | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly run_id: string; readonly url: unknown }>`
    SELECT run_id, json_extract(row_json, '$.url') AS url FROM zm_automation_pending_runs
    WHERE json_valid(row_json) AND json_extract(row_json, '$.url') IS NOT NULL
  `;
  for (const row of rows) {
    if (typeof row.url === "string" && keep(row.url) === row.url) continue;
    yield* sql`
      UPDATE zm_automation_pending_runs SET row_json = json_remove(row_json, '$.url')
      WHERE run_id = ${row.run_id}
    `;
  }
});

/**
 * zm-7amz.5.16: a feed patch queued before links were checked can carry an item link a desk may
 * not show. `clean` answers the patch as the current rule lets it through; a waiting patch that
 * differs is rewritten, and one left with no block is dropped.
 */
export const stripUnshareableBlocks = Effect.fn("zm.automations.stripUnshareableBlocks")(function* (
  clean: (blocks: Readonly<Record<string, unknown>>) => Readonly<Record<string, unknown>>,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly seq: number; readonly blocks_json: string }>`
    SELECT seq, blocks_json FROM zm_automation_pending_blocks WHERE json_valid(blocks_json)
  `;
  for (const row of rows) {
    const parsed = decodeRunSettings(row.blocks_json);
    if (Option.isNone(parsed)) continue;
    const next = encodeBlocksJson(clean(parsed.value));
    if (next === encodeBlocksJson(parsed.value)) continue;
    if (next === "{}") {
      yield* sql`DELETE FROM zm_automation_pending_blocks WHERE seq = ${row.seq}`;
    } else {
      yield* sql`UPDATE zm_automation_pending_blocks SET blocks_json = ${next} WHERE seq = ${row.seq}`;
    }
  }
});

export type SharedMark = "queued" | "off" | "invalid";

/**
 * zm-7amz.5.14: rows queued before report summaries were judged carry the raw summary as their
 * result. `raw` is the result the old code built from a run; a waiting row holding it loses it.
 */
export const stripRawReportResults = Effect.fn("zm.automations.stripRawReportResults")(function* (
  raw: (run: StoredRun) => string | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<RunDbRow & { readonly sent_result: unknown }>`
    SELECT runs.*, json_extract(pending.row_json, '$.result') AS sent_result
    FROM zm_automation_pending_runs AS pending
    JOIN zm_automation_runs AS runs ON runs.run_id = pending.run_id
    WHERE runs.trigger = 'report' AND runs.result IS NOT NULL
      AND json_valid(pending.row_json) AND json_extract(pending.row_json, '$.result') IS NOT NULL
  `;
  for (const row of rows) {
    const run = toRun(row);
    if (row.sent_result !== raw(run)) continue;
    yield* sql`
      UPDATE zm_automation_pending_runs SET row_json = json_remove(row_json, '$.result')
      WHERE run_id = ${run.id}
    `;
  }
});

/**
 * Marks a run's shared row built and, while its job is shared, queues `rowJson` for the desk.
 * The share check and the write are one transaction with `writeMeta`'s purge. Answers the mark.
 */
export const queueSharedRun = Effect.fn("zm.automations.queueSharedRun")(function* (input: {
  readonly run: StoredRun;
  /** null: the row did not pass the desk's check. */
  readonly rowJson: string | null;
  readonly at: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const share = yield* readShare(input.run.taskId);
      // A run marked late (its judge, a re-insert) that ended while the job was off stays home.
      const [offWhenEnded] = yield* sql<{ readonly off: number }>`
        SELECT 1 AS off FROM zm_automation_off_stretches
        WHERE task_id = ${input.run.taskId} AND ${input.run.endedAt} >= off_since
          AND (off_until IS NULL OR ${input.run.endedAt} <= off_until)
        LIMIT 1
      `;
      const mark: SharedMark =
        share === "off" || offWhenEnded !== undefined
          ? "off"
          : input.rowJson === null
            ? "invalid"
            : "queued";
      if (mark === "queued" && input.rowJson !== null) {
        yield* sql`
          INSERT INTO zm_automation_pending_runs (run_id, task_id, row_json, queued_at)
          VALUES (${input.run.id}, ${input.run.taskId}, ${input.rowJson}, ${input.at})
          ON CONFLICT (run_id) DO UPDATE SET row_json = excluded.row_json, queued_at = excluded.queued_at
        `;
      }
      yield* sql`UPDATE zm_automation_runs SET shared = ${mark} WHERE run_id = ${input.run.id}`;
      return mark;
    }),
  );
});

/** Queues one feed patch (checked blocks as JSON) while the job is shared; false when it is not. */
export const queueBlocks = Effect.fn("zm.automations.queueBlocks")(function* (input: {
  readonly taskId: string;
  readonly runId: string | null;
  readonly blocksJson: string;
  readonly at: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      if ((yield* readShare(input.taskId)) === "off") return false;
      yield* sql`
        INSERT INTO zm_automation_pending_blocks (task_id, run_id, blocks_json, queued_at)
        VALUES (${input.taskId}, ${input.runId}, ${input.blocksJson}, ${input.at})
      `;
      return true;
    }),
  );
});

/** How many continuations back a thread's newest turn is traced to the run it carries on. */
const CONTINUATION_CHAIN_MAX = 16;

/**
 * The run whose message started the thread's newest turn, while it runs. A continued turn
 * (restart, usage-limit resume, Resume) traces back to its run, ended or not. A person's own
 * later turn, or a thread two tasks run in at once, publishes for no run.
 */
export const runningRunOfThread = Effect.fn("zm.automations.runningRunOfThread")(function* (
  threadId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [running] = yield* sql<{ readonly n: number }>`
    SELECT COUNT(*) AS n FROM zm_automation_runs WHERE thread_id = ${threadId} AND status = 'running'
  `;
  if ((running?.n ?? 0) > 1) return null;
  type Turn = { readonly message_id: string | null; readonly continues: string | null };
  const turnColumns = sql.literal(`json_extract(payload_json, '$.userMessageId') AS message_id,
    COALESCE(json_extract(payload_json, '$.restartContinuationOfRunId'),
      json_extract(payload_json, '$.manualContinuationOfRunId'),
      json_extract(payload_json, '$.usageLimitContinuationOfRunId')) AS continues`);
  let [turn] = yield* sql<Turn>`
    SELECT ${turnColumns} FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId}
    ORDER BY ordinal DESC LIMIT 1
  `;
  // The newest turn's own run only while it runs; a continued turn's run also once it ended.
  for (let step = 0; turn?.message_id != null && step <= CONTINUATION_CHAIN_MAX; step++) {
    const rows = yield* sql<RunDbRow>`
      SELECT * FROM zm_automation_runs
      WHERE thread_id = ${threadId} AND message_id = ${turn.message_id}
        AND status IN ${sql.in(step === 0 ? ["running"] : ["running", "failed", "expired"])}
    `;
    const [row] = rows;
    if (row !== undefined) return rows.length === 1 ? toRun(row) : null;
    if (turn.continues === null) return null;
    [turn] = yield* sql<Turn>`
      SELECT ${turnColumns} FROM orchestration_v2_projection_runs
      WHERE run_id = ${turn.continues} AND thread_id = ${threadId}
    `;
  }
  return null;
});

export interface PendingRun {
  readonly runId: string;
  readonly taskId: string;
  readonly rowJson: string;
  readonly queuedAt: string;
}

/** Run rows that wait for the desk, oldest first; the forward loop (S2-D) drains them. */
export const pendingRuns = Effect.fn("zm.automations.pendingRuns")(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<PendingRun>`
    SELECT run_id AS "runId", task_id AS "taskId", row_json AS "rowJson", queued_at AS "queuedAt"
    FROM zm_automation_pending_runs ORDER BY queued_at ASC, run_id ASC
  `;
});

export interface PendingBlocks {
  readonly seq: number;
  readonly taskId: string;
  readonly blocksJson: string;
}

/** One job's waiting run rows, oldest first. */
export const pendingRunsOf = Effect.fn("zm.automations.pendingRunsOf")(function* (
  taskId: string,
  limit: number,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<PendingRun>`
    SELECT run_id AS "runId", task_id AS "taskId", row_json AS "rowJson", queued_at AS "queuedAt"
    FROM zm_automation_pending_runs WHERE task_id = ${taskId}
    ORDER BY queued_at ASC, run_id ASC LIMIT ${limit}
  `;
});

/** One job's waiting feed patches, in the order they were published. */
export const pendingBlocksOf = Effect.fn("zm.automations.pendingBlocksOf")(function* (
  taskId: string,
  limit: number,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<PendingBlocks>`
    SELECT seq, task_id AS "taskId", blocks_json AS "blocksJson"
    FROM zm_automation_pending_blocks WHERE task_id = ${taskId} ORDER BY seq ASC LIMIT ${limit}
  `;
});

/** Drops rows zm took; a row queued again since (a rebuilt run) stays for the next post. */
export const dropSentRuns = Effect.fn("zm.automations.dropSentRuns")(function* (
  rows: ReadonlyArray<PendingRun>,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.forEach(
      rows,
      (row) => sql`
        DELETE FROM zm_automation_pending_runs
        WHERE run_id = ${row.runId} AND queued_at = ${row.queuedAt} AND row_json = ${row.rowJson}
      `,
      { discard: true },
    ),
  );
});

export const dropSentBlocks = Effect.fn("zm.automations.dropSentBlocks")(function* (
  seqs: ReadonlyArray<number>,
) {
  const sql = yield* SqlClient.SqlClient;
  if (seqs.length === 0) return;
  yield* sql`DELETE FROM zm_automation_pending_blocks WHERE seq IN ${sql.in(seqs)}`;
});

/**
 * A job's newest settled runs whose rows were queued while it was shared: what a backfill sends
 * again. A run that ended while the file said `share: off` stays home.
 */
export const backfillRuns = Effect.fn("zm.automations.backfillRuns")(function* (
  taskId: string,
  limit: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<RunDbRow>`
    SELECT * FROM zm_automation_runs
    WHERE task_id = ${taskId} AND shared = 'queued' AND ended_at IS NOT NULL
    ORDER BY started_at DESC LIMIT ${limit}
  `;
  return rows.map(toRun);
});

/**
 * Queues rebuilt rows while the job is shared, keeping any row already waiting (it may carry a
 * judged reason a rebuild has not). Answers how many were queued.
 */
export const queueBackfill = Effect.fn("zm.automations.queueBackfill")(function* (input: {
  readonly taskId: string;
  readonly rows: ReadonlyArray<{ readonly runId: string; readonly rowJson: string }>;
  readonly at: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      if ((yield* readShare(input.taskId)) === "off") return 0;
      for (const row of input.rows) {
        yield* sql`
          INSERT INTO zm_automation_pending_runs (run_id, task_id, row_json, queued_at)
          VALUES (${row.runId}, ${input.taskId}, ${row.rowJson}, ${input.at})
          ON CONFLICT (run_id) DO NOTHING
        `;
        yield* sql`UPDATE zm_automation_runs SET shared = 'queued' WHERE run_id = ${row.runId}`;
      }
      return input.rows.length;
    }),
  );
});

export interface ForwardState {
  /** What this home last learned of zm's switch for the record. */
  readonly zmSharing: "on" | "off";
  /** The file said `share: off` since zm's switch went off: an `on` file now is an owner's. */
  readonly fileOff: boolean;
  /** `share: off` saves so far (writeMeta counts them); the loop never writes it. */
  readonly offCount: number;
  /** The saves the loop has acted on. */
  readonly offHandled: number;
  readonly backfilled: boolean;
  readonly failures: number;
  readonly retryAt: string | null;
  readonly feedJson: string | null;
}

const NEW_FORWARD_STATE: ForwardState = {
  zmSharing: "on",
  fileOff: false,
  offCount: 0,
  offHandled: 0,
  backfilled: false,
  failures: 0,
  retryAt: null,
  feedJson: null,
};

interface ForwardDbRow {
  readonly zm_sharing: string;
  readonly file_off: number;
  readonly off_count: number;
  readonly off_handled: number;
  readonly backfilled: number;
  readonly failures: number;
  readonly retry_at: string | null;
  readonly feed_json: string | null;
}

export const readForward = Effect.fn("zm.automations.readForward")(function* (taskId: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<ForwardDbRow>`
    SELECT zm_sharing, file_off, off_count, off_handled, backfilled, failures, retry_at, feed_json
    FROM zm_automation_forward WHERE task_id = ${taskId}
  `;
  if (row === undefined) return NEW_FORWARD_STATE;
  return {
    // Anything but a plain "on" reads as off, so a damaged row never sends.
    zmSharing: row.zm_sharing === "on" ? "on" : "off",
    fileOff: row.file_off === 1,
    offCount: row.off_count,
    offHandled: row.off_handled,
    backfilled: row.backfilled === 1,
    failures: row.failures,
    retryAt: row.retry_at,
    feedJson: row.feed_json,
  } satisfies ForwardState;
});

/** The loop's columns; `off_count` stays writeMeta's, so a save during a pass is never lost. */
export const writeForward = Effect.fn("zm.automations.writeForward")(function* (
  taskId: string,
  state: ForwardState,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO zm_automation_forward (
      task_id, zm_sharing, file_off, off_handled, backfilled, failures, retry_at, feed_json
    ) VALUES (
      ${taskId}, ${state.zmSharing}, ${state.fileOff ? 1 : 0}, ${state.offHandled},
      ${state.backfilled ? 1 : 0}, ${state.failures}, ${state.retryAt}, ${state.feedJson}
    )
    ON CONFLICT (task_id) DO UPDATE SET zm_sharing = excluded.zm_sharing,
      file_off = excluded.file_off, off_handled = excluded.off_handled,
      backfilled = excluded.backfilled, failures = excluded.failures,
      retry_at = excluded.retry_at, feed_json = excluded.feed_json
  `;
});

/**
 * zm said sharing is off (since `offAt`): what waits is dropped and runs that ended since then
 * are marked off, in the same write that stops sending.
 */
export const markZmUnshared = Effect.fn("zm.automations.markZmUnshared")(function* (
  taskId: string,
  state: ForwardState,
  offAt: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* dropPending(taskId);
      yield* writeForward(taskId, { ...state, zmSharing: "off" });
      yield* openOffStretch(taskId, "zm", offAt);
      yield* sql`
        UPDATE zm_automation_runs SET shared = 'off'
        WHERE task_id = ${taskId} AND shared = 'queued' AND ended_at >= ${offAt}
      `;
    }),
  );
});
