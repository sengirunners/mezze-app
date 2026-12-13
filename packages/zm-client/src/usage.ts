import * as Schema from "effect/Schema";

import { ZmWho } from "./schema.ts";

/**
 * Usage by person, job and Claude account (zm-eakh.16.11). The server joins zm's session records
 * with per-session token totals and sends one row per (person, job, machine, account, provider),
 * never per message.
 */

/** One token total per session, which a zm daemon records on the session (newer daemons only). */
export const ZmSessionTokens = Schema.Struct({
  input: Schema.Number,
  cache_read: Schema.Number,
  cache_write: Schema.Number,
  output: Schema.Number,
});
export type ZmSessionTokens = typeof ZmSessionTokens.Type;

/** The fields of a `zm ls --all --json` entry usage reads; `account`, `for`, `job_kind` and `tokens` are recorded at spawn by newer daemons. */
export const ZmUsageSession = Schema.Struct({
  id: Schema.String,
  machine: Schema.String,
  agent: Schema.String,
  state: Schema.String,
  started: Schema.optionalKey(Schema.String),
  updated: Schema.optionalKey(Schema.String),
  ended: Schema.optionalKey(Schema.String),
  runtime_id: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  work: Schema.optionalKey(Schema.String),
  who: Schema.optionalKey(ZmWho),
  account: Schema.optionalKey(Schema.String),
  for: Schema.optionalKey(Schema.String),
  job_kind: Schema.optionalKey(Schema.String),
  tokens: Schema.optionalKey(ZmSessionTokens),
});
export type ZmUsageSession = typeof ZmUsageSession.Type;

export const ZmUsageSessionList = Schema.Struct({ sessions: Schema.Array(ZmUsageSession) });

export const ZmUsageJobKind = Schema.Literals(["interactive", "standing", "farm", "timer"]);
export type ZmUsageJobKind = typeof ZmUsageJobKind.Type;

/** `recorded`: zm recorded it at spawn. `cswapLog`: the account cswap had switched to when the session started. */
export const ZmUsageAccountSource = Schema.Literals(["recorded", "cswapLog", "none"]);
export type ZmUsageAccountSource = typeof ZmUsageAccountSource.Type;

export const ZmUsageInput = Schema.Struct({
  sinceDay: Schema.String,
  untilDay: Schema.String,
  timeZone: Schema.String,
});
export type ZmUsageInput = typeof ZmUsageInput.Type;

const Count = Schema.Number;

export const ZmUsageTotals = Schema.Struct({
  input: Count,
  cacheRead: Count,
  cacheWrite: Count,
  output: Count,
});
export type ZmUsageTotals = typeof ZmUsageTotals.Type;

export const ZmUsageRow = Schema.Struct({
  person: Schema.String,
  jobKind: ZmUsageJobKind,
  /** A bead, a standing task's title, or a timer's session name. */
  job: Schema.optionalKey(Schema.String),
  machine: Schema.String,
  account: Schema.optionalKey(Schema.String),
  accountSource: ZmUsageAccountSource,
  provider: Schema.String,
  tokens: ZmUsageTotals,
  /** All tokens in the rolling 5 hours and 7 days before the read, for limit shares. */
  last5h: Count,
  last7d: Count,
  sessions: Count,
  /** Tokens are zm's whole-session totals (another machine), not message-dated transcript records. */
  sessionTotals: Schema.Boolean,
});
export type ZmUsageRow = typeof ZmUsageRow.Type;

export const ZmUsageBreakdown = Schema.Struct({
  readAt: Schema.String,
  rows: Schema.Array(ZmUsageRow),
  /** Sessions in the window with no tokens to count: no transcript here and no zm total. */
  sessionsWithoutTokens: Count,
});
export type ZmUsageBreakdown = typeof ZmUsageBreakdown.Type;

/** Short zm ids repeat across machines (Codex ids are time-ordered); the address does not. */
export const sessionKey = (session: Pick<ZmUsageSession, "machine" | "id">) =>
  `${session.machine}/${session.id}`;

/** A transcript record reduced to what attribution needs. */
export interface SessionTokenRecord {
  readonly timestampMs: number;
  readonly totals: ZmUsageTotals;
}

/** A standing task (T3 scheduled task) whose run started this provider session. */
export interface StandingRun {
  readonly taskTitle: string;
  /** The task's owner when the automations brick records one (zm-eakh.16.2). */
  readonly owner?: string;
}

export interface CswapSwitch {
  readonly atMs: number;
  readonly account: string;
}

export interface Attribution {
  readonly person: string;
  readonly jobKind: ZmUsageJobKind;
  readonly job?: string;
  readonly account?: string;
  readonly accountSource: ZmUsageAccountSource;
}

/** Every other name a person answers to, lower case, to the name `zm people` gives them. */
export function personAliases(
  people: ReadonlyArray<{
    readonly name: string;
    readonly names?: ReadonlyArray<string> | undefined;
    readonly aliases?: ReadonlyArray<string> | undefined;
  }>,
): ReadonlyMap<string, string> {
  return new Map(
    people.flatMap((person) =>
      [...(person.names ?? []), ...(person.aliases ?? [])].map(
        (alias) => [alias.trim().toLowerCase(), person.name.trim().toLowerCase()] as const,
      ),
    ),
  );
}

/** `alias=name,alias=name`, the operator's own folding of account names into people (lower case). */
export function parseAliasList(text: string | undefined): ReadonlyMap<string, string> {
  return new Map(
    (text ?? "").split(",").flatMap((pair) => {
      const [alias, name] = pair.split("=").map((part) => part.trim().toLowerCase());
      return alias && name ? [[alias, name] as const] : [];
    }),
  );
}

/** `ana`, `ana-mac` and `ana-group` are all Ana, and so is any alias `zm people` lists for her. */
export function personName(raw: string, aliases: ReadonlyMap<string, string> = new Map()): string {
  const base = raw
    .trim()
    .toLowerCase()
    .replace(/\/.*$/, "")
    .replace(/-(mac|group)$/, "");
  const name = aliases.get(base) ?? base;
  return name.length === 0 ? "Unknown" : name[0]!.toUpperCase() + name.slice(1);
}

const FARM_TITLE = /^farm\s+(\S+)\s+task\s+\d+/;
const JOB_KINDS: ReadonlySet<string> = new Set(ZmUsageJobKind.literals);

/** The cswap account active at `atMs`: the last switch at or before it. */
export function accountAt(switches: readonly CswapSwitch[], atMs: number): string | undefined {
  let found: string | undefined;
  for (const entry of switches) {
    if (entry.atMs > atMs) break;
    found = entry.account;
  }
  return found;
}

/**
 * Who started a session and what for. Recorded fields (zm's `for`, `job_kind`, `account`) win;
 * otherwise farm titles, standing-task runs and the cswap switch log stand in.
 */
export function attributeSession(
  session: ZmUsageSession,
  context: {
    readonly standing?: StandingRun | undefined;
    readonly cswapSwitches: readonly CswapSwitch[];
    readonly aliases?: ReadonlyMap<string, string> | undefined;
  },
): Attribution {
  const farm = session.title === undefined ? null : FARM_TITLE.exec(session.title);
  const recordedKind =
    session.job_kind !== undefined && JOB_KINDS.has(session.job_kind)
      ? (session.job_kind as ZmUsageJobKind)
      : undefined;
  const jobKind: ZmUsageJobKind =
    recordedKind ??
    (context.standing !== undefined ? "standing" : farm !== null ? "farm" : "interactive");

  const bead = session.work?.startsWith("bd:") ? session.work.slice(3) : session.work;
  const job =
    jobKind === "standing"
      ? (context.standing?.taskTitle ?? session.name ?? session.title)
      : jobKind === "timer"
        ? (session.name ?? session.title ?? bead)
        : (bead ?? farm?.[1]);

  // A farm box's identity is the box itself; the person is whoever dispatched it.
  const who = session.who?.name;
  const whoIsMachine = who !== undefined && who === session.machine;
  const person = session.for
    ? personName(session.for, context.aliases)
    : context.standing?.owner
      ? personName(context.standing.owner, context.aliases)
      : who !== undefined && !whoIsMachine
        ? personName(who, context.aliases)
        : jobKind === "farm"
          ? "Farm (owner not recorded)"
          : "Unknown";

  if (session.account) {
    return {
      person,
      jobKind,
      ...(job ? { job } : {}),
      account: session.account,
      accountSource: "recorded",
    };
  }
  const startedMs = session.started === undefined ? Number.NaN : Date.parse(session.started);
  const logged =
    session.agent === "claude" && !Number.isNaN(startedMs)
      ? accountAt(context.cswapSwitches, startedMs)
      : undefined;
  return logged === undefined
    ? { person, jobKind, ...(job ? { job } : {}), accountSource: "none" }
    : { person, jobKind, ...(job ? { job } : {}), account: logged, accountSource: "cswapLog" };
}

/** Lines like `2026-11-04 21:37:14,315 - INFO - Switched from account 4 to 1`, in the machine's local time. */
export function parseCswapLog(text: string): {
  readonly switches: readonly { readonly atMs: number; readonly number: number }[];
  readonly emails: ReadonlyMap<number, string>;
} {
  const switches: { atMs: number; number: number }[] = [];
  const emails = new Map<number, string>();
  for (const line of text.split("\n")) {
    const stamp = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}),(\d{3})/.exec(line);
    if (stamp === null) continue;
    const switched = /Switched from account \d+ to (\d+)/.exec(line);
    if (switched !== null) {
      const atMs = Date.parse(`${stamp[1]}T${stamp[2]}.${stamp[3]}`);
      if (!Number.isNaN(atMs)) switches.push({ atMs, number: Number(switched[1]) });
      continue;
    }
    const added = /Added account (\d+): (\S+@\S+)/.exec(line);
    if (added !== null) emails.set(Number(added[1]), added[2]!);
  }
  switches.sort((a, b) => a.atMs - b.atMs);
  return { switches, emails };
}

export interface SessionUsage {
  readonly session: ZmUsageSession;
  readonly attribution: Attribution;
  /** Message-dated records from this machine's transcript, or null when there is none here. */
  readonly records: readonly SessionTokenRecord[] | null;
}

/** Joins each session with its attribution and this machine's transcript records, if any. */
export function sessionUsages(
  sessions: readonly ZmUsageSession[],
  context: {
    readonly records: ReadonlyMap<string, readonly SessionTokenRecord[]>;
    readonly standing: ReadonlyMap<string, StandingRun>;
    readonly cswapSwitches: readonly CswapSwitch[];
    readonly aliases?: ReadonlyMap<string, string> | undefined;
  },
): SessionUsage[] {
  return sessions.map((session) => ({
    session,
    attribution: attributeSession(session, {
      standing:
        session.runtime_id === undefined ? undefined : context.standing.get(session.runtime_id),
      cswapSwitches: context.cswapSwitches,
      aliases: context.aliases,
    }),
    records: context.records.get(sessionKey(session)) ?? null,
  }));
}

export interface AggregateWindow {
  readonly sinceDay: string;
  readonly untilDay: string;
  /** `YYYY-MM-DD` of an instant in the requested zone. */
  readonly dayOf: (timestampMs: number) => string;
  readonly nowMs: number;
}

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

const sumTotals = (totals: ZmUsageTotals) =>
  totals.input + totals.cacheRead + totals.cacheWrite + totals.output;

interface MutableRow {
  readonly key: Omit<ZmUsageRow, "tokens" | "last5h" | "last7d" | "sessions" | "sessionTotals">;
  readonly tokens: { input: number; cacheRead: number; cacheWrite: number; output: number };
  last5h: number;
  last7d: number;
  readonly sessions: Set<string>;
  sessionTotals: boolean;
}

/**
 * Sums per-session tokens into breakdown rows. Transcript records count by their own day; a zm
 * session total counts whole when the session was alive in the window.
 */
export function aggregateUsage(
  sessions: readonly SessionUsage[],
  window: AggregateWindow,
): Omit<ZmUsageBreakdown, "readAt"> {
  const rows = new Map<string, MutableRow>();
  let sessionsWithoutTokens = 0;

  const rowFor = (usage: SessionUsage): MutableRow => {
    const { attribution, session } = usage;
    const key = {
      person: attribution.person,
      jobKind: attribution.jobKind,
      ...(attribution.job === undefined ? {} : { job: attribution.job }),
      machine: session.machine,
      ...(attribution.account === undefined ? {} : { account: attribution.account }),
      accountSource: attribution.accountSource,
      provider: session.agent,
    };
    const id = JSON.stringify([
      key.person,
      key.jobKind,
      key.job ?? null,
      key.machine,
      key.account ?? null,
      key.accountSource,
      key.provider,
    ]);
    let row = rows.get(id);
    if (row === undefined) {
      row = {
        key,
        tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
        last5h: 0,
        last7d: 0,
        sessions: new Set(),
        sessionTotals: false,
      };
      rows.set(id, row);
    }
    return row;
  };

  const add = (row: MutableRow, totals: ZmUsageTotals) => {
    row.tokens.input += totals.input;
    row.tokens.cacheRead += totals.cacheRead;
    row.tokens.cacheWrite += totals.cacheWrite;
    row.tokens.output += totals.output;
  };

  for (const usage of sessions) {
    const { session } = usage;
    if (usage.records !== null) {
      let row: MutableRow | null = null;
      for (const record of usage.records) {
        const day = window.dayOf(record.timestampMs);
        const inWindow = day >= window.sinceDay && day <= window.untilDay;
        const age = window.nowMs - record.timestampMs;
        const recent7d = age >= 0 && age < SEVEN_DAYS_MS;
        if (!inWindow && !recent7d) continue;
        row ??= rowFor(usage);
        if (inWindow) {
          add(row, record.totals);
          row.sessions.add(sessionKey(session));
        }
        const total = sumTotals(record.totals);
        if (recent7d) row.last7d += total;
        if (age >= 0 && age < FIVE_HOURS_MS) row.last5h += total;
      }
      continue;
    }

    const startedMs = session.started === undefined ? Number.NaN : Date.parse(session.started);
    const lastMs = Date.parse(session.ended ?? session.updated ?? session.started ?? "");
    if (Number.isNaN(startedMs) || Number.isNaN(lastMs)) continue;
    const alive =
      window.dayOf(lastMs) >= window.sinceDay && window.dayOf(startedMs) <= window.untilDay;
    if (!alive) continue;
    if (session.tokens === undefined) {
      sessionsWithoutTokens += 1;
      continue;
    }
    const totals = {
      input: session.tokens.input,
      cacheRead: session.tokens.cache_read,
      cacheWrite: session.tokens.cache_write,
      output: session.tokens.output,
    };
    const row = rowFor(usage);
    add(row, totals);
    row.sessions.add(sessionKey(session));
    row.sessionTotals = true;
    const age = window.nowMs - lastMs;
    if (age < SEVEN_DAYS_MS) row.last7d += sumTotals(totals);
    if (age < FIVE_HOURS_MS) row.last5h += sumTotals(totals);
  }

  return {
    rows: [...rows.values()]
      .filter((row) => row.sessions.size > 0 || row.last7d > 0)
      .map((row) => ({
        ...row.key,
        tokens: { ...row.tokens },
        last5h: row.last5h,
        last7d: row.last7d,
        sessions: row.sessions.size,
        sessionTotals: row.sessionTotals,
      })),
    sessionsWithoutTokens,
  };
}

export type ZmUsageDimension = "person" | "jobKind" | "job" | "machine" | "account";

export const JOB_KIND_LABELS: Readonly<Record<ZmUsageJobKind, string>> = {
  interactive: "Interactive",
  standing: "Standing task",
  farm: "Farm task",
  timer: "Timer job",
};

export interface ZmUsageGroup {
  readonly label: string;
  readonly tokens: number;
  readonly sessions: number;
  /** Rolling 5h and 7d tokens per account, for estimated limit shares. */
  readonly recentByAccount: ReadonlyMap<
    string,
    { readonly last5h: number; readonly last7d: number }
  >;
}

const dimensionLabel = (row: ZmUsageRow, dimension: ZmUsageDimension): string => {
  switch (dimension) {
    case "person":
      return row.person;
    case "jobKind":
      return JOB_KIND_LABELS[row.jobKind];
    case "job":
      return row.job ?? `${JOB_KIND_LABELS[row.jobKind]}, no job recorded`;
    case "machine":
      return row.machine;
    case "account":
      // Accounts are Claude logins; other providers group under their own name.
      return (
        row.account ??
        (row.provider === "claude"
          ? "Claude account not recorded"
          : `${row.provider[0]?.toUpperCase() ?? ""}${row.provider.slice(1)}`)
      );
  }
};

/** Rows grouped under one dimension, most tokens first. */
export function groupUsage(
  rows: readonly ZmUsageRow[],
  dimension: ZmUsageDimension,
): ZmUsageGroup[] {
  const groups = new Map<
    string,
    { tokens: number; sessions: number; recent: Map<string, { last5h: number; last7d: number }> }
  >();
  for (const row of rows) {
    const label = dimensionLabel(row, dimension);
    const group = groups.get(label) ?? { tokens: 0, sessions: 0, recent: new Map() };
    group.tokens +=
      row.tokens.input + row.tokens.cacheRead + row.tokens.cacheWrite + row.tokens.output;
    group.sessions += row.sessions;
    if (row.account !== undefined) {
      const recent = group.recent.get(row.account) ?? { last5h: 0, last7d: 0 };
      recent.last5h += row.last5h;
      recent.last7d += row.last7d;
      group.recent.set(row.account, recent);
    }
    groups.set(label, group);
  }
  return [...groups]
    .map(([label, group]) => ({
      label,
      tokens: group.tokens,
      sessions: group.sessions,
      recentByAccount: group.recent,
    }))
    .filter((group) => group.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label));
}

export interface AccountLimit {
  readonly fiveHourPct?: number;
  readonly sevenDayPct?: number;
}

export interface EstimatedLimitShare {
  readonly account: string;
  readonly fiveHourPct?: number;
  readonly sevenDayPct?: number;
}

/**
 * A group's share of each account's real 5h/7d use, estimated from token share: its tokens on
 * that account in the window over all tokens zm attributes to the account, times cswap's %.
 */
export function estimatedLimitShares(
  group: ZmUsageGroup,
  accountTotals: ReadonlyMap<string, { readonly last5h: number; readonly last7d: number }>,
  limits: ReadonlyMap<string, AccountLimit>,
): EstimatedLimitShare[] {
  const shares: EstimatedLimitShare[] = [];
  for (const [account, recent] of group.recentByAccount) {
    const limit = limits.get(account);
    const total = accountTotals.get(account);
    if (limit === undefined || total === undefined) continue;
    const share = (mine: number, all: number, pct: number | undefined) =>
      pct === undefined || all <= 0 || mine <= 0 ? undefined : (pct * mine) / all;
    const fiveHourPct = share(recent.last5h, total.last5h, limit.fiveHourPct);
    const sevenDayPct = share(recent.last7d, total.last7d, limit.sevenDayPct);
    if (fiveHourPct === undefined && sevenDayPct === undefined) continue;
    shares.push({
      account,
      ...(fiveHourPct === undefined ? {} : { fiveHourPct }),
      ...(sevenDayPct === undefined ? {} : { sevenDayPct }),
    });
  }
  return shares.sort((a, b) => (b.sevenDayPct ?? 0) - (a.sevenDayPct ?? 0));
}

/** Rolling 5h and 7d tokens per account across every row. */
export function accountTotals(
  rows: readonly ZmUsageRow[],
): Map<string, { last5h: number; last7d: number }> {
  const totals = new Map<string, { last5h: number; last7d: number }>();
  for (const row of rows) {
    if (row.account === undefined) continue;
    const total = totals.get(row.account) ?? { last5h: 0, last7d: 0 };
    total.last5h += row.last5h;
    total.last7d += row.last7d;
    totals.set(row.account, total);
  }
  return totals;
}
