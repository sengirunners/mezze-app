import type {
  ZmBoxes,
  ZmComputeBoxRun,
  ZmComputeHostRefusal,
  ZmComputeMachine,
  ZmComputeSession,
} from "@t3tools/zm-client/schema";
import type { EnvironmentId } from "@t3tools/contracts";
import { ChevronRight, CircleX, KeyRound, Server } from "lucide-react";
import { useState } from "react";

import { RelativeTime } from "~/components/RelativeTime";
import { useRelativeTimeState } from "~/hooks/useRelativeTimeState";
import { Badge } from "~/components/ui/badge";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { type EnvironmentPresentation, useEnvironments } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";

import type { RightPanelExtension, RightPanelExtensionContentProps } from "./rightPanelExtensions";
import { ZmZ3ConnectButton } from "./environments/ZmZ3ConnectButton";
import { useZmEnvironmentMachines } from "./environments/useZmEnvironmentMachines";
import {
  ZM_Z3_STATUS,
  type ZmZ3State,
  zmComputeRows,
} from "./environments/zmMachineEnvironment.logic";
import { zmBoxes, zmMachines, zmMainCi } from "./state";
import { ZmCloudComputeRows } from "./ZmCloudComputeRows";
import { ZmConnectionsList } from "./ZmConnectionsSurface";
import { ZmHostCard } from "./ZmHostCard";
import { ZmSurfaceStatus } from "./ZmSurfaceStatus";
import { SkinSprite, SkinWorkSprite, useSkinThemeId } from "./skinStage/SkinBanner";

const STATE_DOT: Record<string, string> = {
  needs_human: "bg-warning",
  running: "bg-success",
  idle: "bg-muted-foreground/40",
  failed: "bg-destructive",
  killed: "bg-destructive",
  infra: "bg-warning",
};

const sum = (machines: readonly ZmComputeMachine[], pick: (machine: ZmComputeMachine) => number) =>
  machines.reduce((total, machine) => total + pick(machine), 0);

const isFree = (machine: ZmComputeMachine, vms: MachineVms) =>
  machine.online &&
  !machine.full &&
  !machine.drift &&
  vms.refused === undefined &&
  machine.sessions.length === 0;

function onMachineListKeyDown(event: React.KeyboardEvent<HTMLElement>) {
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-machine-row]")];
  const index = rows.indexOf(document.activeElement as HTMLElement);
  const target =
    event.key === "ArrowDown" || event.key === "j"
      ? rows[Math.min(index + 1, rows.length - 1)]
      : event.key === "ArrowUp" || event.key === "k"
        ? rows[Math.max(index - 1, 0)]
        : event.key === "Home"
          ? rows[0]
          : event.key === "End"
            ? rows.at(-1)
            : undefined;
  if (target === undefined) return;
  event.preventDefault();
  target.focus();
}

/**
 * Rows are this client's saved environments, each with zm's presence for the machine it runs on;
 * the machines no saved environment runs on follow, with what this client can do there.
 */
function ZmComputeContent(props: RightPanelExtensionContentProps) {
  const machines = useEnvironmentQuery(
    props.visible ? zmMachines({ environmentId: props.environmentId, input: {} }) : null,
  );
  const { environments } = useEnvironments();
  const self = useZmEnvironmentMachines(props.environmentId, props.visible ? environments : []);
  const boxes = useEnvironmentQuery(
    props.visible ? zmBoxes({ environmentId: props.environmentId, input: {} }) : null,
  );
  // Machines needing you start open; a click or arrow key overrides that per machine.
  const [opened, setOpened] = useState<ReadonlyMap<string, boolean>>(new Map());
  if (!machines.data) {
    return (
      <ZmSurfaceStatus
        icon={Server}
        title="Could not reach zm"
        error={machines.error}
        loading="Reading your computers…"
      />
    );
  }
  const list = machines.data.machines;
  const { saved, unsaved } = zmComputeRows(list, environments, props.environmentId, self.machines);
  const joined = new Set(
    saved.flatMap((row) => (row.presence ? [row.presence.machine.machine] : [])),
  );
  const sharedMachine = (environmentId: string) => {
    const named = self.machines.get(environmentId);
    return named !== undefined && joined.has(named) ? named : undefined;
  };
  const vms = vmsOn(boxes.data);
  const isOpen = (machine: ZmComputeMachine) =>
    isExpandable(machine, vms(machine)) && (opened.get(machine.machine) ?? machine.needsYou > 0);
  const setOpen = (machine: ZmComputeMachine, open: boolean) =>
    setOpened((current) => new Map(current).set(machine.machine, open));
  const scale = Math.max(1, ...list.map((machine) => machine.sessions.length));
  const machineRow = (
    machine: ZmComputeMachine,
    state: ZmZ3State,
    name: string,
    detail: string | undefined,
  ) => (
    <MachineRow
      key={machine.machine}
      environmentId={props.environmentId}
      machine={machine}
      name={name}
      detail={detail}
      state={state}
      vms={vms(machine)}
      scale={scale}
      open={isOpen(machine)}
      onOpenChange={(open) => setOpen(machine, open)}
    />
  );
  return (
    <ScrollArea className="min-h-0 flex-1">
      <MainRed environmentId={props.environmentId} />
      <ZmHostCard
        environmentId={props.environmentId}
        visible={props.visible}
        onShared={machines.refresh}
      />
      <Summary machines={list} vms={vms} />
      {boxes.error ? (
        <p className="px-3.5 pb-2 text-muted-foreground text-xs">
          Could not read the VMs on these computers: {boxes.error}
        </p>
      ) : null}
      <div className="flex flex-col pb-3" onKeyDown={onMachineListKeyDown}>
        <ul className="flex flex-col px-2" aria-label="Environments">
          {saved.map(({ environment, presence }) =>
            presence === undefined ? (
              <EnvironmentRow
                key={environment.environmentId}
                environment={environment}
                machine={sharedMachine(environment.environmentId)}
              />
            ) : (
              machineRow(
                presence.machine,
                presence.state,
                environment.label,
                [
                  presence.machine.machine === environment.label
                    ? undefined
                    : presence.machine.machine,
                  whose(presence.machine),
                ]
                  .filter(Boolean)
                  .join(" · ") || undefined,
              )
            ),
          )}
        </ul>
        {/* Until every connected environment names its machine, a saved one could look unsaved. */}
        {unsaved.length > 0 && !self.pending ? (
          <>
            <h3 className="px-3.5 pt-3 pb-1 font-medium text-muted-foreground text-xs">
              zm machines not saved here
            </h3>
            <ul className="flex flex-col px-2" aria-label="zm machines not saved here">
              {unsaved.map(({ machine, state }) =>
                machineRow(machine, state, machine.machine, whose(machine)),
              )}
            </ul>
          </>
        ) : null}
      </div>
      <ZmCloudComputeRows environmentId={props.environmentId} visible={props.visible} />
      <ZmConnectionsList environmentId={props.environmentId} visible={props.visible} />
    </ScrollArea>
  );
}

interface MachineVms {
  readonly lent: ReadonlyArray<string>;
  readonly running: ReadonlyArray<ZmComputeBoxRun>;
  readonly refused?: ZmComputeHostRefusal;
}

const NO_VMS: MachineVms = { lent: [], running: [] };

/** The VM sizes a machine lends and the VMs running on it now, by machine name. */
function vmsOn(boxes: ZmBoxes | null) {
  const byHost = new Map<
    string,
    { lent: string[]; running: ZmComputeBoxRun[]; refused?: ZmComputeHostRefusal }
  >();
  const of = (host: string) => {
    const found = byHost.get(host) ?? { lent: [], running: [] };
    byHost.set(host, found);
    return found;
  };
  for (const size of boxes?.lent ?? []) of(size.host).lent.push(size.size);
  for (const run of boxes?.running ?? []) of(run.host).running.push(run);
  for (const refusal of boxes?.refused ?? []) of(refusal.host).refused = refusal;
  return (machine: ZmComputeMachine): MachineVms => byHost.get(machine.machine) ?? NO_VMS;
}

const isExpandable = (machine: ZmComputeMachine, vms: MachineVms) =>
  machine.sessions.length > 0 ||
  (machine.ended?.length ?? 0) > 0 ||
  machine.memory !== undefined ||
  machine.disk !== undefined ||
  vms.lent.length > 0 ||
  vms.running.length > 0;

const gb = (mb: number) => Math.round(mb / 1024);

const memoryUsed = (memory: { usedMb: number; totalMb: number }) =>
  `${gb(memory.usedMb)} of ${gb(memory.totalMb)} GB used`;

/** "Computer · Memory 30 of 48 GB used · 226 of 949 GB disk free": every zm machine is a computer. */
function resources(machine: ZmComputeMachine) {
  return [
    "Computer",
    machine.memory && `Memory ${memoryUsed(machine.memory)}`,
    machine.disk && `${gb(machine.disk.freeMb)} of ${gb(machine.disk.totalMb)} GB disk free`,
  ]
    .filter(Boolean)
    .join(" · ");
}

const whose = (machine: ZmComputeMachine) => (machine.local ? "this machine" : machine.person);

/** A saved environment with no zm machine of its own: its connection, and the machine it shares. */
function EnvironmentRow(props: {
  environment: EnvironmentPresentation;
  machine: string | undefined;
}) {
  const { environment } = props;
  const connected = environment.connection.phase === "connected";
  return (
    <li className="flex h-7 min-w-0 items-center gap-2 px-1.5">
      <ChevronRight className="invisible size-3.5 shrink-0" />
      <span
        className={cn(
          "size-2 shrink-0 rounded-full",
          connected ? "bg-success" : "bg-muted-foreground/40",
        )}
        aria-label={connected ? "Connected" : "Not connected"}
      />
      <span className="min-w-0 flex-1 truncate text-sm">{environment.label}</span>
      <span className="shrink-0 text-muted-foreground text-xs">
        {props.machine === undefined ? "Not on zm" : `Also on ${props.machine}`}
      </span>
    </li>
  );
}

/** "main is red" for each zm project's repo whose latest push run on main failed; else nothing. */
function MainRed(props: { environmentId: EnvironmentId }) {
  const ci = useEnvironmentQuery(zmMainCi({ environmentId: props.environmentId, input: {} }));
  const red = ci.data?.red ?? [];
  if (red.length === 0) return null;
  return (
    <ul aria-label="Main is red" className="flex flex-col gap-1 px-3.5 pt-3 text-xs">
      {red.flatMap((repo) =>
        repo.workflows.map((workflow) => (
          <li key={workflow.url} className="flex min-w-0 items-center gap-1.5">
            <CircleX className="size-3.5 shrink-0 text-destructive" />
            <span className="shrink-0 font-medium text-destructive-foreground">
              {repo.project} main is red
            </span>
            <a
              href={workflow.url}
              target="_blank"
              rel="noreferrer"
              className="min-w-0 flex-1 truncate text-muted-foreground hover:underline"
            >
              {workflow.workflow}
              {workflow.jobs.length > 0 ? ` › ${workflow.jobs.join(", ")}` : null}
            </a>
            <span className="shrink-0 text-muted-foreground tabular-nums">
              <RelativeTime timestamp={workflow.at} />
            </span>
          </li>
        )),
      )}
    </ul>
  );
}

function Summary(props: {
  machines: readonly ZmComputeMachine[];
  vms: (machine: ZmComputeMachine) => MachineVms;
}) {
  const { machines } = props;
  const up = machines.filter((machine) => machine.online).length;
  const needsYou = sum(machines, (machine) => machine.needsYou);
  const free = machines.filter((machine) => isFree(machine, props.vms(machine))).length;
  return (
    <p className="flex flex-wrap gap-x-3 px-3.5 pt-3 pb-2 text-muted-foreground text-xs tabular-nums">
      <span>
        <span className="text-foreground">{up}</span>/{machines.length} up
      </span>
      {needsYou > 0 ? <span className="text-warning-foreground">{needsYou} need you</span> : null}
      <span>
        <span className="text-foreground">{sum(machines, (machine) => machine.running)}</span>{" "}
        running
      </span>
      <span>{sum(machines, (machine) => machine.idle)} idle</span>
      <span>{sum(machines, (machine) => machine.leases)} leases</span>
      {free > 0 ? <span>{free} free</span> : null}
    </p>
  );
}

function MachineRow(props: {
  environmentId: EnvironmentId;
  machine: ZmComputeMachine;
  name: string;
  detail: string | undefined;
  state: ZmZ3State;
  vms: MachineVms;
  scale: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { machine, open, vms } = props;
  const expandable = isExpandable(machine, vms);
  return (
    <li className="@container flex flex-col">
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          data-machine-row
          aria-expanded={expandable ? open : undefined}
          className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1.5 text-left outline-none hover:bg-accent/60 focus-visible:bg-accent/60"
          onClick={() => expandable && props.onOpenChange(!open)}
          onKeyDown={(event) => {
            if (event.key === "ArrowRight" && expandable && !open) props.onOpenChange(true);
            else if (event.key === "ArrowLeft" && open) props.onOpenChange(false);
            else return;
            event.preventDefault();
          }}
        >
          <ChevronRight
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground",
              open && "rotate-90",
              !expandable && "invisible",
            )}
          />
          <MachineMark machine={machine} />
          <span className="flex min-w-[8ch] flex-1 items-baseline gap-1.5 text-sm">
            {/* shrink-0: detail, tag and bar give way first; 100% caps a name wider than its box. */}
            <span className="max-w-[min(10rem,100%)] shrink-0 truncate">{props.name}</span>
            {props.detail ? (
              <span className="min-w-0 shrink-[1000] truncate text-muted-foreground text-xs">
                {props.detail}
              </span>
            ) : null}
          </span>
          {machine.drift ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="min-w-0 max-w-24 shrink truncate text-warning-foreground text-xs">
                    {machine.version}
                  </span>
                }
              />
              <TooltipPopup>A different zm build from this machine</TooltipPopup>
            </Tooltip>
          ) : null}
          {machine.full ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Badge size="sm" variant="warning">
                    Full
                  </Badge>
                }
              />
              <TooltipPopup>
                zm will not start another session here (memory, swap or disk)
              </TooltipPopup>
            </Tooltip>
          ) : null}
          <Load machine={machine} refused={vms.refused} />
          {machine.online && machine.memory ? (
            <span className="hidden min-w-0 shrink truncate text-muted-foreground text-xs tabular-nums @lg:inline">
              {memoryUsed(machine.memory)}
            </span>
          ) : null}
          {machine.online ? <LoadBar machine={machine} scale={props.scale} /> : null}
          <span
            className={cn(
              "flex w-7 shrink-0 items-center justify-end gap-0.5 text-muted-foreground text-xs tabular-nums",
              machine.leases === 0 && "invisible",
            )}
            aria-label={`${machine.leases} ${machine.leases === 1 ? "lease" : "leases"}`}
          >
            <KeyRound className="size-3" />
            {machine.leases}
          </span>
        </button>
        {/* The status line below already names the enable step; a button per row crowds names out. */}
        {props.state.kind === "not-enabled" ? null : (
          <ZmZ3ConnectButton
            environmentId={props.environmentId}
            machine={machine.machine}
            state={props.state}
            size="xs"
          />
        )}
      </div>
      {props.state.kind === "not-enabled" ||
      props.state.kind === "no-access" ||
      props.state.kind === "saved" ? (
        <p className="pb-1 pl-8 text-muted-foreground text-xs">{ZM_Z3_STATUS[props.state.kind]}</p>
      ) : null}
      {open ? (
        <p className="pb-1 pl-8 text-muted-foreground text-xs tabular-nums">{resources(machine)}</p>
      ) : null}
      {open && vms.lent.length > 0 ? (
        <p className="pb-1 pl-8 text-muted-foreground text-xs">Lends VMs: {vms.lent.join(", ")}</p>
      ) : null}
      {open && machine.online && vms.refused !== undefined ? (
        <p className="pb-1 pl-8 text-warning-foreground text-xs">
          Refusing new work: {refusalDetail(vms.refused)}
        </p>
      ) : null}
      {open && vms.running.length > 0 ? (
        <ul className="flex flex-col pb-1" aria-label={`VMs on ${machine.machine}`}>
          {vms.running.map((run) => (
            <VmRow key={run.handle} run={run} />
          ))}
        </ul>
      ) : null}
      {open && machine.sessions.length > 0 ? (
        <ul className="flex flex-col pb-1" aria-label={`Sessions on ${machine.machine}`}>
          {machine.sessions.map((session) => (
            <SessionRow key={session.address} session={session} />
          ))}
        </ul>
      ) : null}
      {open && machine.ended !== undefined && machine.ended.length > 0 ? (
        <>
          <p className="pb-0.5 pl-8 text-muted-foreground text-xs">Ended in the last day</p>
          <ul className="flex flex-col pb-1" aria-label={`Ended sessions on ${machine.machine}`}>
            {machine.ended.map((session) => (
              <SessionRow key={session.address} session={session} />
            ))}
          </ul>
        </>
      ) : null}
    </li>
  );
}

/** Online dot, or the playing skin's building: working while sessions run, grey when offline. */
function MachineMark(props: { machine: ZmComputeMachine }) {
  const { machine } = props;
  const themeId = useSkinThemeId();
  const label = machine.online ? "Online" : "Offline";
  if (themeId === null) {
    return (
      <span
        className={cn(
          "size-2 shrink-0 rounded-full",
          machine.online ? "bg-success" : "bg-muted-foreground/40",
        )}
        aria-label={label}
      />
    );
  }
  return (
    <span aria-label={label} data-z3-skin="building" data-offline={machine.online ? undefined : ""}>
      <SkinSprite
        cast="building"
        loops={machine.online && machine.running > 0 ? "infinite" : 0}
        size={24}
        themeId={themeId}
      />
    </span>
  );
}

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** "no room on this host now, until 14:05; retry time pushed back 3 times since 13:00". */
function refusalDetail(refusal: ZmComputeHostRefusal) {
  const pushed =
    refusal.pushed !== undefined && refusal.pushed > 0
      ? `; retry time pushed back ${refusal.pushed} ${refusal.pushed === 1 ? "time" : "times"}${refusal.since === undefined ? "" : ` since ${clock(refusal.since)}`}`
      : "";
  return `${refusal.reason}, until ${clock(refusal.until)}${pushed}`;
}

function Load(props: { machine: ZmComputeMachine; refused: ZmComputeHostRefusal | undefined }) {
  const { machine, refused } = props;
  if (!machine.online) {
    return (
      <span className="shrink-0 text-muted-foreground text-xs">
        Offline
        {machine.lastSeen ? (
          <>
            {" · "}
            <RelativeTime timestamp={machine.lastSeen} />
          </>
        ) : null}
      </span>
    );
  }
  const parts = [
    machine.needsYou > 0 ? (
      <span key="you" className="text-warning-foreground">
        {machine.needsYou} need you
      </span>
    ) : null,
    machine.running > 0 ? <span key="running">{machine.running} running</span> : null,
  ].filter(Boolean);
  const load =
    parts.length > 0
      ? parts
      : machine.idle > 0
        ? `${machine.idle} idle`
        : refused === undefined
          ? "Free"
          : null;
  return (
    <span className="flex shrink-0 gap-1.5 text-muted-foreground text-xs tabular-nums">
      {load}
      {refused === undefined ? null : (
        <Tooltip>
          <TooltipTrigger
            render={<span className="text-warning-foreground">Refusing new work</span>}
          />
          <TooltipPopup>{refusalDetail(refused)}</TooltipPopup>
        </Tooltip>
      )}
    </span>
  );
}

/** Sessions by state, on one scale across machines so the bars compare. */
function LoadBar(props: { machine: ZmComputeMachine; scale: number }) {
  const { machine, scale } = props;
  const segments = [
    [machine.needsYou, "bg-warning"],
    [machine.running, "bg-success"],
    [machine.idle, "bg-muted-foreground/40"],
  ] as const;
  return (
    <span
      className="flex h-1.5 w-12 min-w-4 shrink overflow-hidden rounded-full bg-muted"
      aria-hidden
    >
      {segments.map(([count, color]) =>
        count > 0 ? (
          <span key={color} className={color} style={{ width: `${(count / scale) * 100}%` }} />
        ) : null,
      )}
    </span>
  );
}

function Age(props: { at: string }) {
  const relative = useRelativeTimeState(props.at);
  if (relative.status !== "relative") return null;
  return relative.suffix ? relative.value : "now";
}

/** A state dot; a running session shows the playing skin's worker instead. */
function SessionDot(props: { state: string; label: string }) {
  const themeId = useSkinThemeId();
  if (themeId !== null && props.state === "running") {
    return (
      <span aria-label={props.label} className="flex shrink-0">
        <SkinWorkSprite size={16} />
      </span>
    );
  }
  return (
    <span
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        STATE_DOT[props.state] ?? "border border-muted-foreground",
      )}
      aria-label={props.label}
    />
  );
}

/** A VM running on a computer now: its size, who holds it (zm-runners is a GitHub runner), its project. */
function VmRow(props: { run: ZmComputeBoxRun }) {
  const { run } = props;
  return (
    <li className="flex h-6 min-w-0 items-center gap-2 pr-1.5 pl-8">
      <Badge size="sm" variant="outline">
        VM
      </Badge>
      <span className="min-w-0 flex-1 truncate text-sm">
        {run.size ?? "box"}
        {run.holder === "zm-runners" ? " · GitHub runner" : run.holder ? ` · ${run.holder}` : ""}
      </span>
      <span className="max-w-32 shrink-0 truncate text-muted-foreground text-xs">
        {[run.project, run.state === "acquiring" ? "starting" : null].filter(Boolean).join(" · ")}
      </span>
    </li>
  );
}

function SessionRow(props: { session: ZmComputeSession }) {
  const { session } = props;
  const finished = session.outcome?.kind;
  const state = finished === undefined ? session.state.replaceAll("_", " ") : `ended ${finished}`;
  return (
    <li className="flex h-6 min-w-0 items-center gap-2 pr-1.5 pl-8">
      <SessionDot state={finished ?? session.state} label={state} />
      <span className="min-w-0 flex-1 truncate text-sm">{session.title}</span>
      {session.work ? (
        <span className="max-w-24 shrink-0 truncate font-mono text-muted-foreground text-xs">
          {session.work}
        </span>
      ) : null}
      <span className="max-w-32 shrink-0 truncate text-muted-foreground text-xs">
        {[
          session.outcome?.note === undefined ? finished : `${finished}: ${session.outcome.note}`,
          session.project,
          session.agent,
          session.helpers > 0 ? `+${session.helpers}` : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
      {session.at ? (
        <span className="w-8 shrink-0 text-right text-muted-foreground text-xs tabular-nums">
          <Age at={session.at} />
        </span>
      ) : null}
    </li>
  );
}

export const zmComputeSurface: RightPanelExtension = {
  id: "zm-compute",
  label: "Compute",
  icon: Server,
  shortcut: "U",
  Content: ZmComputeContent,
};
