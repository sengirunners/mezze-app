import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { plainDateTime } from "@t3tools/zm-client/automationList";
import {
  buildTeamList,
  TEAM_DESK_ROWS,
  type TeamDesk,
  TEAM_EMPTY_TEXT,
  teamDeskOpen,
  teamDeskProjects,
  teamDeskRollup,
  teamNotes,
  type TeamRow,
  teamRunLine,
} from "@t3tools/zm-client/teamAutomations";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import { PlainLoadError, Section } from "./automationSection";
import { zmAutomationTeam, zmAutomations } from "./state";

/**
 * Every job in zm across the team's machines, grouped by desk (zm-7amz.5.3, zm-7amz.4). Rows on
 * other machines are read-only; this machine's jobs are changed in its own list below.
 */
export function ZmTeamAutomations(props: { environmentId: EnvironmentId; visible: boolean }) {
  const { environmentId } = props;
  const [open, setOpen] = useState(true);
  // Desks a person tapped: each flips from its default, folded when large.
  const [tappedDesks, setTappedDesks] = useState<ReadonlySet<string>>(new Set());
  const team = useEnvironmentQuery(
    props.visible && open ? zmAutomationTeam({ environmentId, input: {} }) : null,
  );
  // This machine's own summaries: the file's desk until zm carries it, and a run to open.
  const local = useEnvironmentQuery(
    props.visible && open ? zmAutomations({ environmentId, input: {} }) : null,
  );
  const summaries = new Map(local.data?.automations.map((entry) => [entry.taskId, entry]));
  const desks = team.data ? buildTeamList(team.data, (taskId) => summaries.get(taskId)?.desk) : [];
  const jobs = desks.reduce((sum, desk) => sum + desk.rows.length, 0);
  const notes = team.data ? teamNotes(team.data) : [];

  return (
    <Section
      title="Team"
      {...(team.data ? { count: jobs } : {})}
      rollup="Every job in zm, on every machine"
      open={open}
      onToggle={() => setOpen((current) => !current)}
    >
      {!team.data ? (
        <li>
          {team.error ? (
            <PlainLoadError
              sentence="Couldn't read the team's jobs from zm."
              detail={team.error}
              onRetry={team.refresh}
            />
          ) : (
            <p className="px-1.5 py-1 text-muted-foreground text-xs" role="status">
              Loading…
            </p>
          )}
        </li>
      ) : jobs === 0 && notes.length === 0 ? (
        <li className="px-1.5 py-1 text-muted-foreground text-xs">{TEAM_EMPTY_TEXT}</li>
      ) : (
        desks.map((desk) => (
          <DeskGroup
            key={desk.key}
            desk={desk}
            environmentId={environmentId}
            summaries={summaries}
            open={teamDeskOpen(desk, tappedDesks)}
            onToggle={() =>
              setTappedDesks((current) => {
                const next = new Set(current);
                if (next.has(desk.key)) next.delete(desk.key);
                else next.add(desk.key);
                return next;
              })
            }
          />
        ))
      )}
      {notes.map((note) => (
        <li key={note} className="px-1.5 py-1 text-muted-foreground text-xs">
          {note}
        </li>
      ))}
    </Section>
  );
}

type Summaries = ReadonlyMap<string, { readonly runs: ReadonlyArray<LocalRun> }>;
type LocalRun = { readonly threadId: string | null; readonly url: string | null };

function DeskGroup(props: {
  desk: TeamDesk;
  environmentId: EnvironmentId;
  summaries: Summaries;
  open: boolean;
  onToggle: () => void;
}) {
  const { desk } = props;
  const hidden = desk.rows.length - TEAM_DESK_ROWS;
  return (
    <li className="flex flex-col">
      <Section
        title={desk.title}
        count={desk.rows.length}
        rollup={teamDeskRollup(desk)}
        open={props.open}
        onToggle={props.onToggle}
      >
        {teamDeskProjects(desk).map((project, _, projects) => (
          <li key={project} className="px-1.5 py-1 text-xs">
            <Link
              to="/zm/desks/$project/$slug"
              params={{ project, slug: desk.key }}
              search={{ environmentId: props.environmentId }}
              className="text-foreground underline underline-offset-2"
            >
              {projects.length === 1 ? "Open desk page" : `Open desk page in ${project}`}
            </Link>
          </li>
        ))}
        {desk.rows.slice(0, TEAM_DESK_ROWS).map((row) => (
          <TeamRowItem
            key={row.automation.id}
            row={row}
            environmentId={props.environmentId}
            lastRun={
              row.onThisHome ? props.summaries.get(row.automation.taskId)?.runs[0] : undefined
            }
          />
        ))}
        {hidden > 0 ? (
          <li className="px-1.5 py-1 text-muted-foreground text-xs">{`and ${hidden} more`}</li>
        ) : null}
      </Section>
    </li>
  );
}

function TeamRowItem(props: {
  row: TeamRow;
  environmentId: EnvironmentId;
  lastRun: LocalRun | undefined;
}) {
  const { row, lastRun } = props;
  const job = row.automation;
  const run = teamRunLine(job);
  const tone = run.tone;
  const status = run.at === null ? run.text : `${run.text} ${formatRelativeTimeLabel(run.at)}`;
  const next = run.next === null ? null : plainDateTime(run.next);
  return (
    <li className="flex min-w-0 items-start gap-2 rounded-md px-1.5 py-1.5">
      <span
        className={cn(
          "mt-1.5 size-2 shrink-0 rounded-full",
          tone === "ok"
            ? "bg-success"
            : tone === "warning"
              ? "bg-warning"
              : "bg-muted-foreground/40",
        )}
        aria-hidden
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm">{job.name}</span>
        <span className="truncate text-muted-foreground text-xs">
          {row.onThisHome ? `${job.home} (this machine)` : job.home}
          {job.owner === null ? "" : ` · ${job.owner}`}
          {` · ${job.project}`}
        </span>
        <span className="truncate text-xs">
          <span
            className={tone === "warning" ? "text-warning-foreground" : "text-muted-foreground"}
          >
            {lastRun?.threadId ? (
              <Link
                to="/$environmentId/$threadId"
                params={{
                  environmentId: props.environmentId,
                  threadId: ThreadId.make(lastRun.threadId),
                }}
                className="hover:underline"
              >
                {status}
              </Link>
            ) : lastRun?.url ? (
              <a href={lastRun.url} target="_blank" rel="noreferrer" className="hover:underline">
                {status}
              </a>
            ) : (
              status
            )}
          </span>
          {next === null ? null : (
            <span className="text-muted-foreground">{` · next ${next}`}</span>
          )}
          {row.alsoOn.length === 0 ? null : (
            <span className="text-warning-foreground">{` · Also on ${row.alsoOn.join(", ")}`}</span>
          )}
        </span>
      </span>
    </li>
  );
}
