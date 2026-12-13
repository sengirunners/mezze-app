import { type DeskJob, hasNoRunRecorded, type SharedRun } from "@t3tools/zm-client/deskBlocks";
import { jobLabel, NO_RUN_RECORDED, noRunsListedText } from "@t3tools/zm-client/deskPage";

import { cn } from "~/lib/utils";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import { safeHref } from "./format";

/** Static colour per settled state: the ticks never animate. */
const TICK: Record<SharedRun["status"], string> = {
  succeeded: "bg-success",
  failed: "bg-destructive",
  expired: "bg-destructive",
  lost: "bg-destructive/60",
  skipped: "bg-muted-foreground/30",
};

const STATUS_WORD: Record<SharedRun["status"], string> = {
  succeeded: "Succeeded",
  failed: "Failed",
  expired: "Expired",
  lost: "Lost",
  skipped: "Skipped",
};

const runDuration = (run: SharedRun) => {
  const seconds = Math.max(
    0,
    Math.round((Date.parse(run.ended_at) - Date.parse(run.started_at)) / 1000),
  );
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}m ${seconds % 60}s`
    : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};

function RunTicks(props: { runs: ReadonlyArray<SharedRun> }) {
  // Newest first in; oldest on the left, so the newest tick sits beside the job's name.
  return (
    <span className="flex shrink-0 items-center gap-0.5" aria-hidden>
      {props.runs.toReversed().map((run) => (
        <span key={run.id} className={cn("h-3 w-1 rounded-xs", TICK[run.status])} />
      ))}
    </span>
  );
}

function RunRow(props: { run: SharedRun; nowMs: number }) {
  const { run } = props;
  const href = run.url === undefined ? undefined : safeHref(run.url);
  const sentence =
    run.status === "failed" ? (run.reason ?? "Failed, reason not available") : run.result;
  return (
    <li className="flex min-w-0 items-baseline gap-2 text-xs">
      <span className={cn("size-1.5 shrink-0 translate-y-px rounded-full", TICK[run.status])} />
      <span className="shrink-0 text-muted-foreground tabular-nums">
        {formatRelativeTimeLabel(run.started_at, props.nowMs)}
      </span>
      <span className="shrink-0">{STATUS_WORD[run.status]}</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{sentence}</span>
      <span className="shrink-0 text-muted-foreground tabular-nums">{runDuration(run)}</span>
      {href === undefined ? null : (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="shrink-0 underline underline-offset-2"
        >
          Output
        </a>
      )}
    </li>
  );
}

/**
 * A job's recent runs as ticks; opened, each run's one-line result and output link. Collapsed
 * by default: run history is there to be opened, not streamed.
 */
export function JobStrip(props: { job: DeskJob; nowMs: number }) {
  const { job } = props;
  const label = jobLabel(job);
  return (
    <details className="group border-b last:border-b-0">
      <summary className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm">
        <span className="min-w-0 flex-1 truncate">
          {label.main}
          {label.detail === null ? null : (
            <span className="ml-2 text-muted-foreground text-xs">{label.detail}</span>
          )}
        </span>
        {job.sharing.state === "off" ? (
          <span className="shrink-0 text-muted-foreground text-xs">
            Sharing off, by {job.sharing.by}, {formatRelativeTimeLabel(job.sharing.at, props.nowMs)}
          </span>
        ) : hasNoRunRecorded(job) ? (
          <span className="shrink-0 text-muted-foreground text-xs">{NO_RUN_RECORDED}</span>
        ) : (
          <RunTicks runs={job.runs} />
        )}
      </summary>
      {job.sharing.state === "off" ? (
        <p className="px-3 pb-2 text-muted-foreground text-xs">
          Its runs and findings are not shared. Health still shows.
        </p>
      ) : job.runs.length === 0 ? (
        <p className="px-3 pb-2 text-muted-foreground text-xs">{noRunsListedText(job)}</p>
      ) : (
        <ul className="flex flex-col gap-1 px-3 pb-2">
          {job.runs.map((run) => (
            <RunRow key={run.id} run={run} nowMs={props.nowMs} />
          ))}
        </ul>
      )}
    </details>
  );
}
