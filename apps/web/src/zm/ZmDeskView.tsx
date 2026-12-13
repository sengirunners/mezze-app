import {
  deskPageSections,
  noRunJobsLabel,
  quietJobsLabel,
  splitJobsForFold,
} from "@t3tools/zm-client/deskPage";
import { type DeskAsk, type DeskJob, deskNeeds, jobsSummary } from "@t3tools/zm-client/deskBlocks";

import { SidebarInset } from "~/components/ui/sidebar";

import { BlockCard } from "./blocks/BlockCard";
import { JobStrip } from "./blocks/JobStrip";
import { NeedsYou } from "./blocks/NeedsYou";

const HEADING = "font-medium text-muted-foreground text-xs uppercase tracking-wide";

/**
 * A desk, top to bottom: what needs you, the blocks its jobs publish, then its jobs on one line
 * (opened, a job's recent runs). Run history is there to be opened, not streamed.
 */
export function ZmDeskView(props: {
  title: string;
  subtitle: string;
  jobs: ReadonlyArray<DeskJob>;
  asks: ReadonlyArray<DeskAsk>;
  nowMs: number;
  notes: ReadonlyArray<string>;
  /** Said when the desk has no jobs, in place of the sections. */
  emptyText: string;
  onOpenAsk: (askId: string) => void;
}) {
  const { jobs, nowMs } = props;
  const needs = deskNeeds(jobs, props.asks, nowMs);
  const { header, blocks } = deskPageSections(jobs, nowMs);
  const { attention, quiet, noRun } = splitJobsForFold(jobs);
  return (
    <SidebarInset className="h-dvh min-h-0">
      <div className="h-full overflow-y-auto scrollbar-gutter-both pt-safe pr-safe pb-safe pl-safe">
        <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-4 md:px-6">
          <header className="flex flex-col gap-0.5 ps-10 md:ps-0">
            <h1 className="font-semibold text-xl">{props.title}</h1>
            <p className="text-muted-foreground text-sm">{props.subtitle}</p>
          </header>
          {jobs.length === 0 ? (
            <p className="text-muted-foreground text-sm">{props.emptyText}</p>
          ) : (
            <>
              {header.length === 0 ? null : (
                <section className="flex flex-col gap-2">
                  <h2 className={HEADING}>At a glance</h2>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {header.map(({ key, block, stale, job }) => (
                      <BlockCard
                        key={`${job.id}/${key}`}
                        block={block}
                        stale={stale}
                        nowMs={nowMs}
                        source={job}
                        prominent
                      />
                    ))}
                  </div>
                </section>
              )}
              <section className="flex flex-col gap-2">
                <h2 className={HEADING}>Needs you</h2>
                <NeedsYou needs={needs} onOpenAsk={props.onOpenAsk} />
              </section>
              {blocks.length === 0 ? null : (
                <section className="flex flex-col gap-2">
                  <h2 className={HEADING}>Blocks</h2>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {blocks.map(({ key, block, stale, job }) => (
                      <BlockCard
                        key={`${job.id}/${key}`}
                        block={block}
                        stale={stale}
                        nowMs={nowMs}
                        source={job}
                      />
                    ))}
                  </div>
                </section>
              )}
              <section className="flex flex-col gap-2">
                <h2 className={HEADING}>Jobs</h2>
                <p className="text-muted-foreground text-sm">{jobsSummary(jobs)}</p>
                <div className="rounded-lg border">
                  {attention.map((job) => (
                    <JobStrip key={job.id} job={job} nowMs={nowMs} />
                  ))}
                  <FoldedJobs label={quietJobsLabel(quiet.length)} jobs={quiet} nowMs={nowMs} />
                  <FoldedJobs label={noRunJobsLabel(noRun.length)} jobs={noRun} nowMs={nowMs} />
                </div>
              </section>
            </>
          )}
          {props.notes.map((note) => (
            <p key={note} className="text-muted-foreground text-xs">
              {note}
            </p>
          ))}
        </main>
      </div>
    </SidebarInset>
  );
}

/** Jobs behind one closed row; nothing when there are none. */
function FoldedJobs(props: { label: string; jobs: ReadonlyArray<DeskJob>; nowMs: number }) {
  if (props.jobs.length === 0) return null;
  return (
    <details className="group border-b last:border-b-0">
      <summary className="cursor-pointer px-3 py-2 text-muted-foreground text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        {props.label}
      </summary>
      <div className="border-t">
        {props.jobs.map((job) => (
          <JobStrip key={job.id} job={job} nowMs={props.nowMs} />
        ))}
      </div>
    </details>
  );
}
