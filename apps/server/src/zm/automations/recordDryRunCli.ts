// oxlint-disable effecttsgo/global-console, effecttsgo/global-date -- a one-shot CLI run outside the server.
/**
 * `node apps/server/src/zm/automations/recordDryRunCli.ts --db <statev2.sqlite> [--json]`
 *
 * Opens a Z3 database read-only and prints how its automations would move to zm records. Run it
 * on a copy; it writes nothing. Exits 1 when any task does not round-trip.
 */
import * as NodeProcess from "node:process";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { ScheduledTask } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { isEntrypoint } from "../../entrypoint.ts";
import { CloudRunTarget } from "../cloudRuns/contract.ts";
import * as AutomationStore from "./AutomationStore.ts";
import { dryRun } from "./recordDryRun.ts";
import { zmCloudTarget } from "./zmTarget.ts";

const USAGE =
  "usage: recordDryRunCli.ts --db <path to a copy of statev2.sqlite> [--zone <IANA zone>] [--json]\n" +
  "--zone: the zone of the machine the database came from (default: this machine's).\n" +
  'Copy the database with `sqlite3 <db> ".backup <copy>"` so the copy holds its -wal rows.';

interface TaskRow {
  readonly task_id: string;
  readonly title: string;
  readonly prompt: string;
  readonly enabled: number;
  readonly schedule_json: string;
  readonly project_id: string;
  readonly thread_id: string | null;
  readonly thread_mode: string;
  readonly workspace_strategy_json: string;
  readonly model_selection_json: string;
  readonly runtime_mode: string;
  readonly interaction_mode: string;
  readonly created_by: string;
  readonly creation_source: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly next_run_at: string | null;
  readonly last_run_at: string | null;
  readonly last_run_status: string;
  readonly last_run_error: string | null;
  readonly run_count: number;
}

const decodeTask = Schema.decodeUnknownEffect(ScheduledTask);

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

// Per row; the report's span covers them.
const taskOf = Effect.fnUntraced(function* (row: TaskRow) {
  return yield* decodeTask({
    id: row.task_id,
    title: row.title,
    prompt: row.prompt,
    enabled: row.enabled === 1,
    schedule: yield* decodeJson(row.schedule_json),
    projectId: row.project_id,
    threadId: row.thread_id,
    threadMode: row.thread_mode,
    workspaceStrategy: yield* decodeJson(row.workspace_strategy_json),
    modelSelection: yield* decodeJson(row.model_selection_json),
    runtimeMode: row.runtime_mode,
    interactionMode: row.interaction_mode,
    createdBy: row.created_by,
    creationSource: row.creation_source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    nextRunAt: row.next_run_at,
    lastRunAt: row.last_run_at,
    lastRunStatus: row.last_run_status,
    lastRunError: row.last_run_error,
    runCount: row.run_count,
  });
});

const report = Effect.fn("zm.automations.recordDryRun")(function* (
  nowMs: number,
  localZone: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<TaskRow>`SELECT * FROM scheduled_tasks ORDER BY task_id`;
  // A row that does not decode is reported, as the scheduler skips it, not fatal. Its error is
  // left out: a schema error quotes the value, which can be a prompt.
  const decoded = yield* Effect.forEach(rows, (row) => Effect.result(taskOf(row)));
  const tasks = decoded.flatMap((result) => (result._tag === "Success" ? [result.success] : []));
  const unreadable = decoded.flatMap((result, index) =>
    result._tag === "Failure"
      ? [{ taskId: rows[index]!.task_id, error: "does not decode as a scheduled task" }]
      : [],
  );
  const metas = yield* AutomationStore.readAllMeta();
  // The machine's environments file is not in the copy; a target the task was saved with stands.
  const cloudNames = [
    ...new Set([
      ...CloudRunTarget.literals,
      ...[...metas.values()].flatMap((row) => zmCloudTarget(row.meta.target) ?? []),
    ]),
  ];
  return dryRun(
    tasks,
    metas,
    AutomationStore.EMPTY_META_ROW,
    { localZone, nowMs, cloudNames },
    unreadable,
  );
});

const summary = (result: Effect.Success<ReturnType<typeof report>>) =>
  [
    `${result.total} tasks; ${result.problems.length} do not round-trip; ${result.unreadable.length} rows unreadable.`,
    `schedule: ${JSON.stringify(result.bySchedule)}`,
    `action: ${JSON.stringify(result.byAction)}`,
    `team: ${JSON.stringify(result.byTeam)}`,
    `enabled: ${JSON.stringify(result.byEnabled)}  hold: ${JSON.stringify(result.byHold)}`,
    ...result.off.map((task) => `off: ${task.taskId} ${task.title} (${task.why})`),
    ...result.problems.map(
      (task) =>
        `problem: ${task.taskId} ${task.title} kept=[${task.keptDiff.join(", ")}] rebuilt=[${task.rebuiltDiff.join(", ")}]${task.zmRefuses === null ? "" : ` zm refuses: ${task.zmRefuses}`}`,
    ),
    ...result.unreadable.map((row) => `unreadable: ${row.taskId} ${row.error}`),
  ].join("\n");

const main = async () => {
  const args = NodeProcess.argv.slice(2);
  const option = (name: string) => {
    const at = args.indexOf(name);
    const value = at === -1 ? undefined : args[at + 1];
    return value === undefined || value.startsWith("--") ? undefined : value;
  };
  const db = option("--db");
  const zone = option("--zone") ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (db === undefined) {
    console.error(USAGE);
    NodeProcess.exit(2);
  }
  const result = await Effect.runPromise(
    report(Date.now(), zone).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: db, readonly: true })),
    ),
  );
  console.log(args.includes("--json") ? JSON.stringify(result, null, 2) : summary(result));
  // Not exit(): it would cut off output still flushing to a pipe.
  process.exitCode = result.ok ? 0 : 1;
};

if (
  isEntrypoint({
    moduleUrl: import.meta.url,
    entryPath: NodeProcess.argv[1],
    runtimeMain: import.meta.main,
  })
) {
  await main();
}
