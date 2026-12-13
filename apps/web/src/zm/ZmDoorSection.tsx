import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ScheduledTaskListResult } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ZmDoorDelivery, ZmDoorStatus, ZmDoorTask } from "@t3tools/zm-client/schema";
import { CopyIcon } from "lucide-react";
import { useContext, useEffect, useState } from "react";

import { FoldedSettingsSection } from "~/components/settings/FoldedSettingsSection";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "~/components/settings/itemRows";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { requestConfirmDialog } from "~/confirmDialog";
import { namedClipboardTarget, useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useEnvironmentQuerySelector } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import { zmDoorDeliveries, zmDoorRotate, zmDoorSetOn, zmDoorStatus } from "./state";

const STATE_NOTE: Partial<Record<ZmDoorStatus["state"], string>> = {
  "zm-unreachable": "Mezze can't reach zm on this Mac.",
  unavailable: "Your zm home hasn't opened its door yet, so tasks can't get a public URL.",
  unsupported: "This zm version has no door. Update zm.",
  "no-project": "This Mac isn't in a zm team project, so there is no zm home to give tasks a URL.",
};

const loadStatus = (registry: Parameters<typeof runAtomCommand>[0], environmentId: EnvironmentId) =>
  runAtomCommand(
    registry,
    zmDoorStatus,
    { environmentId, input: {} },
    { label: "zm door status", reportFailure: false, reportDefect: true },
  );

// Switched on while the zm home's door is closed stays switchable, so it can be turned off.
const canSwitch = (status: ZmDoorStatus | null) =>
  status !== null &&
  (status.state === "on" ||
    status.state === "off" ||
    (status.state === "unavailable" && status.on));

// Which webhook tasks exist, by name and token: the door's list changes when this does.
const webhookKey = (result: AsyncResult.AsyncResult<ScheduledTaskListResult, unknown>) =>
  JSON.stringify(
    AsyncResult.getOrElse(result, () => ({ tasks: [] })).tasks.flatMap((task) =>
      task.webhook ? [[task.id, task.title, task.webhook.path]] : [],
    ),
  );

const failure = <A, E>(result: AtomCommandResult<A, E>) =>
  result._tag === "Failure" && !isAtomCommandInterrupted(result)
    ? String(squashAtomCommandFailure(result))
    : null;

/**
 * Settings > Scheduled tasks: the zm home's door gives each webhook task a public URL and
 * forwards its deliveries to this Mac. The URLs are credentials, so only operate scope sees them.
 */
export function ZmDoorSection(props: { readonly environmentId: EnvironmentId }) {
  const canUse = useAtomValue(zmDoorStatus.permissionAtom(props.environmentId));
  const webhooks = useEnvironmentQuerySelector(
    canUse
      ? serverEnvironment.scheduledTasksLive({ environmentId: props.environmentId, input: {} })
      : null,
    webhookKey,
  );
  if (!canUse) return null;
  return (
    <FoldedSettingsSection id="zm-door" title="Public webhook URLs">
      {/* Remounts, and so refetches, when the webhook tasks change. */}
      <DoorBody key={webhooks} environmentId={props.environmentId} />
    </FoldedSettingsSection>
  );
}

function DoorBody({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const registry = useContext(RegistryContext);
  const setOn = useAtomCommand(zmDoorSetOn, { label: "zm door set on", reportFailure: false });
  const [status, setStatus] = useState<ZmDoorStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    const result = await loadStatus(registry, environmentId);
    if (result._tag === "Success") setStatus(result.value);
    else setError(failure(result));
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the status is an operate-scoped command (door URLs are credentials), so the opened section fetches it itself
  useEffect(() => {
    let live = true;
    void loadStatus(registry, environmentId).then((result) => {
      if (!live) return;
      if (result._tag === "Success") setStatus(result.value);
      else setError(failure(result));
    });
    return () => {
      live = false;
    };
  }, [registry, environmentId]);

  const toggle = async (on: boolean) => {
    setBusy(true);
    setError(null);
    const result = await setOn({ environmentId, input: { on } }).finally(() => setBusy(false));
    setError(failure(result));
    await refresh();
  };

  const note = status === null ? null : (STATE_NOTE[status.state] ?? null);
  return (
    <>
      <div className={ITEM_ROW_CLASSNAME}>
        <div className={ITEM_ROW_INNER_CLASSNAME}>
          <div className="min-w-0 flex-1 space-y-1">
            <h3 className="text-sm font-medium text-foreground">Give webhook tasks a public URL</h3>
            <p className="text-xs text-muted-foreground">
              Your zm home takes calls from other apps at these URLs and passes them to this Mac,
              holding them while it is asleep.
            </p>
          </div>
          <Switch
            checked={status?.on ?? false}
            disabled={busy || !canSwitch(status)}
            aria-label="Give webhook tasks a public URL"
            onCheckedChange={(checked) => void toggle(Boolean(checked))}
          />
        </div>
        {status === null && error === null ? (
          <p className="mt-2 text-xs text-muted-foreground" role="status">
            Loading…
          </p>
        ) : null}
        {note !== null ? <p className="mt-2 text-xs text-muted-foreground">{note}</p> : null}
        {error !== null ? <p className="mt-2 text-xs text-destructive">{error}</p> : null}
      </div>
      {status?.state === "on" && status.tasks.length === 0 ? (
        <p className="px-4 py-3 text-xs text-muted-foreground">
          No webhook tasks yet. Turn on "When another app asks" on a task to get a URL.
        </p>
      ) : null}
      {status?.state === "on"
        ? status.tasks.map((task) => (
            <DoorTaskRow
              key={task.taskId}
              environmentId={environmentId}
              task={task}
              onChanged={() => void refresh()}
            />
          ))
        : null}
    </>
  );
}

function DoorTaskRow(props: {
  readonly environmentId: EnvironmentId;
  readonly task: ZmDoorTask;
  readonly onChanged: () => void;
}) {
  const { environmentId, task, onChanged } = props;
  const rotate = useAtomCommand(zmDoorRotate, { label: "zm door rotate", reportFailure: false });
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: namedClipboardTarget("public webhook URL"),
  });
  const [rotating, setRotating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rotateUrl = async () => {
    const question = "Rotate this public URL?\nThe current URL stops working.";
    const confirmed =
      (await requestConfirmDialog(question, { variant: "destructive" })) ??
      window.confirm(question);
    if (!confirmed) return;
    setRotating(true);
    setError(null);
    const result = await rotate({ environmentId, input: { taskId: task.taskId } }).finally(() =>
      setRotating(false),
    );
    setError(failure(result));
    onChanged();
  };

  const last =
    task.lastAt === undefined
      ? "No deliveries yet"
      : `Last delivery ${formatRelativeTimeLabel(task.lastAt)}${task.lastState ? `: ${task.lastState}` : ""}`;
  return (
    <div className={ITEM_ROW_CLASSNAME}>
      <div className="space-y-1.5">
        <h4 className="text-sm font-medium text-foreground">{task.title}</h4>
        <div className="flex items-center gap-2">
          <Input
            readOnly
            aria-label={`Public URL for ${task.title}`}
            value={task.url ?? "Waiting for a URL from your zm home…"}
            onFocus={(event) => event.currentTarget.select()}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={task.url === undefined}
            onClick={() => task.url && copyToClipboard(task.url, undefined)}
          >
            <CopyIcon />
            {isCopied ? "Copied" : "Copy"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={rotating || task.url === undefined}
            onClick={() => void rotateUrl()}
          >
            Rotate
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          {last}
          {task.queued > 0 ? ` · ${task.queued} waiting for this Mac` : ""}
        </p>
        {error !== null ? <p className="text-xs text-destructive">{error}</p> : null}
        <DoorDeliveries environmentId={environmentId} taskId={task.taskId} />
      </div>
    </div>
  );
}

function DoorDeliveries(props: { readonly environmentId: EnvironmentId; readonly taskId: string }) {
  const load = useAtomCommand(zmDoorDeliveries, {
    label: "zm door deliveries",
    reportFailure: false,
  });
  const [rows, setRows] = useState<ReadonlyArray<ZmDoorDelivery> | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onOpenChange = async (open: boolean) => {
    if (!open) return;
    setError(null);
    const result = await load({
      environmentId: props.environmentId,
      input: { taskId: props.taskId, limit: 10 },
    });
    if (result._tag === "Success") setRows(result.value.deliveries);
    else setError(failure(result));
  };

  return (
    <Collapsible onOpenChange={(open) => void onOpenChange(open)}>
      <CollapsibleTrigger render={<Button size="xs" variant="ghost" />}>
        Last deliveries
      </CollapsibleTrigger>
      <CollapsiblePanel animate={false}>
        {error !== null ? (
          <p className="text-xs text-destructive">{error}</p>
        ) : rows === null ? (
          <p className="text-xs text-muted-foreground" role="status">
            Loading…
          </p>
        ) : rows.length === 0 ? (
          <p className="text-xs text-muted-foreground">No deliveries yet.</p>
        ) : (
          <ul className="space-y-0.5 text-xs text-muted-foreground">
            {rows.map((row) => (
              <li key={row.id}>
                {formatRelativeTimeLabel(row.received)} · {row.event ?? "delivery"} · {row.state}
                {row.attempts > 1 ? ` after ${row.attempts} tries` : ""}
                {row.error ? ` · ${row.error}` : ""}
              </li>
            ))}
          </ul>
        )}
      </CollapsiblePanel>
    </Collapsible>
  );
}
