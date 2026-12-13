// What the "Publishing to zm" settings tell a person about the saved list and store (TA-6). Pure.
import type {
  AutomationStoreMode,
  ZmAutomationProjectsSetResult,
  ZmAutomationPublishPlan,
  ZmAutomationStoreSetResult,
} from "./automations.ts";

export const STORE_MODE_LABEL: Readonly<Record<AutomationStoreMode, string>> = {
  z3: "Mezze, on this machine",
  zm: "zm records",
};

const sameList = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.length === right.length && left.every((name, at) => name === right[at]);

/**
 * The store choice saved for the next start, as the setter would have answered it, so a reload
 * still shows a pending switch. Null when nothing is saved.
 */
export const savedStore = (
  plan: Pick<ZmAutomationPublishPlan, "storeFile" | "storeEnvWins">,
  runningMode: AutomationStoreMode,
): Pick<ZmAutomationStoreSetResult, "mode" | "envWins" | "runningMode"> | null =>
  plan.storeFile === undefined || plan.storeFile === null
    ? null
    : { mode: plan.storeFile, envWins: plan.storeEnvWins === true, runningMode };

/**
 * Notices for the settings: a list that cannot be read, an env list or store that wins, and a
 * saved choice the running server has not picked up, which only a restart applies.
 */
export const publishNotices = (input: {
  readonly plan: Pick<
    ZmAutomationPublishPlan,
    "runningProjects" | "fileProjects" | "fileUnreadable" | "envWins"
  >;
  /** The store setter's last answer, else the saved choice from `savedStore`. */
  readonly storeSaved: Pick<ZmAutomationStoreSetResult, "mode" | "envWins" | "runningMode"> | null;
  readonly projectsSaved?: Pick<ZmAutomationProjectsSetResult, "restartNeeded" | "warning"> | null;
}): ReadonlyArray<string> => {
  const { plan, storeSaved, projectsSaved } = input;
  const notices: string[] = [];
  if (plan.fileUnreadable) {
    notices.push(
      "The projects file can't be read, so this server keeps automations in Mezze until it is fixed.",
    );
  }
  if (plan.envWins) {
    notices.push(
      "Z3_AUTOMATION_PROJECTS is set on this server, so it wins over the list here; change it there and restart.",
    );
  }
  const listDiffers =
    plan.fileProjects !== null && !sameList(plan.fileProjects, plan.runningProjects);
  if (!plan.envWins && (listDiffers || projectsSaved?.restartNeeded === true)) {
    notices.push("Restart this server to publish into the saved list.");
  }
  if (projectsSaved?.warning !== undefined) notices.push(projectsSaved.warning);
  if (storeSaved !== null && storeSaved.mode !== storeSaved.runningMode) {
    notices.push(
      storeSaved.envWins
        ? "Z3_AUTOMATION_STORE is set on this server, so it wins over this choice; unset it and restart."
        : `Restart this server to keep automations in ${STORE_MODE_LABEL[storeSaved.mode]}.`,
    );
  }
  return notices;
};
