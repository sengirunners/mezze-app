/**
 * Usage by person, job and Claude account (zm-eakh.16.11), answered by the server as
 * `zm.usageBreakdown`. zm's session records say who started each session, where and for what;
 * tokens come from the session's transcript when it ran here, else from the total zm recorded
 * on the session. See docs/zm/usage.md.
 */
import { CswapRawList, ZmPeople } from "@t3tools/zm-client/schema";
import { runZmJson } from "@t3tools/zm-client/server";
import {
  aggregateUsage,
  parseAliasList,
  parseCswapLog,
  personAliases,
  sessionUsages,
  type CswapSwitch,
  type StandingRun,
  type ZmUsageBreakdown,
  type ZmUsageInput,
  ZmUsageSessionList,
} from "@t3tools/zm-client/usage";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSettings from "../../serverSettings.ts";
import { makeSessionTranscripts } from "./sessionTranscripts.ts";
import { usageAllowedFor } from "./usageAccess.ts";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const cswapBinary = (env: NodeJS.ProcessEnv) => env.CSWAP_BIN?.trim() || "cswap";

function makeDayOf(timeZone: string): (timestampMs: number) => string {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  }
  return (timestampMs) => format.format(timestampMs);
}

/**
 * Standing-task runs by provider session id, from the automations brick's run rows: the thread a
 * run used, its provider session, the task's title and the owner its automation file names.
 */
export const standingRuns = Effect.fn("zm.usage.standingRuns")(function* (
  nativeIds: readonly string[],
) {
  const result = new Map<string, StandingRun>();
  if (nativeIds.length === 0) return result;
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly nativeId: string;
    readonly title: string;
    readonly owner: string | null;
  }>`
    SELECT json_extract(p.payload_json, '$.nativeThreadRef.nativeId') AS "nativeId",
      COALESCE(s.title, r.task_id) AS "title",
      json_extract(m.meta_json, '$.owner') AS "owner"
    FROM zm_automation_runs r
    JOIN orchestration_v2_projection_provider_threads p ON p.thread_id = r.thread_id
    LEFT JOIN scheduled_tasks s ON s.task_id = r.task_id
    LEFT JOIN zm_automation_meta m ON m.task_id = r.task_id
    WHERE r.thread_id IS NOT NULL
      AND json_extract(p.payload_json, '$.nativeThreadRef.nativeId') IN (
        SELECT value FROM json_each(${encodeIds(nativeIds)})
      )
    ORDER BY r.started_at
  `;
  for (const row of rows) {
    result.set(row.nativeId, { taskTitle: row.title, ...(row.owner ? { owner: row.owner } : {}) });
  }
  return result;
});

export const make = Effect.fn("zm.usage.make")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const sql = yield* SqlClient.SqlClient;
  const env = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const transcripts = yield* makeSessionTranscripts(
    {
      claude: env.CLAUDE_CONFIG_DIR?.trim() || path.join(home, ".claude"),
      codex: env.CODEX_HOME?.trim() || path.join(home, ".codex"),
    },
    usageAllowedFor(yield* ServerSettings.ServerSettingsService),
  );
  const provide = Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner);
  const cswapLogPath = path.join(home, ".claude-swap-backup", "claude-swap.log");

  /** cswap's switch log, with account numbers named by email (cswap list, else the log's own adds). */
  const cswapSwitches = Effect.gen(function* () {
    const [log, list] = yield* Effect.all(
      [
        fileSystem.readFileString(cswapLogPath).pipe(Effect.orElseSucceed(() => "")),
        runZmJson(["list", "--json"], CswapRawList, cswapBinary(env)).pipe(
          provide,
          Effect.orElseSucceed(() => ({ accounts: [] })),
        ),
      ],
      { concurrency: 2 },
    );
    const parsed = parseCswapLog(log);
    const emails = new Map(parsed.emails);
    for (const account of list.accounts) emails.set(account.number, account.email);
    return parsed.switches.map((entry): CswapSwitch => ({
      atMs: entry.atMs,
      account: emails.get(entry.number) ?? `account ${entry.number}`,
    }));
  });

  const breakdown = Effect.fn("zm.usage.breakdown")(function* (input: ZmUsageInput) {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const dayOf = makeDayOf(input.timeZone);
    const windowStartMs = Date.parse(`${input.sinceDay}T00:00:00Z`) - 36 * 60 * 60 * 1000;
    const notBeforeMs = Math.min(windowStartMs, nowMs - SEVEN_DAYS_MS);
    const [list, switches, aliases] = yield* Effect.all(
      [
        runZmJson(["ls", "--all", "--json"], ZmUsageSessionList).pipe(provide),
        cswapSwitches,
        // An owner's account names (a login, a machine's identity) all count as one person.
        runZmJson(["people", "--json"], ZmPeople).pipe(
          provide,
          // T3CODE_ZM_PERSON_ALIASES (`alias=name,alias=name`) adds the foldings zm's directory lacks.
          Effect.map(
            (directory) =>
              new Map([
                ...personAliases(directory.people),
                ...parseAliasList(env.T3CODE_ZM_PERSON_ALIASES),
              ]),
          ),
          Effect.orElseSucceed(() => parseAliasList(env.T3CODE_ZM_PERSON_ALIASES)),
        ),
      ],
      { concurrency: 3 },
    );
    // Sessions that ended before the window, or the 7-day limit window, cannot count.
    const sessions = list.sessions.filter((session) => {
      const last = Date.parse(session.ended ?? session.updated ?? session.started ?? "");
      return Number.isNaN(last) || last >= notBeforeMs;
    });
    const [records, standing] = yield* Effect.all(
      [
        transcripts.read(sessions, notBeforeMs),
        standingRuns(
          sessions.flatMap((s) => (s.runtime_id === undefined ? [] : [s.runtime_id])),
        ).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          // Before the automations brick has made its tables, nothing is a standing run.
          Effect.orElseSucceed(() => new Map<string, StandingRun>()),
        ),
      ],
      { concurrency: 2 },
    );
    const aggregated = aggregateUsage(
      sessionUsages(sessions, { records, standing, cswapSwitches: switches, aliases }),
      { sinceDay: input.sinceDay, untilDay: input.untilDay, dayOf, nowMs },
    );
    return {
      readAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
      ...aggregated,
    } satisfies ZmUsageBreakdown;
  });

  return { breakdown };
});
