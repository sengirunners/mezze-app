import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  afterPublish,
  buildReview,
  initialSelection,
  type PublishAnswer,
  type PublishFailure,
  publishCalls,
  type ReviewGroup,
  type ReviewJob,
  type ReviewSelection,
  settlePublish,
  takeBackWarning,
  withChoice,
} from "@t3tools/zm-client/automationReview";
import type { VisibleSetting } from "@t3tools/zm-client/automationVisibility";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { zmAutomationPublishPlan, zmAutomationTeamSet } from "./state";

const STAGE_NOTE: Record<ReviewJob["stage"], string> = {
  choose: "",
  published: "On zm now",
  pending: "Changes at the next pass",
  unlisted: "",
  stays: "",
};

/**
 * What publishing would do, before anything is: each job under the zm project that would read it,
 * who those readers are, and what they would see. Publish makes one change per project.
 */
export function ZmPublishReviewDialog(props: {
  environmentId: EnvironmentId;
  onClose: () => void;
}) {
  const { environmentId } = props;
  const atom = zmAutomationPublishPlan({ environmentId, input: {} });
  const plan = useEnvironmentQuery(atom);
  const { refresh } = useEnvironmentQueryRefresh(atom);
  const setTeam = useAtomCommand(zmAutomationTeamSet, {
    label: "automation publish",
    reportFailure: false,
  });
  const [picked, setPicked] = useState<ReviewSelection | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{
    changed: number;
    failures: ReadonlyArray<PublishFailure>;
  } | null>(null);
  const review = plan.data ? buildReview(plan.data) : null;
  const chosen = picked ?? (review ? initialSelection(review) : new Map());
  const calls = publishCalls(chosen);
  const warning = review ? takeBackWarning(review, chosen) : null;
  const titles = new Map(plan.data?.items.map((item) => [item.taskId, item.title]));

  const publish = async () => {
    setBusy(true);
    const answers: PublishAnswer[] = [];
    for (const call of calls) {
      const result = await setTeam({ environmentId, input: call });
      answers.push(
        result._tag === "Failure"
          ? { call, failed: String(squashAtomCommandFailure(result)) }
          : { call, result: result.value },
      );
    }
    const settled = settlePublish(answers, (taskId) => titles.get(taskId) ?? taskId);
    setOutcome(settled);
    // Changed jobs leave the selection; failed ones stay chosen for a retry.
    setPicked(afterPublish(chosen, settled.failures));
    setBusy(false);
    refresh();
  };

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : props.onClose())}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Review and publish</DialogTitle>
          <DialogDescription>
            Publishing puts a job in a zm project, where the people there can read it. Nothing
            changes until you press Publish.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {!plan.data || review === null ? (
            <p className="text-muted-foreground text-sm" role="status">
              {plan.error ?? "Loading…"}
            </p>
          ) : (
            <div className="flex flex-col gap-4">
              {plan.data.fileUnreadable ? (
                <p className="text-sm text-warning-foreground" role="alert">
                  The projects file can't be read, so automations stay on this machine until it is
                  fixed.
                </p>
              ) : null}
              {plan.data.runningProjects.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  This server publishes into no zm project. Add one under Publishing to zm first.
                </p>
              ) : null}
              {review.groups.map((group) => (
                <GroupBlock
                  key={group.project}
                  group={group}
                  selection={chosen}
                  onChoose={(taskId, setting) => setPicked(withChoice(chosen, taskId, setting))}
                />
              ))}
              {review.unlisted.length > 0 ? (
                <JobNotes title="Not on this server's list" jobs={review.unlisted} />
              ) : null}
              {review.stays.length > 0 ? (
                <JobNotes title="Stays on this machine" jobs={review.stays} />
              ) : null}
              {warning !== null ? (
                <p className="text-sm text-warning-foreground">{warning}</p>
              ) : null}
              {outcome !== null ? (
                <div className="flex flex-col gap-1 text-sm" role="status">
                  <p>
                    {outcome.changed === 0
                      ? "Nothing changed."
                      : `Changed ${outcome.changed} ${outcome.changed === 1 ? "job" : "jobs"}.`}
                  </p>
                  {outcome.failures.map((failure) => (
                    <p key={failure.taskId} className="text-destructive">
                      {`${failure.title}: ${failure.error}`}
                    </p>
                  ))}
                </div>
              ) : null}
            </div>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={props.onClose}>
            Close
          </Button>
          <Button disabled={busy || calls.length === 0} onClick={() => void publish()}>
            {chosen.size === 0
              ? "Publish"
              : `Publish ${chosen.size} ${chosen.size === 1 ? "job" : "jobs"}`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function GroupBlock(props: {
  group: ReviewGroup;
  selection: ReviewSelection;
  onChoose: (taskId: string, setting: VisibleSetting | undefined) => void;
}) {
  const { group } = props;
  return (
    <section className="flex flex-col gap-1">
      <h3 className="font-medium text-sm">{group.project}</h3>
      <p className="text-muted-foreground text-xs">
        {group.readers === null
          ? "zm couldn't say who reads this project."
          : `Read by ${group.readers.join(", ")}.`}
      </p>
      <ul className="flex flex-col">
        {group.jobs.map((job) => {
          const choice = props.selection.get(job.taskId);
          const publishing = choice !== undefined && choice.team === group.project;
          const share = (publishing ? choice.share : undefined) ?? job.share;
          return (
            <li key={job.taskId} className="flex flex-col gap-0.5 py-1">
              <label className="flex min-w-0 items-center gap-2 text-sm">
                {job.stage === "choose" ? (
                  <Checkbox
                    checked={publishing}
                    onCheckedChange={(on) =>
                      props.onChoose(
                        job.taskId,
                        on ? { team: group.project, share: job.share } : undefined,
                      )
                    }
                  />
                ) : job.stage === "published" ? (
                  <Checkbox
                    checked={choice !== undefined && choice.team === null}
                    onCheckedChange={(on) =>
                      props.onChoose(job.taskId, on ? { team: null } : undefined)
                    }
                  />
                ) : null}
                <span className="truncate">{job.title}</span>
                {job.status !== "active" ? (
                  <span className="text-muted-foreground text-xs">
                    {job.status === "finished" ? "Finished" : "Turned off"}
                  </span>
                ) : null}
                {STAGE_NOTE[job.stage] === "" ? null : (
                  <span className="text-muted-foreground text-xs">
                    {job.stage === "published"
                      ? `${STAGE_NOTE[job.stage]} · tick to take it back`
                      : STAGE_NOTE[job.stage]}
                  </span>
                )}
              </label>
              {job.stage === "choose" ? (
                <>
                  <ul className="list-disc pl-12 text-muted-foreground text-xs">
                    {job.exposed.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                  <label className="flex items-center gap-2 pl-10 text-muted-foreground text-xs">
                    <Checkbox
                      checked={share === "on"}
                      disabled={!publishing}
                      onCheckedChange={(on) =>
                        props.onChoose(job.taskId, {
                          team: group.project,
                          share: on ? "on" : "off",
                        })
                      }
                    />
                    A one-line result of each run, too
                  </label>
                </>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function JobNotes(props: { title: string; jobs: ReadonlyArray<ReviewJob> }) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="font-medium text-sm">{props.title}</h3>
      <ul className="flex flex-col gap-0.5">
        {props.jobs.map((job) => (
          <li key={job.taskId} className="text-xs">
            <span className="text-sm">{job.title}</span>
            <span className="text-muted-foreground">{` · ${job.note}`}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
