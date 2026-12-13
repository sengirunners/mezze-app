// The Review and publish screen over the publish plan (TA-6): jobs grouped by the zm project that
// would read them, what is chosen, and the one `automationTeamSet` call each project needs. Pure.
import type {
  AutomationPublishItem,
  ZmAutomationPublishPlan,
  ZmAutomationTeamSetInput,
  ZmAutomationTeamSetResult,
} from "./automations.ts";
import type { VisibleSetting } from "./automationVisibility.ts";

/**
 * choose: not published, and a listed project would read it; published and pending (the next pass
 * does it) change nothing here; unlisted names a project this server cannot publish into; stays
 * has no project at all.
 */
export type ReviewStage = "choose" | "published" | "pending" | "unlisted" | "stays";

export interface ReviewJob {
  readonly taskId: string;
  readonly title: string;
  readonly status: AutomationPublishItem["status"];
  readonly stage: ReviewStage;
  /** The project that would read it, or null when none. */
  readonly project: string | null;
  /** One plain line: why it is where it is. */
  readonly note: string;
  readonly exposed: ReadonlyArray<string>;
  /** The file's `share` now. */
  readonly share: "on" | "off";
}

export interface ReviewGroup {
  readonly project: string;
  /** The project's owners and admins; null when zm could not say. */
  readonly readers: ReadonlyArray<string> | null;
  readonly jobs: ReadonlyArray<ReviewJob>;
}

export interface Review {
  readonly groups: ReadonlyArray<ReviewGroup>;
  /** Jobs that name a project this server does not publish into, each with its reason. */
  readonly unlisted: ReadonlyArray<ReviewJob>;
  readonly stays: ReadonlyArray<ReviewJob>;
}

export const TAKE_BACK_WARNING =
  "Taking a job back hides it at once, but zm keeps its copy for up to 30 days.";

const jobOf = (item: AutomationPublishItem, listed: ReadonlyArray<string>): ReviewJob => {
  const base = {
    taskId: item.taskId,
    title: item.title,
    status: item.status,
    exposed: item.exposed,
    // A missing `share` reads as on, as the file does.
    share: item.share ?? "on",
  };
  const { state } = item;
  switch (state.kind) {
    case "kept":
      return { ...base, stage: "unlisted", project: item.team, note: state.reason };
    case "published":
      return { ...base, stage: "published", project: state.project, note: item.why };
    case "publishing":
      return { ...base, stage: "pending", project: state.project, note: item.why };
    case "moving":
      return { ...base, stage: "pending", project: state.to, note: item.why };
    case "unpublishing":
      return { ...base, stage: "pending", project: state.project, note: item.why };
    case "local": {
      if (item.suggested === null) {
        return { ...base, stage: "stays", project: null, note: item.why };
      }
      return listed.includes(item.suggested)
        ? { ...base, stage: "choose", project: item.suggested, note: item.why }
        : {
            ...base,
            stage: "unlisted",
            project: item.suggested,
            note: `Its folder belongs to zm project ${item.suggested}, which is not on this server's list.`,
          };
    }
  }
};

export const buildReview = (plan: ZmAutomationPublishPlan): Review => {
  const jobs = plan.items.map((item) => jobOf(item, plan.runningProjects));
  const byProject = new Map<string, ReviewJob[]>();
  for (const job of jobs) {
    if (job.project === null || job.stage === "unlisted" || job.stage === "stays") continue;
    byProject.set(job.project, [...(byProject.get(job.project) ?? []), job]);
  }
  return {
    groups: [...byProject]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([project, members]) => ({
        project,
        readers: plan.readers.find((entry) => entry.project === project)?.names ?? null,
        jobs: members,
      })),
    unlisted: jobs.filter((job) => job.stage === "unlisted"),
    stays: jobs.filter((job) => job.stage === "stays"),
  };
};

/**
 * Jobs chosen to change, each with the team it goes to and whether run results go with it; team
 * null takes it back to this machine.
 */
export type ReviewSelection = ReadonlyMap<string, VisibleSetting>;

/**
 * Every active job a listed project would read, at the run-results level its file already says;
 * a turned-off or finished one is never chosen for you.
 */
export const initialSelection = (review: Review): ReviewSelection =>
  new Map(
    review.groups.flatMap((group) =>
      group.jobs
        .filter((job) => job.stage === "choose" && job.status === "active")
        .map((job) => [job.taskId, { team: group.project, share: job.share }] as const),
    ),
  );

export const withChoice = (
  selection: ReviewSelection,
  taskId: string,
  setting: VisibleSetting | undefined,
): ReviewSelection => {
  const next = new Map(selection);
  if (setting === undefined) next.delete(taskId);
  else next.set(taskId, setting);
  return next;
};

/**
 * One call per target project and run-results level, in name order, with `null` (Only this
 * machine) last. `share` is sent whenever the choice names it, so publishing never inherits it unseen.
 */
export const publishCalls = (
  selection: ReviewSelection,
): ReadonlyArray<ZmAutomationTeamSetInput> => {
  const byCall = new Map<string, { setting: VisibleSetting; taskIds: string[] }>();
  for (const [taskId, setting] of selection) {
    const key = `${setting.team ?? ""}\u0000${setting.share ?? ""}`;
    const entry = byCall.get(key) ?? { setting, taskIds: [] };
    entry.taskIds.push(taskId);
    byCall.set(key, entry);
  }
  return [...byCall.values()]
    .sort(
      ({ setting: left }, { setting: right }) =>
        Number(left.team === null) - Number(right.team === null) ||
        (left.team ?? "").localeCompare(right.team ?? "") ||
        (left.share ?? "").localeCompare(right.share ?? ""),
    )
    .map(({ setting, taskIds }) => ({
      taskIds,
      team: setting.team,
      ...(setting.share === undefined ? {} : { share: setting.share }),
    }));
};

/** What stays chosen after a publish: only the jobs that did not change, so a second press retries just those. */
export const afterPublish = (
  selection: ReviewSelection,
  failures: ReadonlyArray<PublishFailure>,
): ReviewSelection => {
  const failed = new Set(failures.map((failure) => failure.taskId));
  return new Map([...selection].filter(([taskId]) => failed.has(taskId)));
};

/** Said beside Publish while a chosen job already on zm goes back to this machine. */
export const takeBackWarning = (review: Review, selection: ReviewSelection): string | null => {
  const onZm = new Set(
    review.groups.flatMap((group) =>
      group.jobs.filter((job) => job.stage !== "choose").map((job) => job.taskId),
    ),
  );
  return [...selection].some(([taskId, setting]) => setting.team === null && onZm.has(taskId))
    ? TAKE_BACK_WARNING
    : null;
};

export interface PublishFailure {
  readonly taskId: string;
  readonly title: string;
  readonly error: string;
}

/** What each call answered: its result, or the message of a call that failed whole. */
export type PublishAnswer =
  | { readonly call: ZmAutomationTeamSetInput; readonly result: ZmAutomationTeamSetResult }
  | { readonly call: ZmAutomationTeamSetInput; readonly failed: string };

/** Counts the jobs that changed and names each that did not, by title and with its own reason. */
export const settlePublish = (
  answers: ReadonlyArray<PublishAnswer>,
  titleOf: (taskId: string) => string,
): { readonly changed: number; readonly failures: ReadonlyArray<PublishFailure> } => {
  let changed = 0;
  const failures: PublishFailure[] = [];
  for (const answer of answers) {
    if ("failed" in answer) {
      for (const taskId of answer.call.taskIds) {
        failures.push({ taskId, title: titleOf(taskId), error: answer.failed });
      }
      continue;
    }
    for (const entry of answer.result.results) {
      if (entry.ok) changed += 1;
      else {
        failures.push({
          taskId: entry.taskId,
          title: titleOf(entry.taskId),
          error: entry.error ?? "It was not changed.",
        });
      }
    }
  }
  return { changed, failures };
};
