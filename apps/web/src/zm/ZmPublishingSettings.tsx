import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { projectClaimLines } from "@t3tools/zm-client/automationClaims";
import {
  type AutomationStoreMode,
  ZM_PROJECT_SLUG,
  type ZmAutomationProjectsSetResult,
  type ZmAutomationStoreSetResult,
} from "@t3tools/zm-client/automations";
import { publishNotices, savedStore, STORE_MODE_LABEL } from "@t3tools/zm-client/publishSettings";
import { XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  zmAutomationProjectsSet,
  zmAutomationPublishPlan,
  zmAutomationRecords,
  zmAutomationStoreSet,
} from "./state";

const MODES: ReadonlyArray<AutomationStoreMode> = ["z3", "zm"];

/**
 * Where this machine keeps its jobs and which zm projects it publishes into. Both are read when
 * the server starts, so a change here says a restart is needed; it never restarts the server.
 */
export function ZmPublishingSettings(props: { environmentId: EnvironmentId; canOperate: boolean }) {
  const { environmentId, canOperate } = props;
  // No jobs asked for: just the list, the file and what wins, without asking zm who reads what.
  const planAtom = zmAutomationPublishPlan({ environmentId, input: { taskIds: [] } });
  const plan = useEnvironmentQuery(planAtom);
  const { refresh } = useEnvironmentQueryRefresh(planAtom);
  const records = useEnvironmentQuery(zmAutomationRecords({ environmentId, input: {} }));
  const setProjects = useAtomCommand(zmAutomationProjectsSet, {
    label: "automation projects set",
    reportFailure: false,
  });
  const setStore = useAtomCommand(zmAutomationStoreSet, {
    label: "automation store set",
    reportFailure: false,
  });
  const [storeSaved, setStoreSaved] = useState<ZmAutomationStoreSetResult | null>(null);
  const [projectsSaved, setProjectsSaved] = useState<ZmAutomationProjectsSetResult | null>(null);
  const [adding, setAdding] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!plan.data || !records.data) {
    return (
      <li className="px-1.5 py-1 text-muted-foreground text-xs" role="status">
        {plan.error ?? records.error ?? "Loading…"}
      </li>
    );
  }
  const shown = plan.data.fileProjects ?? plan.data.runningProjects;
  const claims = new Map(projectClaimLines(records.data).map((line) => [line.project, line]));
  const store = storeSaved ?? savedStore(plan.data, records.data.mode);
  const notices = publishNotices({ plan: plan.data, storeSaved: store, projectsSaved });
  const name = adding.trim();
  const addProblem =
    name === ""
      ? null
      : !ZM_PROJECT_SLUG.test(name)
        ? "A zm project is named by its slug, such as harbor."
        : shown.includes(name)
          ? "Already on the list."
          : null;

  const change = async (input: { add?: ReadonlyArray<string>; remove?: ReadonlyArray<string> }) => {
    setBusy(true);
    setError(null);
    const result = await setProjects({ environmentId, input });
    if (result._tag === "Failure") setError(String(squashAtomCommandFailure(result)));
    else {
      setProjectsSaved(result.value);
      setAdding("");
    }
    setBusy(false);
    refresh();
  };
  const switchStore = async (mode: AutomationStoreMode) => {
    setBusy(true);
    setError(null);
    const result = await setStore({ environmentId, input: { mode } });
    if (result._tag === "Failure") setError(String(squashAtomCommandFailure(result)));
    else setStoreSaved(result.value);
    setBusy(false);
  };

  return (
    <>
      {notices.map((notice) => (
        <li key={notice} className="px-1.5 py-1 text-warning-foreground text-xs" role="status">
          {notice}
        </li>
      ))}
      <li className="flex items-center gap-2 px-1.5 py-1 text-xs">
        <span className="shrink-0 text-muted-foreground">Keep jobs in</span>
        <Select
          value={store?.mode ?? records.data.mode}
          onValueChange={(value) => void switchStore(value as AutomationStoreMode)}
          disabled={!canOperate || busy}
        >
          <SelectTrigger size="sm" aria-label="Where automations are kept">
            <SelectValue>{STORE_MODE_LABEL[store?.mode ?? records.data.mode]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {MODES.map((mode) => (
              <SelectItem key={mode} value={mode}>
                {STORE_MODE_LABEL[mode]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </li>
      {shown.length === 0 ? (
        <li className="px-1.5 py-1 text-muted-foreground text-xs">
          No zm project is listed, so every job stays on this machine.
        </li>
      ) : null}
      {shown.map((project) => {
        const claim = claims.get(project);
        return (
          <li key={project} className="flex min-w-0 items-center gap-2 px-1.5 py-1 text-sm">
            <span className="shrink-0">{project}</span>
            {claim === undefined ? null : (
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-xs",
                  claim.tone === "warning" ? "text-warning-foreground" : "text-muted-foreground",
                )}
              >
                {claim.text}
              </span>
            )}
            <Button
              size="icon-xs"
              variant="ghost"
              className="ml-auto"
              disabled={!canOperate || busy || plan.data?.envWins === true}
              aria-label={`Remove ${project} from the list`}
              onClick={() => void change({ remove: [project] })}
            >
              <XIcon />
            </Button>
          </li>
        );
      })}
      <li className="flex items-center gap-2 px-1.5 py-1">
        <Input
          size="sm"
          aria-label="Add a zm project"
          placeholder="zm project, such as harbor"
          spellCheck={false}
          value={adding}
          onChange={(event) => setAdding(event.target.value)}
        />
        <Button
          size="xs"
          variant="ghost"
          disabled={!canOperate || busy || name === "" || addProblem !== null || plan.data.envWins}
          onClick={() => void change({ add: [name] })}
        >
          Add
        </Button>
      </li>
      {addProblem === null ? null : (
        <li className="px-1.5 text-muted-foreground text-xs">{addProblem}</li>
      )}
      {error === null ? null : (
        <li className="px-1.5 py-1 text-destructive text-xs" role="alert">
          {error}
        </li>
      )}
    </>
  );
}
