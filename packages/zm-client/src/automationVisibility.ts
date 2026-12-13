// Who can see a job: the file's `team` and `share` as the one choice a person makes (TA-6). Pure,
// so web and mobile read a job the same way.
import type { AutomationSummary } from "./automations.ts";

/** machine: nothing leaves this machine; health: the job and its health; results: and each run's result. */
export type VisibleTo = "machine" | "health" | "results";

export interface VisibleSetting {
  readonly team: string | null;
  /** Left out when the level says nothing about it: a job back on this machine keeps its `share`. */
  readonly share?: "on" | "off";
}

const named = (team: string | null | undefined) => {
  const trimmed = team?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
};

/** The level a job's `team` and `share` add up to; no team keeps it on this machine whatever `share` says. */
export const visibleToOf = (
  job: Pick<AutomationSummary, "team" | "share">,
): { readonly level: VisibleTo; readonly team: string | null } => {
  const team = named(job.team);
  if (team === null) return { level: "machine", team: null };
  return { level: job.share === "off" ? "health" : "results", team };
};

/** The `team` and `share` a level asks for. `project` is the team a level above `machine` names. */
export const visibleToSetting = (level: VisibleTo, project: string | null): VisibleSetting => {
  if (level === "machine" || project === null) return { team: null };
  return { team: project, share: level === "health" ? "off" : "on" };
};

export const visibleToLabel = (level: VisibleTo, team: string | null): string => {
  if (level === "machine" || team === null) return "Only this machine";
  return level === "health"
    ? `${team}: job and health only`
    : `${team}: job, health and run results`;
};

export interface VisibleChoice {
  readonly key: string;
  readonly level: VisibleTo;
  readonly project: string | null;
  readonly label: string;
}

/**
 * What the control offers: this machine, then each listed project at both levels. A team the
 * file names that is not listed stays in the list, so the current choice is always there.
 */
export const visibleToChoices = (
  listed: ReadonlyArray<string>,
  current: Pick<AutomationSummary, "team" | "share">,
): ReadonlyArray<VisibleChoice> => {
  const now = visibleToOf(current);
  const projects = now.team === null || listed.includes(now.team) ? listed : [...listed, now.team];
  return [
    { key: "machine", level: "machine", project: null, label: visibleToLabel("machine", null) },
    ...projects.flatMap((project) =>
      (["health", "results"] as const).map((level) => ({
        key: `${level}:${project}`,
        level,
        project,
        label: visibleToLabel(level, project),
      })),
    ),
  ];
};

export const visibleChoiceKey = (job: Pick<AutomationSummary, "team" | "share">): string => {
  const { level, team } = visibleToOf(job);
  return level === "machine" ? "machine" : `${level}:${team}`;
};
