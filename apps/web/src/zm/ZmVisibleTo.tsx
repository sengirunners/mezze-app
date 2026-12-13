import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { TAKE_BACK_WARNING } from "@t3tools/zm-client/automationReview";
import type { AutomationSummary } from "@t3tools/zm-client/automations";
import {
  type VisibleSetting,
  visibleChoiceKey,
  visibleToChoices,
  visibleToOf,
  visibleToSetting,
} from "@t3tools/zm-client/automationVisibility";

import { MenuRadioGroup, MenuRadioItem } from "~/components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { zmAutomationRecords, zmAutomationTeamSet } from "./state";

type Visible = Pick<AutomationSummary, "team" | "share">;

/** The zm projects this machine publishes into: what a job can be made visible to. */
export function useListedProjects(environmentId: EnvironmentId, visible: boolean) {
  const records = useEnvironmentQuery(
    visible ? zmAutomationRecords({ environmentId, input: {} }) : null,
  );
  return records.data?.claims.map((claim) => claim.project) ?? [];
}

/**
 * Sets who can see jobs, one call; a job that could not be changed is named in a toast. Taking a
 * job that had a team back to this machine says zm keeps its copy for a while.
 */
export function useSetVisibleTo() {
  const set = useAtomCommand(zmAutomationTeamSet, {
    label: "automation visible to",
    reportFailure: false,
  });
  return async (
    environmentId: EnvironmentId,
    taskIds: ReadonlyArray<string>,
    setting: VisibleSetting,
    from: Visible,
  ) => {
    const result = await set({
      environmentId,
      input: { taskIds, team: setting.team, ...(setting.share ? { share: setting.share } : {}) },
    });
    const problem =
      result._tag === "Failure"
        ? String(squashAtomCommandFailure(result))
        : result.value.results.find((entry) => !entry.ok)?.error;
    if (problem !== undefined) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not change who can see it",
          description: problem,
        }),
      );
    } else if (setting.team === null && visibleToOf(from).team !== null) {
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: "Back on this machine",
          description: TAKE_BACK_WARNING,
        }),
      );
    }
    return problem === undefined;
  };
}

/** The editor's control: a Select over the same choices as the row's menu. */
export function VisibleToSelect(props: {
  current: Visible;
  /** What is picked now when it differs from `current`: the key of a choice. */
  picked: string | null;
  listed: ReadonlyArray<string>;
  onPick: (key: string) => void;
}) {
  const choices = visibleToChoices(props.listed, props.current);
  const key = props.picked ?? visibleChoiceKey(props.current);
  return (
    <Select value={key} onValueChange={(value) => props.onPick(String(value))}>
      <SelectTrigger size="sm" aria-label="Visible to">
        <SelectValue>{choices.find((choice) => choice.key === key)?.label}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {choices.map((choice) => (
          <SelectItem key={choice.key} value={choice.key}>
            {choice.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** The row menu's items: the same choices, the current one marked. */
export function VisibleToMenuItems(props: {
  current: Visible;
  listed: ReadonlyArray<string>;
  onPick: (setting: VisibleSetting) => void;
}) {
  const choices = visibleToChoices(props.listed, props.current);
  return (
    <MenuRadioGroup
      value={visibleChoiceKey(props.current)}
      onValueChange={(value) => {
        const choice = choices.find((entry) => entry.key === value);
        if (choice) props.onPick(visibleToSetting(choice.level, choice.project));
      }}
    >
      {choices.map((choice) => (
        <MenuRadioItem key={choice.key} value={choice.key}>
          {choice.label}
        </MenuRadioItem>
      ))}
    </MenuRadioGroup>
  );
}
