import type { EnvironmentId } from "@t3tools/contracts";
import { ScheduledTaskId } from "@t3tools/contracts";
import { HOME } from "@t3tools/zm-client/copy";
import { CARD } from "@t3tools/zm-client/copy";
import { useAtomRefresh } from "@effect/atom-react";
import { PauseIcon, RefreshCw } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

import { useAllDecisions } from "./all/allDecisions";
import { zmAutomations, zmDecisions, zmDecisionsBackground } from "./state";

/**
 * Things that went wrong, each with the button that fixes it: a machine whose list could not be
 * read (Retry) and a failing automation (Pause it). Nothing here only says "look".
 */
export function ZmWentWrong(props: { readonly environmentId: EnvironmentId }) {
  const { problems } = useAllDecisions();
  const failing = useFailingAutomations(props.environmentId);
  if (problems.length === 0 && failing.length === 0) return null;
  return (
    <section aria-labelledby="z3-home-went-wrong" className="flex flex-col gap-1 px-2 pt-2">
      <h2 id="z3-home-went-wrong" className="px-1 font-medium text-sm">
        {HOME.wentWrong}{" "}
        <span className="text-muted-foreground tabular-nums">
          {problems.length + failing.length}
        </span>
      </h2>
      <ul className="flex flex-col">
        {problems.map((problem) => (
          <MachineRow
            key={problem.environmentId}
            environmentId={problem.environmentId as EnvironmentId}
            primary={problem.environmentId === props.environmentId}
            machine={problem.machine}
          />
        ))}
        {failing.map((task) => (
          <AutomationRow
            key={task.taskId}
            environmentId={props.environmentId}
            taskId={task.taskId}
            title={task.title}
            streak={task.failureStreak}
          />
        ))}
      </ul>
    </section>
  );
}

function useFailingAutomations(environmentId: EnvironmentId) {
  const list = useEnvironmentQuery(zmAutomations({ environmentId, input: {} })).data;
  return (list?.automations ?? []).filter(
    (task) => task.incidentAt !== null && task.autoPausedAt === null,
  );
}

const ROW = "flex min-h-9 items-center gap-2 rounded-md px-1.5 text-sm";

function MachineRow(props: {
  environmentId: EnvironmentId;
  primary: boolean;
  machine: string | undefined;
}) {
  const family = props.primary ? zmDecisions : zmDecisionsBackground;
  const retry = useAtomRefresh(family({ environmentId: props.environmentId, input: {} }));
  return (
    <li className={ROW}>
      <span className="min-w-0 flex-1 truncate">
        Items on {props.machine ?? "another machine"} may be missing.
      </span>
      <Button size="xs" variant="outline" onClick={retry}>
        <RefreshCw />
        {CARD.tryAgain}
      </Button>
    </li>
  );
}

function AutomationRow(props: {
  environmentId: EnvironmentId;
  taskId: string;
  title: string;
  streak: number;
}) {
  const [busy, setBusy] = useState(false);
  const setEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "home automation pause",
  });
  return (
    <li className={ROW}>
      <span className="min-w-0 flex-1 truncate">
        {props.title} failed{props.streak > 1 ? ` ${props.streak} times in a row` : ""}.
      </span>
      <Button
        size="xs"
        variant="outline"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void setEnabled({
            environmentId: props.environmentId,
            input: { id: ScheduledTaskId.make(props.taskId), enabled: false },
          })
            .then((result) => {
              if (result._tag !== "Failure") return;
              toastManager.add(
                stackedThreadToast({ type: "error", title: `Could not pause ${props.title}` }),
              );
            })
            .finally(() => setBusy(false));
        }}
      >
        <PauseIcon />
        {CARD.pauseIt}
      </Button>
    </li>
  );
}
