// Every automation in the zm projects this machine reads, whichever home fires it (zm-7amz.5.3,
// zm-7amz.4): the Team list on web and mobile. Pure, so the phone can import it.
import * as Schema from "effect/Schema";

import { deskTitle, NO_DESK, plainDateTime } from "./automationList.ts";

export const ZmTeamAutomation = Schema.Struct({
  id: Schema.String,
  project: Schema.String,
  name: Schema.String,
  /** A bead or address; zm redacts an address the reader may not see. */
  owner: Schema.NullOr(Schema.String),
  /** zm's name for the machine that fires it. */
  home: Schema.String,
  taskId: Schema.String,
  enabled: Schema.Boolean,
  /** From zm's list once zm carries it; until then a job on this home takes its file's. */
  desk: Schema.NullOr(Schema.String),
  /** The home's last health post; null until it posts one. */
  health: Schema.NullOr(
    Schema.Struct({
      state: Schema.String,
      lastRunAt: Schema.NullOr(Schema.String),
      lastRunStatus: Schema.NullOr(Schema.String),
      nextRunAt: Schema.NullOr(Schema.String),
      /** When the home made the post. */
      asOf: Schema.NullOr(Schema.String),
    }),
  ),
});
export type ZmTeamAutomation = typeof ZmTeamAutomation.Type;

export const ZmTeamAutomations = Schema.Struct({
  /** zm's name for this machine; null when zm did not say. */
  thisHome: Schema.NullOr(Schema.String),
  projects: Schema.Array(
    Schema.Struct({
      project: Schema.String,
      automations: Schema.Array(ZmTeamAutomation),
      /** zm lists at most 5,000 per project. */
      truncated: Schema.Boolean,
      /** Why this project's jobs could not be read. */
      error: Schema.NullOr(Schema.String),
    }),
  ),
});
export type ZmTeamAutomations = typeof ZmTeamAutomations.Type;

export interface TeamRow {
  readonly automation: ZmTeamAutomation;
  readonly desk: string;
  readonly onThisHome: boolean;
  /** Other homes in the same project with a job of the same name: likely the same job twice. */
  readonly alsoOn: ReadonlyArray<string>;
}

export interface TeamDesk {
  readonly key: string;
  readonly title: string;
  readonly rows: ReadonlyArray<TeamRow>;
  readonly homes: number;
  /** Jobs whose name runs on more than one machine. */
  readonly duplicates: number;
}

const sameName = (name: string) => name.trim().toLowerCase();

/**
 * Desks across every project, a desk's rows by name then home, "No desk" last. `localDesk` gives
 * a job on this home its file's desk while zm's list carries none.
 */
export const buildTeamList = (
  team: ZmTeamAutomations,
  localDesk: (taskId: string) => string | null | undefined,
): ReadonlyArray<TeamDesk> => {
  const rows: TeamRow[] = [];
  for (const { automations } of team.projects) {
    const homesByName = new Map<string, Set<string>>();
    for (const job of automations) {
      const key = sameName(job.name);
      homesByName.set(key, (homesByName.get(key) ?? new Set()).add(job.home));
    }
    for (const job of automations) {
      const onThisHome = team.thisHome !== null && job.home === team.thisHome;
      const desk = job.desk ?? (onThisHome ? localDesk(job.taskId) : null) ?? NO_DESK;
      const homes = homesByName.get(sameName(job.name)) ?? new Set<string>();
      rows.push({
        automation: job,
        desk,
        onThisHome,
        alsoOn: [...homes].filter((home) => home !== job.home).sort(),
      });
    }
  }
  const desks = new Map<string, TeamRow[]>();
  for (const row of rows) {
    const members = desks.get(row.desk);
    if (members === undefined) desks.set(row.desk, [row]);
    else members.push(row);
  }
  return [...desks]
    .sort(
      ([left], [right]) =>
        Number(left === NO_DESK) - Number(right === NO_DESK) || left.localeCompare(right),
    )
    .map(([key, members]) => ({
      key,
      title: deskTitle(key),
      rows: members.sort(
        (left, right) =>
          sameName(left.automation.name).localeCompare(sameName(right.automation.name)) ||
          left.automation.home.localeCompare(right.automation.home),
      ),
      homes: new Set(members.map((row) => row.automation.home)).size,
      duplicates: new Set(
        members
          .filter((row) => row.alsoOn.length > 0)
          .map((row) => `${row.automation.project}\u0000${sameName(row.automation.name)}`),
      ).size,
    }));
};

const RUN_WORDS: Readonly<Record<string, string>> = {
  succeeded: "Worked",
  failed: "Failed",
  expired: "Didn't finish",
  lost: "Didn't finish",
  skipped: "Skipped",
  running: "Running",
};

/** A health post older than this says when the machine last reported, not how the job runs. */
export const TEAM_STALE_AFTER_MS = 2 * 24 * 60 * 60 * 1000;

/** Rows a desk shows before "and N more": zm lists up to 5,000 per project. */
export const TEAM_DESK_ROWS = 100;

export interface TeamRunLine {
  readonly text: string;
  /** When the run in `text` started, for a relative label; null when `text` is not a run. */
  readonly at: string | null;
  /** The next firing, only while it is still ahead and the post is fresh. */
  readonly next: string | null;
  readonly tone: "ok" | "warning" | "muted";
}

const line = (text: string, tone: TeamRunLine["tone"]): TeamRunLine => ({
  text,
  at: null,
  next: null,
  tone,
});

/** The last run as a person reads it, or why there is none to read. */
export const teamRunLine = (
  job: ZmTeamAutomation,
  // oxlint-disable-next-line effecttsgo/global-date -- a clock for a list row, outside Effect.
  nowMs: number = Date.now(),
): TeamRunLine => {
  if (!job.enabled) return line("Paused", "muted");
  const health = job.health;
  if (health === null) return line("Its machine hasn't reported yet", "muted");
  const asOf = health.asOf === null ? Number.NaN : Date.parse(health.asOf);
  if (!Number.isNaN(asOf) && nowMs - asOf > TEAM_STALE_AFTER_MS) {
    const when = plainDateTime(health.asOf as string);
    return line(`Its machine last reported ${when ?? health.asOf}`, "muted");
  }
  if (health.state === "unapplied") return line("Its machine couldn't apply it", "warning");
  if (health.state === "conflict") {
    return line("Changed in two places; its machine is holding it", "warning");
  }
  if (health.state === "paused") return line("Stopped by its machine after failing", "warning");
  const nextMs = health.nextRunAt === null ? Number.NaN : Date.parse(health.nextRunAt);
  const next = !Number.isNaN(nextMs) && nextMs > nowMs ? health.nextRunAt : null;
  // A health post that only says "healthy" means its settings loaded, not that it ever ran.
  if (health.lastRunStatus === null && health.lastRunAt === null) {
    return { ...line("No run recorded", "muted"), next };
  }
  return {
    text:
      health.lastRunStatus === null
        ? "Ran"
        : (RUN_WORDS[health.lastRunStatus] ?? health.lastRunStatus),
    at: health.lastRunAt,
    next,
    tone: health.state !== "healthy" || health.lastRunStatus === "failed" ? "warning" : "ok",
  };
};

/** The projects a named desk has jobs in, each with its own desk page; none for "No desk". */
export const teamDeskProjects = (desk: TeamDesk): ReadonlyArray<string> =>
  desk.key === NO_DESK ? [] : [...new Set(desk.rows.map((row) => row.automation.project))].sort();

/** Desks with more rows than this start folded; a small one opens at once. */
export const TEAM_DESK_FOLD_ABOVE = 8;

export const teamDeskFoldedByDefault = (desk: TeamDesk): boolean =>
  desk.rows.length > TEAM_DESK_FOLD_ABOVE;

/** Whether a desk shows its rows now: its default, unless a person tapped it. */
export const teamDeskOpen = (desk: TeamDesk, tapped: ReadonlySet<string>): boolean =>
  teamDeskFoldedByDefault(desk) === tapped.has(desk.key);

/** Jobs whose last run failed or whose machine reports them not healthy (a warning line). */
export const teamDeskFailing = (
  desk: TeamDesk,
  // oxlint-disable-next-line effecttsgo/global-date -- a clock for a list row, outside Effect.
  nowMs: number = Date.now(),
): number =>
  desk.rows.filter((row) => teamRunLine(row.automation, nowMs).tone === "warning").length;

/** A folded desk's one line: jobs and how many fail, machines, and jobs that run on more than one. */
export const teamDeskRollup = (
  desk: TeamDesk,
  // oxlint-disable-next-line effecttsgo/global-date -- a clock for a list row, outside Effect.
  nowMs: number = Date.now(),
): string => {
  const failing = teamDeskFailing(desk, nowMs);
  const jobs = `${desk.rows.length} ${desk.rows.length === 1 ? "job" : "jobs"}`;
  const parts = [
    failing > 0 ? `${jobs}, ${failing} failing` : jobs,
    `${desk.homes} ${desk.homes === 1 ? "machine" : "machines"}`,
  ];
  if (desk.duplicates > 0) {
    parts.push(
      `${desk.duplicates} ${desk.duplicates === 1 ? "job" : "jobs"} on more than one machine`,
    );
  }
  return parts.join(" · ");
};

/** Said when no project has a job: the way to get one onto zm. */
export const TEAM_EMPTY_TEXT =
  "No jobs are kept in zm yet. Choose who a job is Visible to in Automations on a computer, and it shows here for everyone in that project.";

/** What the list leaves out: projects zm would not list (one line when they fail alike), cut lists. */
export const teamNotes = (team: ZmTeamAutomations): ReadonlyArray<string> => {
  const failed = team.projects.filter((project) => project.error !== null);
  const errors = new Set(failed.map((project) => project.error));
  const notes =
    failed.length > 1 && errors.size === 1
      ? [`Couldn't read the team's jobs: ${failed[0]?.error}`]
      : failed.map((project) => `Couldn't read ${project.project}'s jobs: ${project.error}`);
  for (const project of team.projects) {
    if (project.truncated) {
      notes.push(`Showing the first ${project.automations.length} of ${project.project}'s jobs.`);
    }
  }
  return notes;
};
