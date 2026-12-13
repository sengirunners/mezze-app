import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { cloudProductLabel } from "@t3tools/zm-client/automations";
import { Atom } from "effect/reactivity";
import { useState } from "react";
import { CloudIcon, ExternalLinkIcon, PlusIcon } from "lucide-react";

import { ADD_TO_MACHINE_LABEL_CLASS } from "~/components/BranchToolbar.logic";
import type { ChatComposerHandle } from "~/components/chat/ChatComposer";
import type { ComposerBannerStackItem } from "~/components/chat/ComposerBannerStack";
import { Button } from "~/components/ui/button";
import {
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
} from "~/components/ui/menu";
import { SelectGroup, SelectGroupLabel, SelectItem } from "~/components/ui/select";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { filterTerminalContextsWithText } from "~/lib/terminalContext";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironmentQuery } from "~/state/query";

import {
  zmCloudEnvironments,
  zmCloudRunLaunch,
  zmCloudRunStatus,
  zmCloudRunsRecent,
} from "../state";
import {
  ADD_CLOUD_ENVIRONMENT_VALUE,
  type CloudRunLaunch,
  type CloudRunOption,
  cloudRunOptions,
  cloudRunStatusLine,
  cloudRunValue,
  needsStatusRead,
  parseCloudRunValue,
  restoredCloudRunLaunches,
} from "./cloudRunOn.logic";
import { useOpenZmSurface } from "../nav/recentThread";
import {
  useZmCloudRunRepliesOpen,
  ZmCloudRunReplyBox,
  ZmCloudRunReplyButton,
} from "./ZmCloudRunReply";
import { sendToCloudRun } from "./sendToCloudRun";
import { useZmCloudRunDiffsOpen, ZmCloudRunDiffBox, ZmCloudRunDiffButton } from "./ZmCloudRunDiff";

interface CloudRunChoice extends CloudRunOption {
  /** The server whose list it came from; a draft moved to another machine has not chosen it. */
  readonly environmentId: EnvironmentId;
}

// Per draft, for this session: a reload forgets the choice. Status lines are read back from the
// server's runs after one (`useZmCloudRunComposer`), so only the choice is lost.
const choiceAtom = Atom.family((_draftId: DraftId) =>
  Atom.make<CloudRunChoice | null>(null).pipe(Atom.keepAlive, Atom.withLabel("zm:cloud-run-on")),
);
const launchesAtom = Atom.family((_draftId: DraftId) =>
  Atom.make<ReadonlyArray<CloudRunLaunch>>([]).pipe(
    Atom.keepAlive,
    Atom.withLabel("zm:cloud-run-launches"),
  ),
);
// Runs whose status line was hidden, so a read of the server's list does not bring them back.
const hiddenRunsAtom = Atom.make<ReadonlyArray<string>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("zm:cloud-run-hidden"),
);
const NO_CHOICE = Atom.make<CloudRunChoice | null>(null);
const NO_LAUNCHES = Atom.make<ReadonlyArray<CloudRunLaunch>>([]);
const CANNOT_LAUNCH = Atom.make(false);
// Keys only tell this session's status lines apart.
let launchCount = 0;
function nextLaunchKey() {
  launchCount += 1;
  return `launch-${launchCount}`;
}

function recordLaunch(draftId: DraftId, launch: CloudRunLaunch) {
  const atom = launchesAtom(draftId);
  const current = appAtomRegistry.get(atom);
  appAtomRegistry.set(
    atom,
    current.some((entry) => entry.key === launch.key)
      ? current.map((entry) => (entry.key === launch.key ? launch : entry))
      : [...current, launch],
  );
}

function chosenFor(choice: CloudRunChoice | null, environmentId: EnvironmentId | null) {
  return choice !== null && choice.environmentId === environmentId ? choice : null;
}

/** Whether the draft, on this server, is going to a cloud environment; for handlers outside React. */
export function zmCloudRunIsChosen(draftId: DraftId | null, environmentId: EnvironmentId): boolean {
  return (
    draftId !== null && chosenFor(appAtomRegistry.get(choiceAtom(draftId)), environmentId) !== null
  );
}

/** The routed draft: the only composer that has a Run on picker to choose from. */
function useRoutedDraftId(): DraftId | null {
  const target = useThreadRouteTarget();
  return target?.kind === "draft" ? target.draftId : null;
}

/**
 * Whether the routed draft is going to a cloud environment, so the composer hides its model,
 * effort and permission controls: a cloud run uses the environment's own agent, not them.
 */
export function useZmCloudRunChosen(): boolean {
  const draftId = useRoutedDraftId();
  const environmentId = useComposerDraftStore((store) =>
    draftId === null ? null : (store.getDraftSession(draftId)?.environmentId ?? null),
  );
  const choice = useAtomValue(draftId === null ? NO_CHOICE : choiceAtom(draftId));
  return chosenFor(choice, environmentId) !== null;
}

/**
 * Any machine or Auto balance chosen for the draft leaves the cloud. True when that left the
 * cloud for the draft's own machine: the draft is already there, so the caller stops.
 * Otherwise upstream's handler runs as it always does.
 */
export function zmLeaveCloudRun(draftId: DraftId, toOwnMachine = false): boolean {
  const atom = choiceAtom(draftId);
  const wasChosen = appAtomRegistry.get(atom) !== null;
  appAtomRegistry.set(atom, null);
  return wasChosen && toOwnMachine;
}

interface CloudRunRow {
  readonly value: string;
  readonly label: string;
  /** The product its group is named for, such as Codex cloud. */
  readonly group: string;
}

/** The Run on menu's cloud groups for an unsent draft; seams read it through `?.`. */
export interface ZmCloudRunOn {
  readonly chosen: CloudRunOption | null;
  /** The picker's value while a cloud environment is chosen. */
  readonly value: string | null;
  /** Each environment, by product, then the row that opens where they are added. */
  readonly rows: ReadonlyArray<CloudRunRow>;
  /** The rows as a Select's items, labelled as its trigger shows them. */
  readonly selectItems: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  /** For a picker's value change: true when it was a cloud row. */
  readonly takeValue: (value: string | null) => boolean;
  readonly addEnvironment: () => void;
}

/**
 * Cloud environments (Claude cloud, Codex cloud) from the server the routed draft is on.
 * Undefined, so the picker is upstream's, unless that server lists one and lets this session
 * start runs.
 */
export function useZmCloudRunOn(environmentId: EnvironmentId | null): ZmCloudRunOn | undefined {
  const draftId = useRoutedDraftId();
  const openSurface = useOpenZmSurface();
  const canLaunch = useAtomValue(
    environmentId === null || draftId === null
      ? CANNOT_LAUNCH
      : zmCloudRunLaunch.permissionAtom(environmentId),
  );
  const list = useEnvironmentQuery(
    canLaunch && environmentId !== null ? zmCloudEnvironments({ environmentId, input: {} }) : null,
  );
  const choice = chosenFor(
    useAtomValue(draftId === null ? NO_CHOICE : choiceAtom(draftId)),
    environmentId,
  );
  const options = cloudRunOptions(list.data);
  if (draftId === null || environmentId === null || (options.length === 0 && choice === null)) {
    return undefined;
  }
  const addEnvironment = () => void openSurface("zm-automations");
  // A removed environment stays chosen and visible, so send refuses it rather than a machine
  // silently taking the message.
  const shown =
    choice !== null && !options.some((option) => option.name === choice.name)
      ? [...options, { name: choice.name, label: choice.label, target: choice.target }]
      : options;
  const rows: CloudRunRow[] = [
    ...shown.map((option) => ({
      value: cloudRunValue(option.name),
      label: option.label,
      group: cloudProductLabel(option.target),
    })),
    {
      value: ADD_CLOUD_ENVIRONMENT_VALUE,
      label: "Add a cloud environment",
      group: cloudProductLabel(shown.at(-1)?.target ?? "claude-cloud"),
    },
  ];
  return {
    chosen: choice,
    value: choice === null ? null : cloudRunValue(choice.name),
    rows,
    selectItems: rows.map((row) =>
      row.value === ADD_CLOUD_ENVIRONMENT_VALUE
        ? { value: row.value, label: row.label }
        : { value: row.value, label: `${row.group} · ${row.label}` },
    ),
    addEnvironment,
    takeValue: (value) => {
      if (value === ADD_CLOUD_ENVIRONMENT_VALUE) {
        addEnvironment();
        return true;
      }
      const name = parseCloudRunValue(value);
      const option = shown.find((entry) => entry.name === name);
      if (option === undefined) return false;
      appAtomRegistry.set(choiceAtom(draftId), { ...option, environmentId });
      // Auto balance would move the draft to another machine, where this choice does not hold.
      useComposerDraftStore.getState().setDraftThreadContext(draftId, {
        environmentSelection: "manual",
        loadBalancedEnvironmentId: null,
      });
      return true;
    },
  };
}

/** A started run's state from the server that launched it (the atom stops once it settles). */
function useCloudRunStatus(launch: CloudRunLaunch) {
  const query = useEnvironmentQuery(
    launch.phase === "started" && needsStatusRead(launch)
      ? zmCloudRunStatus({ environmentId: launch.environmentId, input: { runId: launch.runId } })
      : null,
  );
  const known = launch.phase === "started" ? launch.known : undefined;
  return cloudRunStatusLine(launch, query.data ?? known, query.error);
}

function CloudRunTitle(props: { readonly launch: CloudRunLaunch }) {
  return useCloudRunStatus(props.launch).title;
}

function CloudRunDetail(props: { readonly launch: CloudRunLaunch }) {
  return useCloudRunStatus(props.launch).detail;
}

function CloudRunActions(props: { readonly launch: CloudRunLaunch; readonly draftId: DraftId }) {
  const { launch, draftId } = props;
  const line = useCloudRunStatus(launch);
  const codex = launch.target === "codex-cloud";
  const links = [
    line.sessionUrl === null
      ? null
      : { href: line.sessionUrl, label: codex ? "Open task" : "Open session" },
    line.pullRequestUrl === null ? null : { href: line.pullRequestUrl, label: "Pull request" },
  ].filter((link) => link !== null);
  const keptPrompt = launch.phase === "failed" ? launch.prompt : null;
  const putTextBack = () => {
    if (launch.phase !== "failed" || launch.prompt === null) return;
    // The person typed something new meanwhile, so the brief goes above it.
    const drafts = useComposerDraftStore.getState();
    const current = drafts.getComposerDraft(draftId)?.prompt ?? "";
    drafts.setPrompt(draftId, current === "" ? launch.prompt : `${launch.prompt}\n\n${current}`);
    recordLaunch(draftId, { ...launch, prompt: null });
  };
  // The banner spaces its actions for buttons; Message and the links are text and need more.
  return (
    <span className="flex items-center gap-3">
      {keptPrompt === null ? null : (
        <Button size="xs" variant="ghost" onClick={putTextBack}>
          Put the text back
        </Button>
      )}
      {launch.phase === "started" && launch.target === "claude-cloud" ? (
        <ZmCloudRunReplyButton environmentId={launch.environmentId} runId={launch.runId} />
      ) : null}
      {launch.phase === "started" && line.hasDiff ? (
        <ZmCloudRunDiffButton runId={launch.runId} />
      ) : null}
      {links.map((link) => (
        <a
          key={link.label}
          href={link.href}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-xs hover:underline"
        >
          {link.label}
          <ExternalLinkIcon aria-hidden="true" className="size-3" />
        </a>
      ))}
    </span>
  );
}

/**
 * The chat view's part: whether the draft is offered a cloud (so the Run on strip shows
 * with one machine), whether it chose it, and a status line per launch for its notice stack:
 * this session's, then this project's recent runs the server still lists (`repo` is owner/name),
 * which is what a reload brings back.
 */
export function useZmCloudRunComposer(
  environmentId: EnvironmentId | null,
  repo: string | null,
): {
  readonly offered: boolean;
  readonly chosen: boolean;
  readonly bannerItems: ComposerBannerStackItem[];
} {
  const run = useZmCloudRunOn(environmentId);
  const draftId = useRoutedDraftId();
  const launched = useAtomValue(draftId === null ? NO_LAUNCHES : launchesAtom(draftId));
  const hidden = useAtomValue(hiddenRunsAtom);
  const repliesOpen = useZmCloudRunRepliesOpen();
  const diffsOpen = useZmCloudRunDiffsOpen();
  const canLaunch = useAtomValue(
    environmentId === null || draftId === null
      ? CANNOT_LAUNCH
      : zmCloudRunLaunch.permissionAtom(environmentId),
  );
  const recent = useEnvironmentQuery(
    run !== undefined && canLaunch && repo !== null && environmentId !== null
      ? zmCloudRunsRecent({ environmentId, input: { repo } })
      : null,
  );
  const [now] = useState(Date.now);
  const offered = run !== undefined;
  const chosen = run?.chosen != null;
  if (draftId === null) return { offered, chosen, bannerItems: [] };
  const restored =
    environmentId === null
      ? []
      : restoredCloudRunLaunches({
          runs: recent.data?.runs,
          repo,
          environmentId,
          now,
          shown: new Set([
            ...hidden,
            ...launched.flatMap((launch) => (launch.phase === "started" ? [launch.runId] : [])),
          ]),
        });
  const launches = [...restored, ...launched];
  const dismiss = (key: string) => {
    const launch = launches.find((entry) => entry.key === key);
    // A started run is hidden by its id, or the next read of the list would restore it.
    if (launch?.phase === "started") {
      appAtomRegistry.set(hiddenRunsAtom, [...appAtomRegistry.get(hiddenRunsAtom), launch.runId]);
    }
    appAtomRegistry.set(
      launchesAtom(draftId),
      appAtomRegistry.get(launchesAtom(draftId)).filter((entry) => entry.key !== key),
    );
  };
  const bannerItems = launches.map(
    (launch) =>
      ({
        id: `zm-cloud-run:${launch.key}`,
        variant: launch.phase === "failed" ? "error" : "info",
        group: "environment",
        icon: <CloudIcon />,
        title: <CloudRunTitle launch={launch} />,
        // A failed launch says why; a started one only when its server cannot read it.
        ...(launch.phase === "failed"
          ? { description: launch.reason }
          : launch.phase === "started"
            ? { description: <CloudRunDetail launch={launch} /> }
            : {}),
        actions: <CloudRunActions launch={launch} draftId={draftId} />,
        ...(launch.phase === "started" &&
        (repliesOpen.includes(launch.runId) || diffsOpen.includes(launch.runId))
          ? {
              children: (
                <>
                  <ZmCloudRunReplyBox environmentId={launch.environmentId} runId={launch.runId} />
                  <ZmCloudRunDiffBox environmentId={launch.environmentId} runId={launch.runId} />
                </>
              ),
            }
          : {}),
        // While it holds the only copy of the brief, the way out is "Put the text back".
        ...(launch.phase === "failed" && launch.prompt !== null
          ? {}
          : { dismissLabel: "Hide this status", onDismiss: () => dismiss(launch.key) }),
      }) satisfies ComposerBannerStackItem,
  );
  return { offered, chosen, bannerItems };
}

type SendContext = ReturnType<ChatComposerHandle["getSendContext"]>;

/**
 * The composer's send when this draft chose a cloud environment: true when it took the
 * send (started a launch or refused it), so the caller starts no thread.
 */
export function zmSendToCloudRun(input: {
  readonly draftId: DraftId | null;
  readonly thread: { readonly environmentId: EnvironmentId; readonly projectId: string };
  readonly isGitRepo: boolean;
  readonly sendContext: SendContext | undefined;
  /** A preview note sent straight from the preview, outside the composer's own content. */
  readonly hasDirectAnnotation: boolean;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly promptRef: { current: string };
  readonly composerRef: { readonly current: ChatComposerHandle | null };
}): boolean {
  const { draftId, thread, composerDraftTarget, promptRef, composerRef } = input;
  if (draftId === null) return false;
  const choice = chosenFor(appAtomRegistry.get(choiceAtom(draftId)), thread.environmentId);
  if (choice === null) return false;
  const context = input.sendContext;
  if (context === undefined) return true;
  const list = appAtomRegistry.get(
    zmCloudEnvironments({ environmentId: thread.environmentId, input: {} }),
  );
  const listed =
    list._tag !== "Success" ||
    cloudRunOptions(list.value).some((option) => option.name === choice.name);
  const drafts = useComposerDraftStore.getState();
  void sendToCloudRun(
    {
      prompt: promptRef.current,
      projectId: thread.projectId,
      environmentId: thread.environmentId,
      environment: choice,
      listed,
      isGitRepo: input.isGitRepo,
      content: {
        images: context.images.length,
        files:
          context.files.length + (composerRef.current?.hasPendingAttachments() === true ? 1 : 0),
        terminalContexts: filterTerminalContextsWithText(context.terminalContexts).length,
        previewAnnotations: context.previewAnnotations.length + (input.hasDirectAnnotation ? 1 : 0),
        reviewComments: context.reviewComments.length,
        threadContexts: context.threadContexts.length,
        environmentContexts: context.environmentContexts.length,
        replying: Boolean(drafts.getComposerDraft(composerDraftTarget)?.replyTo),
      },
    },
    {
      refuse: (refusal) => toastManager.add(stackedThreadToast({ type: "warning", ...refusal })),
      launch: async (payload) => {
        const result = await runAtomCommand(
          appAtomRegistry,
          zmCloudRunLaunch,
          { environmentId: thread.environmentId, input: payload },
          { label: "zm cloud run launch", reportFailure: false },
        );
        if (result._tag === "Success") return { ok: true, value: result.value };
        const error = squashAtomCommandFailure(result);
        return {
          ok: false,
          message: isAtomCommandInterrupted(result)
            ? "The connection dropped before the server answered, so the run may have started anyway. Look under Automations > Cloud runs before sending again."
            : error instanceof Error
              ? error.message
              : String(error),
        };
      },
      clearPrompt: () => {
        promptRef.current = "";
        useComposerDraftStore.getState().setPrompt(composerDraftTarget, "");
        composerRef.current?.resetCursorState();
      },
      restorePrompt: (prompt) => {
        const current = useComposerDraftStore.getState();
        if ((current.getComposerDraft(composerDraftTarget)?.prompt ?? "") !== "") return false;
        current.setPrompt(composerDraftTarget, prompt);
        return true;
      },
      record: (entry) => recordLaunch(draftId, entry),
      newKey: nextLaunchKey,
    },
  );
  return true;
}

function OptionLabel(props: { readonly label: string }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <CloudIcon aria-hidden="true" className="size-3" />
      <span className="min-w-0 truncate">{props.label}</span>
    </span>
  );
}

function AddLabel() {
  return (
    <span className={ADD_TO_MACHINE_LABEL_CLASS}>
      <PlusIcon aria-hidden="true" className="size-3" />
      <span className="min-w-0 truncate">Add a cloud environment</span>
    </span>
  );
}

/** Shown in a Run on trigger in place of the machine's icon while a cloud environment is chosen. */
export function ZmCloudRunIcon(props: { readonly className: string }) {
  return <CloudIcon aria-hidden="true" className={props.className} />;
}

/**
 * Rows by product, each product once in the order it first comes (a removed environment kept
 * chosen joins its own product's group); the Add row closes the last group.
 */
function groupsOf(rows: ReadonlyArray<CloudRunRow>) {
  const groups: Array<{ readonly label: string; readonly rows: CloudRunRow[] }> = [];
  const add = rows.filter((row) => row.value === ADD_CLOUD_ENVIRONMENT_VALUE);
  for (const row of rows) {
    if (row.value === ADD_CLOUD_ENVIRONMENT_VALUE) continue;
    const group = groups.find((entry) => entry.label === row.group);
    if (group === undefined) groups.push({ label: row.group, rows: [row] });
    else group.rows.push(row);
  }
  groups.at(-1)?.rows.push(...add);
  return groups;
}

/** The cloud groups of the Run on select (the wide composer strip), one per product. */
export function ZmCloudRunSelectGroup(props: { readonly run: ZmCloudRunOn | undefined }) {
  const { run } = props;
  if (run === undefined) return null;
  return groupsOf(run.rows).map((group) => (
    <SelectGroup key={group.label}>
      <SelectGroupLabel>{group.label}</SelectGroupLabel>
      {group.rows.map((row) => (
        <SelectItem key={row.value} value={row.value}>
          {row.value === ADD_CLOUD_ENVIRONMENT_VALUE ? (
            <AddLabel />
          ) : (
            <OptionLabel label={row.label} />
          )}
        </SelectItem>
      ))}
    </SelectGroup>
  ));
}

/** The cloud groups of the run context menu (the narrow strip and the thread panel). */
export function ZmCloudRunMenuGroup(props: { readonly run: ZmCloudRunOn | undefined }) {
  const { run } = props;
  if (run === undefined) return null;
  const groups = groupsOf(run.rows.filter((row) => row.value !== ADD_CLOUD_ENVIRONMENT_VALUE));
  return (
    <>
      <MenuSeparator />
      {groups.map((group) => (
        <MenuGroup key={group.label}>
          <MenuGroupLabel>{group.label}</MenuGroupLabel>
          <MenuRadioGroup value={run.value ?? ""} onValueChange={(value) => run.takeValue(value)}>
            {group.rows.map((row) => (
              <MenuRadioItem key={row.value} value={row.value} closeOnClick>
                <OptionLabel label={row.label} />
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      ))}
      <MenuGroup>
        <MenuItem onClick={run.addEnvironment}>
          <AddLabel />
        </MenuItem>
      </MenuGroup>
    </>
  );
}
