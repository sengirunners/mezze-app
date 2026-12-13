// A desk page's data (zm-7amz.5.8): zm's `GET /v0/automation-desks` answer as the page reads it,
// and the mapping into the jobs `deskBlocks` lays out. Pure, so web and the phone share it.
import * as Schema from "effect/Schema";

import { deskTitle } from "./automationList.ts";
import {
  type DeskBlock,
  type DeskBlockEntry,
  type DeskJob,
  type DeskJobHealth,
  hasNoRunRecorded,
  hasRunToCheck,
  layoutBlocks,
  type SharedRun,
  validateBlock,
  validateRun,
} from "./deskBlocks.ts";

/** A desk is one slug in one project (`[a-z0-9-]{1,48}`, SPEC 18.6). */
export const isDeskSlug = (slug: string) => /^[a-z0-9-]{1,48}$/.test(slug);

export const ZmDeskInput = Schema.Struct({ project: Schema.String, desk: Schema.String });
export type ZmDeskInput = typeof ZmDeskInput.Type;

export const ZmDeskJobRecord = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  /** A plain job title; zm servers from before desk headers omit it. */
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Whether this job's blocks head the page; omitted by older zm. */
  header: Schema.optionalKey(Schema.Boolean),
  owner: Schema.NullOr(Schema.String),
  home: Schema.String,
  taskId: Schema.String,
  enabled: Schema.Boolean,
  health: Schema.NullOr(
    Schema.Struct({
      state: Schema.String,
      /** When its machine's health post says it last ran; omitted when the post has none. */
      lastRunAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
  sharing: Schema.Struct({
    /** `off` when zm says so; `unknown` when it does not say (the page shows it). */
    state: Schema.String,
    by: Schema.NullOr(Schema.String),
    at: Schema.NullOr(Schema.String),
  }),
  /** Newest first, as zm sends them; the page validates each (`buildDeskJobs`). */
  runs: Schema.Array(Schema.Unknown),
  blocks: Schema.Record(Schema.String, Schema.Unknown),
});
export type ZmDeskJobRecord = typeof ZmDeskJobRecord.Type;

export const ZmDesk = Schema.Struct({
  project: Schema.String,
  desk: Schema.String,
  jobs: Schema.Array(ZmDeskJobRecord),
  /** zm answers at most 200 records. */
  truncated: Schema.Boolean,
});
export type ZmDesk = typeof ZmDesk.Type;

export const deskPagePath = (project: string, slug: string) =>
  `/zm/desks/${encodeURIComponent(project)}/${encodeURIComponent(slug)}`;

/** What its machine's health post says when the job is not running as filed (as the Team list says it). */
const HEALTH_SENTENCE: Readonly<Record<string, string>> = {
  unapplied: "Its machine couldn't apply it",
  conflict: "Changed in two places; its machine is holding it",
};

/** A job with no health post yet gives no sign of trouble, so it is not an exception. */
const healthOf = (record: ZmDeskJobRecord): DeskJobHealth => {
  if (!record.enabled || record.health?.state === "paused") return "paused";
  const state = record.health?.state;
  return state === undefined || state === "healthy" ? "healthy" : "degraded";
};

export interface BuiltDesk {
  readonly jobs: ReadonlyArray<DeskJob>;
  /** Runs and blocks zm sent that this version of Z3 could not read; they are left out. */
  readonly unreadable: number;
}

/**
 * zm's jobs as the page draws them: shared jobs only carry runs and blocks, a failing job's reason
 * is its newest run's, and anything that does not validate is dropped and counted.
 */
export const buildDeskJobs = (desk: ZmDesk): BuiltDesk => {
  let unreadable = 0;
  const jobs = desk.jobs.map((record): DeskJob => {
    const shared = record.sharing.state !== "off";
    const runs: SharedRun[] = [];
    let unreadableRuns = 0;
    const blocks: Record<string, DeskBlock> = {};
    if (shared) {
      for (const entry of record.runs) {
        const run = validateRun(entry);
        if (run.ok) runs.push(run.value);
        else {
          unreadable += 1;
          unreadableRuns += 1;
        }
      }
      for (const [key, entry] of Object.entries(record.blocks)) {
        const block = validateBlock(entry);
        if (block.ok) blocks[key] = block.value;
        else unreadable += 1;
      }
    }
    const health = healthOf(record);
    // The newest run as zm sent it: if that one is unreadable, no older run's reason stands in.
    const newestSent = record.runs.length === 0 ? null : validateRun(record.runs[0]);
    const newest = newestSent?.ok ? newestSent.value : undefined;
    return {
      id: record.id,
      name: record.name,
      title: record.title?.trim() || null,
      header: record.header === true,
      owner: record.owner ?? "no owner",
      home: record.home,
      health,
      failureReason:
        shared && health === "degraded" && newest?.status === "failed"
          ? (newest.reason ?? null)
          : (HEALTH_SENTENCE[record.health?.state ?? ""] ?? null),
      sharing: shared
        ? { state: "on" }
        : { state: "off", by: record.sharing.by ?? "someone", at: record.sharing.at ?? "" },
      runs,
      unreadableRuns,
      lastRunAt: record.health?.lastRunAt?.trim() || null,
      blocks,
    };
  });
  return {
    jobs: [...jobs].sort((a, b) => a.name.localeCompare(b.name) || a.home.localeCompare(b.home)),
    unreadable,
  };
};

/** Why a desk with no jobs is empty, in words: zm holds no automation records for it yet. */
export const deskEmptyText = (project: string, slug: string) =>
  `zm holds no jobs on the ${deskTitle(slug)} desk in ${project} yet. Jobs show here once their machine's Mezze keeps its automations in zm and a job's file says "desk: ${slug}".`;

/** What the page leaves out, one plain line each. */
export const deskNotes = (desk: ZmDesk, built: BuiltDesk): ReadonlyArray<string> => [
  ...(desk.truncated ? [`Showing the first ${desk.jobs.length} jobs on this desk.`] : []),
  ...(built.unreadable === 0
    ? []
    : [
        `${built.unreadable} ${built.unreadable === 1 ? "run or block was" : "runs or blocks were"} left out: this version of Mezze can't read ${built.unreadable === 1 ? "it" : "them"}.`,
      ]),
];

export interface DeskPageBlock extends DeskBlockEntry {
  readonly job: DeskJob;
}

/**
 * Every shared block on the desk, in the page's order: `order` first (none goes last), then job,
 * then key. Blocks of a job that stopped sharing are already gone from `job.blocks`.
 */
export const deskPageBlocks = (
  jobs: ReadonlyArray<DeskJob>,
  nowMs: number,
): ReadonlyArray<DeskPageBlock> =>
  jobs
    .flatMap((job) => layoutBlocks(job.blocks, nowMs).map((entry) => ({ ...entry, job })))
    .sort(
      (a, b) =>
        (a.block.order ?? Number.POSITIVE_INFINITY) - (b.block.order ?? Number.POSITIVE_INFINITY) ||
        a.job.name.localeCompare(b.job.name) ||
        a.key.localeCompare(b.key),
    );

/**
 * The page's blocks in two groups, each in page order: those of header jobs ("At a glance", above
 * what needs you) and the rest. A header job's blocks never appear in both.
 */
export const deskPageSections = (jobs: ReadonlyArray<DeskJob>, nowMs: number) => {
  const all = deskPageBlocks(jobs, nowMs);
  return {
    header: all.filter((entry) => entry.job.header),
    blocks: all.filter((entry) => !entry.job.header),
  };
};

/** A job's name as the page shows it: its plain title first, the internal name after it. */
export const jobLabel = (job: Pick<DeskJob, "name" | "title">) =>
  job.title === null || job.title === job.name
    ? { main: job.name, detail: null }
    : { main: job.title, detail: job.name };

/** Healthy and shared, with no failed, expired or lost run, and none this Z3 could not read. */
const isFoldable = (job: DeskJob) =>
  job.health === "healthy" && job.sharing.state === "on" && !hasRunToCheck(job);

/**
 * The Jobs section's three groups: jobs that need a look stay open; quiet ones, healthy with a
 * run on record, fold under one row; jobs with no run recorded fold under another, so a desk
 * never calls them healthy. Each keeps the order it came in.
 */
export const splitJobsForFold = (jobs: ReadonlyArray<DeskJob>) => ({
  attention: jobs.filter((job) => !isFoldable(job)),
  quiet: jobs.filter((job) => isFoldable(job) && !hasNoRunRecorded(job)),
  noRun: jobs.filter((job) => isFoldable(job) && hasNoRunRecorded(job)),
});

/** The fold row's words: "9 jobs, all healthy". */
export const quietJobsLabel = (count: number) =>
  `${count} ${count === 1 ? "job" : "jobs"}, all healthy`;

/** The no-run row's words: "3 jobs, no run recorded". */
export const noRunJobsLabel = (count: number) =>
  `${count} ${count === 1 ? "job" : "jobs"}, no run recorded`;

/** Why an opened job lists no runs, for a shared job whose `runs` is empty. */
export const noRunsListedText = (
  job: Pick<DeskJob, "sharing" | "runs" | "unreadableRuns" | "lastRunAt">,
) =>
  hasNoRunRecorded(job)
    ? "No run recorded."
    : job.unreadableRuns > 0
      ? "Runs were sent that this Mezze can't read."
      : "Its machine reports a run; none is listed here.";

/** What a job with no run recorded says in place of its run ticks. */
export const NO_RUN_RECORDED = "No run recorded";

/**
 * A note's Markdown as plain lines for a surface with no Markdown renderer (the phone): emphasis,
 * code ticks and heading marks drop, a link keeps its words, a list item gets a bullet.
 */
export const plainMarkdown = (markdown: string): string =>
  markdown
    .replace(/\r\n?/g, "\n")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*[-*+][ \t]+/gm, "• ")
    .replace(/^[ \t]*>[ \t]?/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
