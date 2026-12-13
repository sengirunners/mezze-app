import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type ScheduledTask,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import {
  attentionOf,
  type AutomationEntry,
  type AutomationGroup,
  type AutomationItem,
  buildAutomationList,
  describeDigest,
  engineNote,
  type GroupBy,
  noopNote,
  runTickLabel,
  shareNote,
  inTrouble,
  plainSchedule,
  plainStatus,
} from "@t3tools/zm-client/automationList";
import { automationMoveFacts, retargetAutomationFile } from "@t3tools/zm-client/automationMove";
import {
  type VisibleSetting,
  visibleToLabel,
  visibleToOf,
} from "@t3tools/zm-client/automationVisibility";
import { AUTOMATION_PRESETS, presetFile } from "@t3tools/zm-client/automationPresets";
import { AUTOMATION_TEMPLATES, templateFile } from "@t3tools/zm-client/automationTemplates";
import { type SettingDrafts, settingsProblem } from "@t3tools/zm-client/automationSettings";
import {
  cloudDiffSizeLabel,
  cloudProductLabel,
  cloudRunStateLabel,
  type AutomationRun,
} from "@t3tools/zm-client/automations";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowRightLeftIcon,
  Blocks,
  EyeIcon,
  CalendarClock,
  ChevronRight,
  CopyIcon,
  FileText,
  HistoryIcon,
  MonitorIcon,
  MoreHorizontalIcon,
  Webhook,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  Plus,
  Settings2Icon,
} from "lucide-react";
import { useContext, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { ScheduledTaskEditorDialog } from "~/components/settings/ScheduledTasksSettings";
import { SettingsScopeProvider } from "~/components/settings/SettingsScopeContext";
import { Input } from "~/components/ui/input";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { useProjects, useThreadShell } from "~/state/entities";
import { useEnvironments } from "~/state/environments";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

import type { RightPanelExtension, RightPanelExtensionContentProps } from "./rightPanelExtensions";
import {
  zmAutomationDescribe,
  zmAutomationFile,
  zmAutomationFilePut,
  zmAutomationRuns,
  zmAutomations,
  zmCloudRuns,
} from "./state";
import { AutomationFilterRows } from "./AutomationFilterRows";
import { AutomationSettingRows, ScheduledTaskSettingsEditorDialog } from "./AutomationSettingRows";
import { PlainLoadError, Section } from "./automationSection";
import { ZmAutomationRecords } from "./ZmAutomationRecords";
import { ZmPublishReviewDialog } from "./ZmPublishReview";
import { ZmPublishingSettings } from "./ZmPublishingSettings";
import { useListedProjects, useSetVisibleTo, VisibleToMenuItems } from "./ZmVisibleTo";
import { ZmTeamAutomations } from "./ZmTeamAutomations";
import { ZmCloudEnvironments } from "./ZmCloudEnvironments";
import { ZmCloudRunReplyBox, ZmCloudRunReplyButton } from "./cloudRunOn/ZmCloudRunReply";
import { ZmCloudRunDiffBox, ZmCloudRunDiffButton } from "./cloudRunOn/ZmCloudRunDiff";
import { decisionRoute } from "./zmDecisionRoute";

const GROUP_BY: ReadonlyArray<{ value: GroupBy; label: string }> = [
  { value: "project", label: "Project" },
  { value: "purpose", label: "Purpose" },
  { value: "desk", label: "Desk" },
  { value: "runsOn", label: "Runs on" },
];

/** Static colour per run state: the ticks never animate. */
const TICK: Record<AutomationRun["status"], string> = {
  succeeded: "bg-success",
  failed: "bg-destructive",
  expired: "bg-destructive",
  lost: "bg-destructive/60",
  skipped: "bg-muted-foreground/30",
  running: "bg-info",
};

// New automations start on Claude Sonnet, the server's default: Codex credits are scarce.
const NEW_FILE = (projectId: string, cloud?: string) => `---
name: new-automation
description: What this job does, in one line.
labels: [agents]
on: daily around 09:00
engine: {id: claudeAgent, model: claude-sonnet-5-5}
project: ${projectId}${cloud === undefined ? "" : `\ntarget: cloud:${cloud}`}
runtime-mode: full-access
---

The prompt the agent runs.
`;

/** Runs a task's history lists. */
const HISTORY_RUN_COUNT = 50;

type FileTarget = { readonly environmentId?: EnvironmentId } & (
  | { readonly taskId: string; readonly title: string }
  | { readonly taskId: null; readonly template?: string; readonly cloud?: string }
);

const ALL_SCOPE = {};
const ignoreScopeChange = () => undefined;

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

type Machine = { readonly environmentId: EnvironmentId; readonly label: string };

function ZmAutomationsContent(props: RightPanelExtensionContentProps) {
  const { environmentId } = props;
  const { environments } = useEnvironments();
  const thread = useThreadShell(props.threadRef);
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const [groupBy, setGroupBy] = useState<GroupBy>("project");
  const [file, setFile] = useState<FileTarget | null>(null);
  // The task form for a new task; each machine's list owns its own edits.
  const [creating, setCreating] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<EnvironmentId>>(new Set());
  const navigate = useNavigate();
  const openScheduledTasks = () =>
    void navigate({ to: "/settings/scheduled-tasks", search: { environmentId } });
  // This machine first, then the others in the order they were added.
  const ordered = [
    ...environments.filter((entry) => entry.environmentId === environmentId),
    ...environments.filter((entry) => entry.environmentId !== environmentId),
  ];
  const connected: Machine[] = ordered
    .filter((entry) => entry.connection.phase === "connected")
    .map((entry) => ({ environmentId: entry.environmentId, label: entry.label }));
  const multiple = ordered.length > 1;
  const describe = useDescribe();
  const registry = useContext(RegistryContext);
  const showSaved = (savedTo: EnvironmentId) =>
    registry.refresh(zmAutomations({ environmentId: savedTo, input: {} }));

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="flex flex-wrap items-center gap-2 px-3 pt-3 pb-2">
        <ToggleGroup
          size="sm"
          aria-label="Group by"
          value={[groupBy]}
          onValueChange={(values) => {
            const next = GROUP_BY.find((option) => option.value === values[0]);
            if (next) setGroupBy(next.value);
          }}
        >
          {GROUP_BY.map((option) => (
            <Toggle key={option.value} value={option.value}>
              {option.label}
            </Toggle>
          ))}
        </ToggleGroup>
        <div className="ml-auto flex items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!canOperate}
                  onClick={() => setCreating(true)}
                />
              }
            >
              <Plus />
              New
            </TooltipTrigger>
            <TooltipPopup>
              {canOperate ? "New automation" : "You can't create automations here"}
            </TooltipPopup>
          </Tooltip>
          <Menu>
            <MenuTrigger
              render={
                <Button size="icon-xs" variant="ghost" aria-label="More automation actions" />
              }
            >
              <MoreHorizontalIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem disabled={!canOperate} onClick={() => setFile({ taskId: null })}>
                <FileText />
                New from file
              </MenuItem>
              <MenuSub>
                <MenuSubTrigger disabled={!canOperate}>
                  <Webhook />
                  New from preset
                </MenuSubTrigger>
                <MenuSubPopup>
                  {AUTOMATION_PRESETS.map((preset) => (
                    <MenuItem
                      key={preset.id}
                      onClick={() =>
                        setFile({
                          taskId: null,
                          template: presetFile(preset, thread?.projectId ?? "<project id>"),
                        })
                      }
                    >
                      {preset.label}
                    </MenuItem>
                  ))}
                </MenuSubPopup>
              </MenuSub>
              <MenuSub>
                <MenuSubTrigger disabled={!canOperate}>
                  <Blocks />
                  New from template
                </MenuSubTrigger>
                <MenuSubPopup>
                  {AUTOMATION_TEMPLATES.map((template) => (
                    <MenuItem
                      key={template.id}
                      onClick={() =>
                        setFile({
                          taskId: null,
                          template: templateFile(template, {
                            projectId: thread?.projectId ?? "<project id>",
                          }),
                        })
                      }
                    >
                      {template.label}
                    </MenuItem>
                  ))}
                </MenuSubPopup>
              </MenuSub>
              <MenuItem disabled={!canOperate} onClick={() => setReviewing(true)}>
                <EyeIcon />
                Review and publish
              </MenuItem>
              <MenuItem onClick={openScheduledTasks}>
                <Settings2Icon />
                Open Scheduled tasks
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </div>
      <ZmTeamAutomations environmentId={environmentId} visible={props.visible} />
      {ordered.map((entry) => {
        const isConnected = entry.connection.phase === "connected";
        const machineList = isConnected ? (
          <MachineAutomations
            environmentId={entry.environmentId}
            visible={props.visible}
            groupBy={groupBy}
            machines={connected}
            onEditFile={setFile}
          />
        ) : (
          <p className="px-3.5 py-1 text-muted-foreground text-xs">
            Not connected, so its automations can't be shown.
          </p>
        );
        if (!multiple) return <div key={entry.environmentId}>{machineList}</div>;
        const open = !collapsed.has(entry.environmentId);
        return (
          <section key={entry.environmentId} className="flex flex-col pb-1">
            <button
              type="button"
              aria-expanded={open}
              className="mx-2 flex h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left outline-none hover:bg-accent/60 focus-visible:bg-accent/60"
              onClick={() =>
                setCollapsed((current) => {
                  const next = new Set(current);
                  if (next.has(entry.environmentId)) next.delete(entry.environmentId);
                  else next.add(entry.environmentId);
                  return next;
                })
              }
            >
              <ChevronRight
                className={cn("size-3.5 shrink-0 text-muted-foreground", open && "rotate-90")}
              />
              <MonitorIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate font-semibold text-sm">{entry.label}</span>
              {entry.environmentId === environmentId ? (
                <span className="shrink-0 text-muted-foreground text-xs">this machine</span>
              ) : null}
            </button>
            {open ? machineList : null}
          </section>
        );
      })}
      {reviewing ? (
        <ZmPublishReviewDialog
          environmentId={environmentId}
          onClose={() => {
            setReviewing(false);
            showSaved(environmentId);
          }}
        />
      ) : null}
      {creating ? (
        <SettingsScopeProvider search={ALL_SCOPE} onChange={ignoreScopeChange}>
          <ScheduledTaskEditorDialog
            initialEnvironmentId={environmentId}
            task={null}
            summary={{ value: null, save: describe, saved: showSaved }}
            onClose={() => setCreating(false)}
          />
        </SettingsScopeProvider>
      ) : null}
      {file !== null ? (
        <AutomationFileDialog
          environmentId={file.environmentId ?? environmentId}
          target={file}
          template={NEW_FILE(
            thread?.projectId ?? "<project id>",
            file.taskId === null ? file.cloud : undefined,
          )}
          onClose={() => {
            setFile(null);
            showSaved(file.environmentId ?? environmentId);
          }}
        />
      ) : null}
    </ScrollArea>
  );
}

/** Saves an automation's plain-words summary, for the task form. */
function useDescribe() {
  const describe = useAtomCommand(zmAutomationDescribe, {
    label: "automation describe",
    reportFailure: false,
  });
  return async (environmentId: EnvironmentId, taskId: ScheduledTaskId, description: string) => {
    const result = await describe({
      environmentId,
      input: { taskId, description: description.trim() === "" ? null : description },
    });
    if (result._tag === "Failure") {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Saved, but not its summary",
          description: `${String(squashAtomCommandFailure(result))} Your summary was: “${description.trim()}”`,
        }),
      );
      return false;
    }
    return true;
  };
}

/** One machine's automations: Needs you first, then the groups. */
function MachineAutomations(props: {
  environmentId: EnvironmentId;
  visible: boolean;
  groupBy: GroupBy;
  machines: ReadonlyArray<Machine>;
  onEditFile: (target: FileTarget) => void;
}) {
  const { environmentId, groupBy } = props;
  const tasks = useEnvironmentQuery(
    props.visible ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} }) : null,
  );
  const automationsAtom = props.visible ? zmAutomations({ environmentId, input: {} }) : null;
  const automations = useEnvironmentQuery(automationsAtom);
  // A saved or changed task shows now, not at the next 15-second poll.
  const { refresh: refreshAutomations } = useEnvironmentQueryRefresh(automationsAtom);
  const projects = useProjects();
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  // Needs you starts open, groups folded; a click overrides either.
  const [opened, setOpened] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [history, setHistory] = useState<AutomationItem | null>(null);
  const [copying, setCopying] = useState<{
    item: AutomationItem;
    targets: ReadonlyArray<Machine>;
    move: boolean;
  } | null>(null);
  // The task form: `undefined` is closed.
  const [editing, setEditing] = useState<ScheduledTask | undefined>(undefined);
  const describe = useDescribe();
  const listed = useListedProjects(environmentId, props.visible);
  const setVisible = useSetVisibleTo();
  const navigate = useNavigate();
  const openScheduledTasks = (taskId: string) =>
    void navigate({
      to: "/settings/scheduled-tasks",
      search: { environmentId, taskId: ScheduledTaskId.make(taskId) },
    });

  if (!tasks.data || !automations.data) {
    const error = tasks.error ?? automations.error;
    return error ? (
      <PlainLoadError
        sentence="Couldn't load the automations on this machine."
        detail={error}
        onRetry={() => {
          tasks.refresh();
          automations.refresh();
        }}
      />
    ) : (
      <p className="px-3.5 py-1 text-muted-foreground text-xs" role="status">
        Loading…
      </p>
    );
  }
  const summaries = new Map(automations.data.automations.map((entry) => [entry.taskId, entry]));
  const taskById = new Map(tasks.data.tasks.map((task) => [task.id as string, task]));
  const items: AutomationItem[] = tasks.data.tasks.flatMap((task) => {
    const summary = summaries.get(task.id);
    if (summary === undefined) return [];
    const project = projects.find(
      (entry) => entry.environmentId === environmentId && entry.id === task.projectId,
    );
    return [
      {
        taskId: task.id,
        title: task.title,
        enabled: task.enabled,
        once: task.schedule.type === "once",
        projectName: project?.title ?? "No project",
        blockedByPolicy: task.blockedByPolicy ?? null,
        summary,
      },
    ];
  });
  const list = buildAutomationList(items, { groupBy, label: null });
  const isOpen = (key: string, fallback: boolean) => opened.get(key) ?? fallback;
  const toggle = (key: string, fallback: boolean) =>
    setOpened((current) => new Map(current).set(key, !isOpen(key, fallback)));
  const others = props.machines.filter((machine) => machine.environmentId !== environmentId);
  const serverZone = automations.data.timeZone;
  const row = (item: AutomationItem) => (
    <AutomationRow
      key={item.taskId}
      environmentId={environmentId}
      item={item}
      serverZone={serverZone}
      canOperate={canOperate}
      listed={listed}
      onSetVisible={(setting) =>
        void setVisible(environmentId, [item.taskId], setting, item.summary).then(
          refreshAutomations,
        )
      }
      moveTargets={others}
      onChanged={refreshAutomations}
      onEdit={() => setEditing(taskById.get(item.taskId))}
      onEditFile={() => props.onEditFile({ taskId: item.taskId, title: item.title, environmentId })}
      onShowRuns={() => setHistory(item)}
      onMove={(to) => setCopying({ item, targets: [to], move: true })}
      onCopy={() => setCopying({ item, targets: props.machines, move: false })}
      onOpenScheduledTasks={() => openScheduledTasks(item.taskId)}
    />
  );

  return (
    <>
      {items.length === 0 ? (
        <p className="px-3.5 py-1 text-muted-foreground text-xs">No automations here yet.</p>
      ) : null}
      <ZmAutomationRecords
        environmentId={environmentId}
        visible={props.visible}
        titleOf={(taskId) => taskById.get(taskId)?.title}
        onOpenFile={(taskId, title) => props.onEditFile({ taskId, title, environmentId })}
        onChanged={refreshAutomations}
      />
      {list.needsYou.length > 0 ? (
        <Section
          title="Needs you"
          count={list.needsYou.length}
          rollup=""
          tone="warning"
          open={isOpen("needs-you", true)}
          onToggle={() => toggle("needs-you", true)}
        >
          {list.needsYou.map(row)}
        </Section>
      ) : null}
      {list.groups.map((group) => (
        <GroupSection
          key={`${groupBy}:${group.key}`}
          group={group}
          open={isOpen(`${groupBy}:${group.key}`, false)}
          onToggle={() => toggle(`${groupBy}:${group.key}`, false)}
          isOpen={isOpen}
          toggle={toggle}
          row={row}
        />
      ))}
      {list.services.length > 0 ? (
        <Section
          title="Always-on services"
          count={list.services.length}
          rollup={`${list.services.filter((item) => item.summary.health === "healthy").length}/${list.services.length} healthy`}
          open={isOpen("services", false)}
          onToggle={() => toggle("services", false)}
        >
          {list.services.map((item) => (
            <li key={item.taskId} className="flex h-7 items-center gap-2 px-1.5 text-sm">
              <HealthDot item={item} />
              <span className="truncate">{item.title}</span>
            </li>
          ))}
        </Section>
      ) : null}
      <Section
        title="Publishing to zm"
        rollup="Where this machine keeps its jobs"
        open={isOpen("publishing", false)}
        onToggle={() => toggle("publishing", false)}
      >
        <ZmPublishingSettings environmentId={environmentId} canOperate={canOperate} />
      </Section>
      <Section
        title="Cloud runs"
        rollup="Tasks handed to a cloud sandbox"
        open={isOpen("cloud-runs", false)}
        onToggle={() => toggle("cloud-runs", false)}
      >
        <CloudRunList environmentId={environmentId} />
      </Section>
      <Section
        title="Cloud environments"
        rollup="Where cloud runs go"
        open={isOpen("cloud-environments", false)}
        onToggle={() => toggle("cloud-environments", false)}
      >
        <ZmCloudEnvironments
          environmentId={environmentId}
          onNewAutomation={(cloud) => props.onEditFile({ taskId: null, environmentId, cloud })}
        />
      </Section>
      {editing !== undefined ? (
        <SettingsScopeProvider search={ALL_SCOPE} onChange={ignoreScopeChange}>
          <ScheduledTaskSettingsEditorDialog
            key={editing.id}
            initialEnvironmentId={environmentId}
            task={editing}
            summary={{ value: summaries.get(editing.id)?.description ?? null, save: describe }}
            visibleTo={{ current: summaries.get(editing.id) ?? {}, listed }}
            onClose={() => {
              setEditing(undefined);
              refreshAutomations();
            }}
          />
        </SettingsScopeProvider>
      ) : null}
      {history !== null ? (
        <AutomationRunsDialog
          environmentId={environmentId}
          item={history}
          onClose={() => setHistory(null)}
        />
      ) : null}
      {copying !== null ? (
        <CopyAutomationDialog
          from={environmentId}
          sourceZone={serverZone}
          item={copying.item}
          sourceProjectId={taskById.get(copying.item.taskId)?.projectId}
          targets={copying.targets}
          move={copying.move}
          onClose={() => {
            setCopying(null);
            refreshAutomations();
          }}
        />
      ) : null}
    </>
  );
}

/** Mounted only while its section is open: each read asks GitHub about every run shown. */
function CloudRunList(props: { environmentId: EnvironmentId }) {
  const runs = useEnvironmentQuery(zmCloudRuns({ environmentId: props.environmentId, input: {} }));
  if (!runs.data) {
    return (
      <li>
        {runs.error ? (
          <PlainLoadError
            sentence="Couldn't load the cloud runs."
            detail={runs.error}
            onRetry={runs.refresh}
          />
        ) : (
          <p className="px-1.5 py-1 text-muted-foreground text-xs" role="status">
            Loading…
          </p>
        )}
      </li>
    );
  }
  if (runs.data.runs.length === 0) {
    return (
      <li className="px-1.5 py-1 text-muted-foreground text-xs">
        No cloud runs yet. Start one from a new thread's Run on menu, or an agent can with its
        cloud_run_launch tool.
      </li>
    );
  }
  return runs.data.runs.map((run) => (
    <li key={run.runId} className="flex flex-col gap-0.5 px-1.5 py-1 text-sm">
      <div className="flex min-w-0 items-center gap-2">
        <span className="shrink-0 font-medium">{cloudRunStateLabel(run.state)}</span>
        <span className="min-w-0 truncate text-muted-foreground text-xs">
          {run.repo} · {cloudProductLabel(run.target)} · {run.environment?.label ?? "default"} ·{" "}
          {formatRelativeTimeLabel(new Date(run.launchedAt).toISOString())}
          {run.diff && (run.diff.files > 0 || run.state === "ready")
            ? ` · ${cloudDiffSizeLabel(run.diff)}`
            : null}
        </span>
      </div>
      <div className="flex items-center gap-3 text-xs">
        <a href={run.sessionUrl} target="_blank" rel="noreferrer" className="hover:underline">
          {run.target === "codex-cloud" ? "Task" : "Session"}
        </a>
        {run.pullRequest ? (
          <a
            href={run.pullRequest.url}
            target="_blank"
            rel="noreferrer"
            className="hover:underline"
          >
            Pull request
          </a>
        ) : null}
        {run.target === "claude-cloud" ? (
          <ZmCloudRunReplyButton environmentId={props.environmentId} runId={run.runId} />
        ) : null}
        {run.state === "ready" && run.diff && run.diff.files > 0 ? (
          <ZmCloudRunDiffButton runId={run.runId} />
        ) : null}
      </div>
      {run.target === "claude-cloud" ? (
        <ZmCloudRunReplyBox environmentId={props.environmentId} runId={run.runId} />
      ) : null}
      <ZmCloudRunDiffBox environmentId={props.environmentId} runId={run.runId} />
      {run.pullRequest?.summary ? (
        <details className="text-muted-foreground text-xs">
          <summary className="cursor-pointer select-none">What it did</summary>
          <p className="mt-1 whitespace-pre-wrap break-words">{run.pullRequest.summary}</p>
        </details>
      ) : run.note ? (
        <p className="text-muted-foreground text-xs">{run.note}</p>
      ) : null}
    </li>
  ));
}

function GroupSection(props: {
  group: AutomationGroup;
  open: boolean;
  onToggle: () => void;
  isOpen: (key: string, fallback: boolean) => boolean;
  toggle: (key: string, fallback: boolean) => void;
  row: (item: AutomationItem) => React.ReactNode;
}) {
  const { group } = props;
  const entry = (child: AutomationEntry) => {
    if (child.kind === "task") return props.row(child.item);
    const key = `family:${group.key}:${child.family}`;
    const open = props.isOpen(key, false);
    return (
      <li key={key} className="flex flex-col">
        <button
          type="button"
          aria-expanded={open}
          className="flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-sm outline-none hover:bg-accent/60 focus-visible:bg-accent/60"
          onClick={() => props.toggle(key, false)}
        >
          <ChevronRight
            className={cn("size-3.5 shrink-0 text-muted-foreground", open && "rotate-90")}
          />
          <span className="truncate">{child.family}</span>
          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
            {child.items.length}
          </span>
          <span className="min-w-0 truncate text-muted-foreground text-xs">{child.rollup}</span>
        </button>
        {open ? <ul className="flex flex-col pl-4">{child.items.map(props.row)}</ul> : null}
      </li>
    );
  };
  return (
    <Section
      title={group.title}
      count={group.count}
      rollup={group.rollup}
      open={props.open}
      onToggle={props.onToggle}
    >
      {group.entries.map(entry)}
    </Section>
  );
}

function HealthDot(props: { item: AutomationItem }) {
  const { health } = props.item.summary;
  return (
    <span
      className={cn(
        "size-2 shrink-0 rounded-full",
        health === "healthy"
          ? "bg-success"
          : health === "degraded"
            ? "bg-warning"
            : "bg-muted-foreground/40",
      )}
      aria-label={health}
    />
  );
}

function RunTicks(props: { runs: ReadonlyArray<AutomationRun> }) {
  if (props.runs.length === 0) return null;
  // Oldest on the left, so the newest run sits beside the row's text.
  const runs = props.runs.toReversed();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="flex shrink-0 items-center gap-0.5" aria-label="Last runs">
            {runs.map((run) => (
              <span key={run.id} className={cn("h-3 w-1 rounded-xs", TICK[run.status])} />
            ))}
          </span>
        }
      />
      <TooltipPopup>{runs.map(runTickLabel).join(" · ")}</TooltipPopup>
    </Tooltip>
  );
}

function AutomationRow(props: {
  environmentId: EnvironmentId;
  item: AutomationItem;
  serverZone: string | undefined;
  canOperate: boolean;
  listed: ReadonlyArray<string>;
  onSetVisible: (setting: VisibleSetting) => void;
  moveTargets: ReadonlyArray<Machine>;
  onChanged: () => void;
  onEdit: () => void;
  onEditFile: () => void;
  onShowRuns: () => void;
  onMove: (to: Machine) => void;
  onCopy: () => void;
  onOpenScheduledTasks: () => void;
}) {
  const { item, environmentId } = props;
  const [busy, setBusy] = useState(false);
  const run = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "automation run now",
  });
  const setEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "automation pause",
  });
  const last = item.summary.runs[0];
  const act = async (action: "run" | "toggle") => {
    setBusy(true);
    const result =
      action === "run"
        ? await run({ environmentId, input: { id: ScheduledTaskId.make(item.taskId) } })
        : await setEnabled({
            environmentId,
            input: { id: ScheduledTaskId.make(item.taskId), enabled: !item.enabled },
          });
    setBusy(false);
    props.onChanged();
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not update the automation",
          description: String(squashAtomCommandFailure(result)),
        }),
      );
    }
  };
  const runnable = item.summary.action === "agent" && item.summary.scheduleText !== null;
  const status = plainStatus(item);
  const statusText =
    status.at === null ? status.text : `${status.text} ${formatRelativeTimeLabel(status.at)}`;
  const description = item.summary.description;
  const visible = visibleToOf(item.summary);
  // A job with a team says who sees it; one that stays here says only when it is not shared.
  const unshared =
    visible.team === null
      ? shareNote(item.summary)
      : `Visible to ${visibleToLabel(visible.level, visible.team)}`;
  // Only a status about the last run links to it; Paused or Done is about the job.
  const fromRun = status.at !== null || status.text === "Running now";
  const attention = inTrouble(item) ? attentionOf(item) : null;
  const navigate = useNavigate();
  const openAsk = (askId: string) => void navigate(decisionRoute(environmentId, askId));
  return (
    <li className="group/row flex min-w-0 items-start gap-2 rounded-md px-1.5 py-1.5 hover:bg-accent/40">
      <span className="mt-1.5 flex shrink-0">
        <HealthDot item={item} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <button
          type="button"
          className="cursor-pointer truncate text-left text-sm outline-none hover:underline focus-visible:underline"
          onClick={props.onEdit}
        >
          {item.title}
        </button>
        {description === null ? null : (
          <span className="line-clamp-2 text-muted-foreground text-xs">{description}</span>
        )}
        <span className="truncate text-xs">
          <span className="text-muted-foreground">
            {capitalize(plainSchedule(item.summary, { serverZone: props.serverZone }))}
          </span>
          <span className="text-muted-foreground"> · </span>
          <span
            className={cn(
              status.tone === "warning" ? "text-warning-foreground" : "text-muted-foreground",
            )}
          >
            {!fromRun ? (
              statusText
            ) : last?.threadId ? (
              <Link
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId: ThreadId.make(last.threadId) }}
                className="hover:underline"
              >
                {statusText}
              </Link>
            ) : last?.url ? (
              <a href={last.url} target="_blank" rel="noreferrer" className="hover:underline">
                {statusText}
              </a>
            ) : (
              statusText
            )}
          </span>
          {fromRun && engineNote(last) !== null ? (
            <span className="text-muted-foreground">{` · ${engineNote(last)}`}</span>
          ) : null}
          {noopNote(item.summary) !== null ? (
            <span className="text-muted-foreground">{` · ${noopNote(item.summary)}`}</span>
          ) : null}
          {unshared !== null ? (
            <span className="text-muted-foreground">{` · ${unshared}`}</span>
          ) : null}
          {attention?.kind === "fixing" ? (
            <>
              <span className="text-muted-foreground"> · </span>
              <Link
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId: ThreadId.make(attention.threadId) }}
                className="text-muted-foreground hover:underline"
              >
                Agent fixing
              </Link>
            </>
          ) : attention?.kind === "asked" ? (
            <>
              <span className="text-muted-foreground"> · </span>
              <button
                type="button"
                className="cursor-pointer text-muted-foreground outline-none hover:underline focus-visible:underline"
                onClick={() => openAsk(attention.askId)}
              >
                Asked you
              </button>
            </>
          ) : attention?.kind === "reporting" || attention?.kind === "held" ? (
            <span className="text-muted-foreground">
              {attention.kind === "reporting"
                ? ` · Reporting → ${attention.work}`
                : ` · Held by ${attention.work}`}
            </span>
          ) : null}
        </span>
      </span>
      <span className="mt-1 flex shrink-0">
        <RunTicks runs={item.summary.runs} />
      </span>
      <Menu>
        <MenuTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={busy}
              aria-label={`Actions for ${item.title}`}
            />
          }
        >
          <MoreHorizontalIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={props.onEdit}>
            <PencilIcon />
            Edit
          </MenuItem>
          <MenuItem onClick={props.onShowRuns}>
            <HistoryIcon />
            Past runs
          </MenuItem>
          {runnable ? (
            <MenuItem disabled={!props.canOperate} onClick={() => void act("run")}>
              <PlayIcon />
              Run now
            </MenuItem>
          ) : null}
          <MenuItem disabled={!props.canOperate} onClick={() => void act("toggle")}>
            {item.enabled ? <PauseIcon /> : <PlayIcon />}
            {item.enabled ? "Pause" : "Resume"}
          </MenuItem>
          <MenuItem disabled={!props.canOperate} onClick={props.onCopy}>
            <CopyIcon />
            Copy to another project
          </MenuItem>
          <MenuSub>
            <MenuSubTrigger disabled={!props.canOperate}>
              <EyeIcon />
              Visible to
            </MenuSubTrigger>
            <MenuSubPopup>
              <VisibleToMenuItems
                current={item.summary}
                listed={props.listed}
                onPick={props.onSetVisible}
              />
            </MenuSubPopup>
          </MenuSub>
          <MenuSub>
            <MenuSubTrigger disabled={!props.canOperate || props.moveTargets.length === 0}>
              <ArrowRightLeftIcon />
              Move to another machine
            </MenuSubTrigger>
            <MenuSubPopup>
              {props.moveTargets.map((machine) => (
                <MenuItem key={machine.environmentId} onClick={() => props.onMove(machine)}>
                  {machine.label}
                </MenuItem>
              ))}
            </MenuSubPopup>
          </MenuSub>
          <MenuSeparator />
          <MenuItem onClick={props.onEditFile}>
            <FileText />
            Edit as file
          </MenuItem>
          <MenuItem onClick={props.onOpenScheduledTasks}>
            <Settings2Icon />
            Open in Scheduled tasks
          </MenuItem>
        </MenuPopup>
      </Menu>
    </li>
  );
}

/**
 * Saves the task's file as a new task in another project, on this machine or another; a move
 * then deletes it here. Threads and run history stay where they ran; a signing secret is never
 * in the file, and the new task gets its own web address.
 */
function CopyAutomationDialog(props: {
  from: EnvironmentId;
  sourceZone: string | undefined;
  item: AutomationItem;
  sourceProjectId: string | undefined;
  targets: ReadonlyArray<Machine>;
  move: boolean;
  onClose: () => void;
}) {
  const { item, move: isMove } = props;
  const file = useEnvironmentQuery(
    zmAutomationFile({ environmentId: props.from, input: { taskId: item.taskId } }),
  );
  const allProjects = useProjects();
  // This machine's projects first, so the default target is never a remote one.
  const targets = [...props.targets].sort(
    (left, right) =>
      Number(right.environmentId === props.from) - Number(left.environmentId === props.from),
  );
  const options = targets.flatMap((machine) =>
    allProjects
      .filter(
        (project) =>
          project.environmentId === machine.environmentId &&
          project.archivedAt == null &&
          !(project.environmentId === props.from && project.id === props.sourceProjectId),
      )
      .map((project) => ({ key: `${machine.environmentId}/${project.id}`, project, machine })),
  );
  const [optionKey, setOptionKey] = useState<string | null>(
    () =>
      (isMove ? options.find((option) => option.project.title === item.projectName) : undefined)
        ?.key ?? null,
  );
  const chosen = options.find((option) => option.key === optionKey) ?? options[0];
  const to = chosen?.machine ?? props.targets[0];
  const toEnvironmentId = to?.environmentId ?? props.from;
  const canSave = useAtomValue(zmAutomationFilePut.permissionAtom(toEnvironmentId));
  const put = useAtomCommand(zmAutomationFilePut, {
    label: isMove ? "automation move" : "automation copy",
    reportFailure: false,
  });
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "automation move delete",
    reportFailure: false,
  });
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const providers = useAtomValue(serverEnvironment.providersValueAtom(toEnvironmentId));
  const text = file.data?.text ?? null;
  const facts = text === null ? null : automationMoveFacts(text);
  const needsSecret = facts?.needsSecret === true;
  // Without the engine, the file runs on the other machine's default model.
  const engineId = facts?.engineId ?? null;
  const dropEngine =
    engineId !== null &&
    providers !== null &&
    !providers.some((provider) => provider.instanceId === engineId);
  const webhook = item.summary.scheduleText === null && item.summary.action === "agent";
  const verb = isMove ? "move" : "copy";
  const save = async () => {
    if (text === null || chosen === undefined) return;
    const saved = retargetAutomationFile(text, {
      projectId: chosen.project.id,
      ...(props.sourceZone === undefined || toEnvironmentId === props.from
        ? {}
        : { sourceZone: props.sourceZone }),
      dropEngine,
    });
    if (saved === null) {
      setError(`This automation's file could not be read, so it can't be ${verb}d.`);
      return;
    }
    setSaving(true);
    const result = await put({
      environmentId: toEnvironmentId,
      input: { text: saved, ...(secret.trim() === "" ? {} : { secret }) },
    });
    if (result._tag === "Failure") {
      setSaving(false);
      if (!isAtomCommandInterrupted(result)) setError(String(squashAtomCommandFailure(result)));
      return;
    }
    if (!isMove) {
      setSaving(false);
      props.onClose();
      return;
    }
    const removed = await remove({
      environmentId: props.from,
      input: { id: ScheduledTaskId.make(item.taskId) },
    });
    setSaving(false);
    if (removed._tag === "Failure") {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: `Copied to ${to?.label}, but the original is still here`,
          description: `Delete it here, or both will run. ${String(squashAtomCommandFailure(removed))}`,
        }),
      );
    }
    props.onClose();
  };
  const optionLabel = (option: (typeof options)[number]) =>
    props.targets.length > 1
      ? `${option.project.title} · ${option.machine.label}`
      : option.project.title;
  return (
    <Dialog open onOpenChange={(next) => (next || saving ? undefined : props.onClose())}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{isMove ? `Move to ${to?.label}` : "Copy to another project"}</DialogTitle>
          <DialogDescription>
            {isMove
              ? `“${item.title}” will run on ${to?.label} from now on and stop running here. Its past runs stay on this machine.`
              : `A copy of “${item.title}” will run in the project you pick, and this one keeps running. Past runs aren't copied.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            {text === null ? (
              <p className="text-muted-foreground text-sm" role="status">
                {file.error ?? "Loading…"}
              </p>
            ) : options.length === 0 ? (
              <p className="text-destructive text-sm">
                {isMove
                  ? `${to?.label} has no projects yet. Add one there first.`
                  : "There's no other project to copy it to. Add one first."}
              </p>
            ) : (
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-muted-foreground">
                  {isMove
                    ? `Which project on ${to?.label} it works in`
                    : "Which project the copy works in"}
                </span>
                <Select value={chosen?.key ?? null} onValueChange={setOptionKey}>
                  <SelectTrigger size="sm" aria-label="Project">
                    <SelectValue>{chosen === undefined ? null : optionLabel(chosen)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {options.map((option) => (
                      <SelectItem key={option.key} value={option.key}>
                        {optionLabel(option)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </label>
            )}
            {facts?.pinnedCheckout != null ? (
              <p className="text-destructive text-sm">
                It runs in a folder on this machine ({facts.pinnedCheckout}). Change where it works
                under Advanced first, then {verb} it.
              </p>
            ) : null}
            {dropEngine ? (
              <p className="text-muted-foreground text-sm">
                {to?.label} doesn't have the agent it uses now, so it will run on {to?.label}'s
                default.
              </p>
            ) : null}
            {webhook ? (
              <p className="text-muted-foreground text-sm">
                {isMove
                  ? "Its web address changes. Give the new one (under Advanced when you edit it) to the app that calls it."
                  : "The copy gets its own web address. Give it (under Advanced when you edit it) to the app that should call it."}
              </p>
            ) : null}
            {needsSecret ? (
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-muted-foreground">
                  Signing secret (it isn't copied, so type it again)
                </span>
                <Input
                  size="sm"
                  type="password"
                  autoComplete="off"
                  value={secret}
                  onChange={(event) => setSecret(event.target.value)}
                />
              </label>
            ) : null}
            {error !== null ? <p className="text-destructive text-sm">{error}</p> : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={saving} onClick={props.onClose}>
            Cancel
          </Button>
          <Button
            disabled={
              !canSave ||
              saving ||
              text === null ||
              chosen === undefined ||
              facts === null ||
              facts.pinnedCheckout !== null ||
              (needsSecret && secret.trim() === "")
            }
            onClick={() => void save()}
          >
            {isMove ? "Move" : "Copy"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/**
 * Every run of one task, newest first. Threads of finished runs settle out of the sidebar's
 * active list, so this is where they are found again.
 */
function AutomationRunsDialog(props: {
  environmentId: EnvironmentId;
  item: AutomationItem;
  onClose: () => void;
}) {
  const { environmentId, item } = props;
  const digest = describeDigest(item);
  // The digest's suggestions also go to an ask, but only when the owner is a work item.
  const suggestions = [...new Set(item.summary.digest?.suggestions ?? [])];
  const runs = useEnvironmentQuery(
    zmAutomationRuns({
      environmentId,
      input: { taskId: item.taskId, limit: HISTORY_RUN_COUNT },
    }),
  );
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : props.onClose())}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{item.title}</DialogTitle>
          <DialogDescription>
            {digest ?? "Each time it ran, newest first. Open one to see what the agent did."}
          </DialogDescription>
          {suggestions.length > 0 ? (
            <ol className="list-decimal pl-5 text-muted-foreground text-sm">
              {suggestions.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ol>
          ) : null}
        </DialogHeader>
        <DialogPanel>
          {!runs.data ? (
            <p className="text-muted-foreground text-sm" role="status">
              {runs.error ?? "Loading…"}
            </p>
          ) : runs.data.runs.length === 0 ? (
            <p className="text-muted-foreground text-sm">No runs yet.</p>
          ) : (
            <ul className="flex flex-col">
              {runs.data.runs.map((run) => (
                <RunHistoryRow
                  key={run.id}
                  environmentId={environmentId}
                  run={run}
                  onOpenThread={props.onClose}
                />
              ))}
            </ul>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function RunHistoryRow(props: {
  environmentId: EnvironmentId;
  run: AutomationRun;
  onOpenThread: () => void;
}) {
  const { run } = props;
  const text = run.error ?? run.result ?? run.status;
  const engine = engineNote(run);
  return (
    <li className="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-accent/40">
      <span
        className={cn("h-3 w-1 shrink-0 rounded-xs", TICK[run.status])}
        aria-label={run.status}
      />
      <span className="w-16 shrink-0 text-muted-foreground text-xs tabular-nums">
        {formatRelativeTimeLabel(run.startedAt)}
      </span>
      <span className="min-w-0 flex-1 truncate">
        {run.threadId !== null ? (
          <Link
            to="/$environmentId/$threadId"
            params={{ environmentId: props.environmentId, threadId: ThreadId.make(run.threadId) }}
            className="hover:underline"
            onClick={props.onOpenThread}
          >
            {text}
          </Link>
        ) : run.url !== null ? (
          <a href={run.url} target="_blank" rel="noreferrer" className="hover:underline">
            {text}
          </a>
        ) : (
          text
        )}
      </span>
      {engine === null ? null : run.fellBackFrom === undefined ? (
        <span className="max-w-48 shrink-0 truncate text-muted-foreground text-xs">{engine}</span>
      ) : (
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="max-w-48 shrink-0 truncate text-muted-foreground text-xs">
                {engine}
              </span>
            }
          />
          <TooltipPopup>
            {run.fellBackFrom.map((step) => `${step.engine}: ${step.reason}`).join(" · ")}
          </TooltipPopup>
        </Tooltip>
      )}
    </li>
  );
}

function AutomationFileDialog(props: {
  environmentId: EnvironmentId;
  target: FileTarget;
  template: string;
  onClose: () => void;
}) {
  const { environmentId, target } = props;
  const loaded = useEnvironmentQuery(
    target.taskId === null
      ? null
      : zmAutomationFile({ environmentId, input: { taskId: target.taskId } }),
  );
  const canSave = useAtomValue(zmAutomationFilePut.permissionAtom(environmentId));
  const put = useAtomCommand(zmAutomationFilePut, {
    label: "automation file save",
    reportFailure: false,
  });
  const [draft, setDraft] = useState<string | null>(null);
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [settingDrafts, setSettingDrafts] = useState<SettingDrafts | null>(null);
  const text =
    draft ??
    (target.taskId === null ? (target.template ?? props.template) : (loaded.data?.text ?? null));
  const save = async () => {
    if (text === null) return;
    setSaving(true);
    const withSecret = secret.trim() === "" ? {} : { secret };
    const result = await put({
      environmentId,
      input:
        target.taskId === null
          ? { text, ...withSecret }
          : { taskId: target.taskId, text, ...withSecret },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) setError(String(squashAtomCommandFailure(result)));
      return;
    }
    props.onClose();
  };
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : props.onClose())}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{target.taskId === null ? "New automation" : target.title}</DialogTitle>
          <DialogDescription>
            YAML frontmatter with gh aw field names, then the prompt.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {text === null ? (
            <p className="text-muted-foreground text-sm" role="status">
              {loaded.error ?? "Loading…"}
            </p>
          ) : (
            // A code editor's look, which belongs to this dialog rather than to ui/textarea.
            <textarea
              aria-label="Automation file"
              className="min-h-80 w-full resize-y rounded-md border border-input bg-background p-2 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              spellCheck={false}
              value={text}
              onChange={(event) => {
                setDraft(event.target.value);
                setError(null);
              }}
            />
          )}
          {text !== null ? (
            <AutomationFilterRows
              text={text}
              onChange={(next) => {
                setDraft(next);
                setError(null);
              }}
            />
          ) : null}
          {text !== null ? (
            <AutomationSettingRows
              text={text}
              drafts={settingDrafts}
              onChange={(next, drafts) => {
                setDraft(next);
                setSettingDrafts(drafts);
                setError(null);
              }}
            />
          ) : null}
          {text !== null ? (
            <label className="mt-2 flex items-center gap-2 text-sm">
              <span className="shrink-0 text-muted-foreground">Signing secret</span>
              <Input
                size="sm"
                type="password"
                autoComplete="off"
                aria-label="Webhook signing secret"
                placeholder={
                  target.taskId === null
                    ? "For a signed webhook; kept with the task, not in the file"
                    : "Unchanged"
                }
                value={secret}
                onChange={(event) => {
                  setSecret(event.target.value);
                  setError(null);
                }}
              />
            </label>
          ) : null}
          {error !== null ? <p className="mt-2 text-destructive text-sm">{error}</p> : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button
            disabled={
              !canSave || saving || text === null || settingsProblem(text, settingDrafts) !== null
            }
            onClick={() => void save()}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export const zmAutomationsSurface: RightPanelExtension = {
  id: "zm-automations",
  label: "Automations",
  icon: CalendarClock,
  shortcut: "A",
  Content: ZmAutomationsContent,
};
