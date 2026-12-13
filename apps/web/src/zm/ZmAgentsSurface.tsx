import { useAtomValue } from "@effect/atom-react";
import { type EnvironmentId, type ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { projectScriptTerminalInput } from "@t3tools/shared/projectScripts";
import {
  type AgentFacet,
  type AgentRow,
  type AgentStatus,
  agentBoard,
  agentFacets,
} from "@t3tools/zm-client/agents";
import { useNavigate } from "@tanstack/react-router";
import { Bot, Mail, MessageSquare, Square, TerminalSquare } from "lucide-react";
import { useRef, useState } from "react";

import { ClaudeAI, type Icon, OpenAI } from "~/components/Icons";
import { RelativeTime } from "~/components/RelativeTime";
import { useThreadTerminalActions } from "~/components/terminal/useThreadTerminalActions";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useRelativeTimeState } from "~/hooks/useRelativeTimeState";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import type { RightPanelExtension, RightPanelExtensionContentProps } from "./rightPanelExtensions";
import { zmAgents, zmSessionOpenThread, zmSessionSend, zmSessionStop } from "./state";
import { ZmComposer } from "./ZmComposer";
import { openIssueTab } from "./ZmIssueLine";
import { ZmSurfaceStatus } from "./ZmSurfaceStatus";

const ALL = "all";
// Idle agents past this many stay folded until asked for; the rest of the list matters more.
const IDLE_SHOWN = 5;

const STATUS_DOT: Record<AgentStatus, string> = {
  needs: "bg-warning",
  working: "bg-success",
  stuck: "border-[1.5px] border-warning",
  idle: "bg-muted-foreground/40",
};

const STATUS_WORDS: Record<AgentStatus, string> = {
  needs: "Waiting for you",
  working: "On this",
  stuck: "Quiet",
  idle: "Idle",
};

const AGENT_LOGOS: Partial<Record<string, Icon>> = { claude: ClaudeAI, codex: OpenAI };

const ROW_SELECTOR = "[data-agent-row]";

function moveFocus(event: React.KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(ROW_SELECTOR)];
  const index = rows.indexOf(document.activeElement as HTMLElement);
  const next =
    event.key === "ArrowDown"
      ? rows[Math.min(index + 1, rows.length - 1)]
      : rows[Math.max(index - 1, 0)];
  event.preventDefault();
  next?.focus();
}

function ZmAgentsContent(props: RightPanelExtensionContentProps) {
  const [query, setQuery] = useState("");
  const [project, setProject] = useState(ALL);
  const [machine, setMachine] = useState(ALL);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [allIdle, setAllIdle] = useState(false);
  const filterRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const list = useEnvironmentQuery(
    props.visible ? zmAgents({ environmentId: props.environmentId, input: {} }) : null,
  );
  const terminalActions = useThreadTerminalActions(props.threadRef);
  // The tick is a UTC minute without a zone; bare, Date.parse would read it as local time.
  const now = Date.parse(`${useNowMinute()}:00Z`);

  if (list.data === null) {
    return <ZmSurfaceStatus icon={Bot} title="Could not reach zm" error={list.error} />;
  }

  const attach = async (address: string) => {
    const launched = terminalActions.launchTerminal({
      place: (terminalId) =>
        useRightPanelStore.getState().openTerminal(props.threadRef, terminalId),
    });
    if (!launched) return;
    const opened = await launched.result;
    if (opened._tag === "Failure" || isAtomCommandInterrupted(opened)) return;
    // exec: closing the terminal tab detaches, and the shell ends when the session does.
    await terminalActions.writeToTerminal(
      launched.terminalId,
      projectScriptTerminalInput(`exec zm attach --embed ${address}`),
    );
  };

  const localMachine = list.data.machine;
  const facets = agentFacets(list.data.agents, localMachine);
  const filtering = query.trim() !== "" || project !== ALL || machine !== ALL;
  const sections = agentBoard(list.data.agents, now, {
    query,
    project: project === ALL ? undefined : project,
    machine: machine === ALL ? undefined : machine,
  });
  const toggle = (address: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(address)) next.add(address);
      return next;
    });
  const rowProps = {
    open,
    localMachine,
    showProject: project === ALL,
    threadRef: props.threadRef,
    environmentId: props.environmentId,
    onToggle: toggle,
    onAttach: attach,
    onChanged: list.refresh,
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (event.key === "/" && !(event.target instanceof HTMLInputElement)) {
          event.preventDefault();
          filterRef.current?.focus();
        }
      }}
    >
      <div className="flex gap-2 p-3 pb-2">
        <Input
          ref={filterRef}
          size="sm"
          type="search"
          aria-label="Filter"
          placeholder="Filter"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && query) {
              event.preventDefault();
              setQuery("");
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              listRef.current?.querySelector<HTMLElement>(ROW_SELECTOR)?.focus();
            }
          }}
        />
        <Facet
          label="Project"
          all="All projects"
          value={project}
          facets={facets.projects}
          onChange={setProject}
        />
        <Facet
          label="Machine"
          all="All machines"
          value={machine}
          facets={facets.machines}
          onChange={setMachine}
        />
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <ul ref={listRef} className="flex flex-col gap-3 px-2 pb-3" onKeyDown={moveFocus}>
          {sections.map((section) => {
            const folded =
              section.status === "idle" && !allIdle && !filtering
                ? section.rows.length - IDLE_SHOWN
                : 0;
            const rows = folded > 0 ? section.rows.slice(0, IDLE_SHOWN) : section.rows;
            return (
              <li key={section.status} aria-label={section.label}>
                <h3 className="mb-0.5 flex items-baseline gap-2 px-2 font-medium text-muted-foreground text-xs">
                  {section.label}
                  <span className="tabular-nums">{section.count}</span>
                </h3>
                <ul className="flex flex-col">
                  {rows.map((row) => (
                    <AgentLine key={row.agent.address} row={row} depth={0} {...rowProps} />
                  ))}
                </ul>
                {folded > 0 ? (
                  <div className="pl-1">
                    <Button size="xs" variant="ghost" onClick={() => setAllIdle(true)}>
                      {folded} more
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
        {sections.length === 0 ? (
          <p className="px-4 text-muted-foreground text-sm">{filtering ? "None" : "No agents"}</p>
        ) : null}
      </ScrollArea>
    </div>
  );
}

/** A project or machine filter; absent when there is only one to choose. */
function Facet(props: {
  label: string;
  all: string;
  value: string;
  facets: readonly AgentFacet[];
  onChange: (value: string) => void;
}) {
  if (props.facets.length < 2 && props.value === ALL) return null;
  return (
    <Select
      value={props.value}
      onValueChange={(next) => {
        if (typeof next === "string") props.onChange(next);
      }}
    >
      <SelectTrigger size="sm" className="w-28 shrink-0" aria-label={props.label}>
        <SelectValue>{props.value === ALL ? props.all : props.value}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        <SelectItem value={ALL}>{props.all}</SelectItem>
        {props.facets.map((facet) => (
          <SelectItem key={facet.value} value={facet.value}>
            <span className="flex w-full justify-between gap-3">
              {facet.value}
              <span className="text-muted-foreground tabular-nums">{facet.count}</span>
            </span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function Age(props: { at: string | undefined; status: AgentStatus }) {
  const relative = useRelativeTimeState(props.at ?? null);
  if (relative.status !== "relative") return <span className="w-8 shrink-0" />;
  return (
    <span
      className={cn(
        "w-8 shrink-0 whitespace-nowrap text-right text-xs tabular-nums",
        props.status === "stuck" ? "text-warning" : "text-muted-foreground",
      )}
    >
      {relative.value === "just now" ? "now" : relative.value}
    </span>
  );
}

const shortId = (id: string) => id.replace(/^bd:/, "");

interface LineProps {
  row: AgentRow;
  depth: number;
  open: ReadonlySet<string>;
  localMachine: string | undefined;
  showProject: boolean;
  threadRef: ScopedThreadRef;
  environmentId: EnvironmentId;
  onToggle: (address: string) => void;
  onAttach: (address: string) => void;
  onChanged: () => void;
}

/** Status, work id, what it is on (and doing), project and machine, age. Enter opens it. */
function AgentLine(props: LineProps) {
  const { row } = props;
  const { agent } = row;
  const expanded = props.open.has(agent.address);
  const [work, ...moreWork] = agent.work;
  const Logo = AGENT_LOGOS[agent.agent];
  const place = [
    Logo || row.title === agent.agent ? undefined : agent.agent,
    props.showProject ? agent.project : undefined,
    agent.machine === props.localMachine ? undefined : agent.machine,
  ].filter(Boolean);
  const indent = { paddingLeft: props.depth * 14 };
  return (
    <li className="flex flex-col">
      <button
        type="button"
        data-agent-row
        aria-expanded={expanded}
        style={indent}
        className="flex h-7 min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left outline-none hover:bg-accent/60 focus-visible:bg-accent/60"
        onClick={() => props.onToggle(agent.address)}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight" && !expanded) props.onToggle(agent.address);
          else if (event.key === "ArrowLeft" && expanded) props.onToggle(agent.address);
          else if (event.key === "a" && row.attach) props.onAttach(row.attach);
          else return;
          event.preventDefault();
        }}
      >
        <span
          role="img"
          aria-label={STATUS_WORDS[row.status]}
          className={cn("size-2 shrink-0 rounded-full", STATUS_DOT[row.status])}
        />
        {work ? (
          <span className="shrink-0 font-mono text-muted-foreground text-xs">
            {shortId(work.id)}
          </span>
        ) : null}
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-sm",
            row.title === agent.agent && "text-muted-foreground",
          )}
        >
          {row.title}
          {moreWork.length > 0 ? (
            <span className="text-muted-foreground"> +{moreWork.length}</span>
          ) : null}
          {work && agent.activity ? (
            <span className="text-muted-foreground"> · {agent.activity}</span>
          ) : null}
        </span>
        {Logo ? (
          <Logo role="img" aria-label={agent.agent} className="size-3 shrink-0 opacity-70" />
        ) : null}
        {place.length > 0 ? (
          <span className="max-w-32 shrink-0 truncate text-muted-foreground text-xs">
            {place.join(" · ")}
          </span>
        ) : null}
        <Age at={row.since} status={row.status} />
      </button>
      {expanded ? <AgentDetail {...props} /> : null}
      {row.children.length > 0 ? (
        <ul className="flex flex-col">
          {row.children.map((child) => (
            <AgentLine key={child.agent.address} {...props} row={child} depth={props.depth + 1} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function AgentDetail(props: LineProps) {
  const { row } = props;
  const { agent, attach } = row;
  return (
    <div
      style={{ paddingLeft: props.depth * 14 + 24 }}
      className="flex flex-col gap-1 pr-2 pb-2 text-xs"
    >
      <p className="text-muted-foreground">
        {[agent.agent, agent.model?.replace(/^claude-/, ""), agent.machine, agent.folder]
          .filter(Boolean)
          .join(" · ")}
        {agent.started ? (
          <>
            {" · started "}
            <RelativeTime timestamp={agent.started} />
          </>
        ) : null}
      </p>
      {agent.activity && agent.activity !== row.title ? (
        <p className="text-sm">{agent.activity}</p>
      ) : null}
      {agent.work.length > 0 ? (
        <ul className="flex flex-col">
          {agent.work.map((item) => {
            const id = shortId(item.id);
            // zm's own `local:` items have no record to open.
            const opens = !id.includes(":");
            return (
              <li key={item.id}>
                <button
                  type="button"
                  disabled={!opens}
                  className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-sm py-0.5 text-left outline-none hover:bg-accent/60 focus-visible:bg-accent/60 disabled:cursor-default disabled:hover:bg-transparent"
                  onClick={() => openIssueTab(props.threadRef, id)}
                >
                  <span className="shrink-0 font-mono text-muted-foreground">{id}</span>
                  <span className="min-w-0 flex-1 truncate text-sm">{item.title}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {attach ? (
        <div>
          <Button size="xs" variant="outline" onClick={() => props.onAttach(attach)}>
            <TerminalSquare />
            Attach
          </Button>
        </div>
      ) : null}
      {agent.pipe && agent.state !== "ended" ? <OpenAsThread {...props} /> : null}
      <AgentActions {...props} />
    </div>
  );
}

/** A structured session opens as a thread that follows it (zm-eakh.4.2). */
function OpenAsThread(props: LineProps) {
  const { agent } = props.row;
  const open = useAtomCommand(zmSessionOpenThread, "open the session as a thread");
  const allowed = useAtomValue(zmSessionOpenThread.permissionAtom(props.environmentId));
  const navigate = useNavigate();
  const [opening, setOpening] = useState(false);
  if (!allowed) return null;
  return (
    <div>
      <Button
        size="xs"
        variant="outline"
        disabled={opening}
        onClick={async () => {
          setOpening(true);
          const result = await open({
            environmentId: props.environmentId,
            input: {
              threadId: props.threadRef.threadId,
              address: agent.address,
              agent: agent.agent,
            },
          });
          setOpening(false);
          if (result._tag !== "Success") return;
          void navigate({
            to: "/$environmentId/$threadId",
            params: {
              environmentId: props.environmentId,
              threadId: ThreadId.make(result.value.threadId),
            },
          });
        }}
      >
        <MessageSquare />
        Open as thread
      </Button>
    </div>
  );
}

/** Mail… and Stop, both through zm as this machine's identity; hidden without operate scope. */
function AgentActions(props: LineProps) {
  const { agent } = props.row;
  const send = useAtomCommand(zmSessionSend, "mail the session");
  const stop = useAtomCommand(zmSessionStop, "stop the session");
  const canSend = useAtomValue(zmSessionSend.permissionAtom(props.environmentId));
  const canStop = useAtomValue(zmSessionStop.permissionAtom(props.environmentId));
  const [confirming, setConfirming] = useState(false);
  const [stopping, setStopping] = useState(false);
  // zm can only stop what it started, and an ended session has nothing to stop.
  const stoppable = canStop && agent.managed && agent.state !== "ended";
  const project = agent.project;
  const stopButton = !stoppable ? null : confirming ? (
    <>
      <Button
        size="xs"
        variant="destructive"
        disabled={stopping}
        onClick={async () => {
          setStopping(true);
          const result = await stop({
            environmentId: props.environmentId,
            input: { address: agent.address },
          });
          setStopping(false);
          setConfirming(false);
          if (result._tag === "Success") props.onChanged();
        }}
      >
        Stop {agent.agent}
      </Button>
      <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>
        Cancel
      </Button>
    </>
  ) : (
    <Button size="xs" variant="ghost" onClick={() => setConfirming(true)}>
      <Square />
      Stop
    </Button>
  );
  if (!canSend || project === undefined) {
    return stopButton ? <div className="flex gap-1">{stopButton}</div> : null;
  }
  return (
    <ZmComposer
      openLabel="Mail…"
      openIcon={Mail}
      placeholder={`Mail ${agent.address}`}
      submitLabel="Send"
      extra={stopButton}
      onSubmit={async (body) =>
        (
          await send({
            environmentId: props.environmentId,
            input: { address: agent.address, project, body },
          })
        )._tag === "Success"
      }
    />
  );
}

export const zmAgentsSurface: RightPanelExtension = {
  id: "zm-agents",
  label: "Agents",
  icon: Bot,
  shortcut: "R",
  Content: ZmAgentsContent,
};
