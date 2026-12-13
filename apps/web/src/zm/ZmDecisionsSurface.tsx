import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import {
  accountChip,
  actionBlocked,
  actionGate,
  addressedTo,
  agentDecisionParts,
  answeredByReader,
  isNotChecked,
  releaseKeyLine,
  releaseRoute,
  repeatLine,
  uncheckedLine,
  askForLabel,
  askFromLabel,
  answerRoute,
  answerViaLine,
  submitSelectedAsk,
  canSendBack,
  NEEDS_CONTEXT,
  NOTE_TOO_LONG,
  noteTooLong,
  notOwnerLine,
  refusedKey,
  cardAction,
  signInLine,
  signInProblem,
  refusal,
  signedProblem,
  askAction,
  askDefault,
  askAbout,
  askHeadline,
  isPullRequestAsk,
  lastGood,
  loginOf,
  namesReader,
  notDoneAskIds,
  notDoneCard,
  personMail,
  sharedToTeam,
  pullRequestSubject,
  heldFor,
  refreshNotices,
  workAction,
  SENT_BACK_LABEL,
} from "@t3tools/zm-client/decisions";
import {
  briefAttachments,
  decisionBrief,
  draftCopy,
  draftTargetUrl,
  type ZmShownAttachment,
} from "@t3tools/zm-client/briefs";
import type { PendingOutcome } from "@t3tools/zm-client/pendingAnswers";
import {
  isSecretAsk,
  plainRoute,
  secretHandoff,
  secretTarget,
  type SecretHandoffResult,
} from "@t3tools/zm-client/secretDrop";
import type {
  ZmAgentDecisionList,
  ZmChooseResult,
  ZmDecision,
  ZmDirectoryPerson,
  ZmProblem,
} from "@t3tools/zm-client/schema";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  Bot,
  Check,
  ChevronRight,
  CircleCheck,
  ExternalLink,
  Hand,
  Inbox,
  PanelRightOpen,
  PenLine,
  Share2,
  TriangleAlert,
  Undo2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { ScrollArea } from "~/components/ui/scroll-area";
import { useNowMinuteMs } from "./zmClock";
import { useRelativeTimeState } from "~/hooks/useRelativeTimeState";
import { cn } from "~/lib/utils";
import { useThreadShell } from "~/state/entities";
import { usePreparedConnection } from "~/state/session";
import { useEnvironmentQuery, useEnvironmentQuerySelector } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import type { RightPanelExtension, RightPanelExtensionContentProps } from "./rightPanelExtensions";
import {
  zmAgentDecisions,
  zmApprover,
  zmChoose,
  zmDecide,
  zmDecisions,
  zmInbox,
  zmIssue,
  zmIssueEdit,
  zmMailGotIt,
  zmTeamPost,
  zmUndoDefault,
  zmWorkComment,
  zmWorkRead,
  zmSecretKey,
  zmSecretSend,
} from "./state";
import { ZmCommentOnWork, ZmComposer } from "./ZmComposer";
import { useStartHandAfterPress } from "./hand/handStarts";
import { ZmUnstartedHands } from "./hand/ZmUnstartedHands";
import { ZmCardOutcome } from "./ZmCardOutcome";
import { type CardKind, cardKind, cardState } from "@t3tools/zm-client/cardState";
import { outcomeSentence } from "@t3tools/zm-client/cardOutcome";
import { ZmCardKindBadge } from "./ZmCardKindBadge";
import { ZmDecisionCard } from "./ZmDecisionCard";
import { ZmSecretForm } from "./ZmSecretForm";
import { ZmSignInRow } from "./ZmSignInRow";
import { useAnswerRouting } from "./useAnswerRouting";
import { ZmAttachmentStrip } from "./ZmMedia";
import { ZmWithdrawAsk } from "./ZmWithdrawAsk";
import { firstPendingAskId } from "./zmAlerts.logic";
import { ZmHqBanners } from "./hq/ZmHqBanners";
import { ZmWentWrong } from "./ZmWentWrong";
import { pendingAnswers, usePendingAnswer, usePendingAnswers } from "./zmPendingAnswers";
import {
  askEntry,
  askLane,
  askRowKey,
  choiceForKey,
  groupAsks,
  mailEntry,
  routeAsks,
  routeWork,
  splitDecided,
  triage,
  type TriageEntry,
  type TriageLane,
  type TriageRow,
  workEntry,
} from "./zmDecisions.logic";
import { ZmAccountChip } from "./ZmAccountChip";
import { SkinRankBadge } from "./skinStage/SkinRankStrip";
import { ZmProblemNote } from "./ZmGitHubSignIn";
import { ZmReaderHeader } from "./ZmReaderHeader";
import { openIssueTab } from "./ZmIssueLine";
import { ZmSurfaceStatus } from "./ZmSurfaceStatus";

const LANE_LABELS: Readonly<Record<TriageLane, string>> = {
  decide: "Decide",
  unchecked: "Not checked",
  // Agents' mail to a person is a report (Team chat's Updates), never a lane: people take decisions only.
  mail: "From people",
  work: "Waiting on you",
  phone: "Approve on your phone",
  elsewhere: "Answer elsewhere",
};

/** Answered cards still waiting on the reader: their own step, or a failure they can retry. */
const YOUR_PART = "Approved, needs you";

type Settle = (row: TriageRow, done: string) => void;

/** The fold everything waiting on someone else sits in. */
const OTHERS = "others";

interface ItemContext {
  /** The tab's environment: it lists the item and reads its details. */
  readonly environmentId: EnvironmentId;
  /** Where an owner's answer goes: the device's own environment when its zm decides (zm-khzu). */
  readonly answer: { readonly environmentId: EnvironmentId; readonly label: string };
  /** Which machine answers when the tab doesn't, and the not-owner line, for an ask row. */
  readonly answerLine: string | undefined;
  readonly notOwnerLine: string | undefined;
  /** Absent on the phone page, which has no thread to open an issue tab in. */
  readonly threadRef: ScopedThreadRef | undefined;
  /** zm's approvals page for this row's project, where the phone decides pull requests. */
  readonly approvals: string | undefined;
  readonly showProject: boolean;
  /** The reader's names: who "you" is on a decided card. */
  readonly reader: ReadonlyArray<string>;
  /** The reader's person id, when zm's directory knows it. */
  readonly readerPerson: ReadonlyArray<string> | undefined;
  /** zm's people directory: whose person id a card's machine belongs to. */
  readonly people: ReadonlyArray<ZmDirectoryPerson> | undefined;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly settle: Settle;
  /** An answer is held: close the row and move focus on, as `settle` does. */
  readonly advance: (row: TriageRow) => void;
  /** Undo: the row opens again and takes focus; `onlyIfHere` unless focus has left the list. */
  readonly reopen: (row: TriageRow, onlyIfHere?: boolean) => void;
  /** Opens the account chip's sheet, the one place a sign-in code shows. */
  readonly openSignIn: () => void;
}

const isTyping = (target: EventTarget) =>
  target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement;

/** A card's media dialog is portaled, but React still bubbles its keys to the list. */
const fromPortal = (event: React.KeyboardEvent<HTMLElement>) =>
  !(event.target instanceof Node && event.currentTarget.contains(event.target));

/** `bd:harbor-1` → `harbor-1`, the id an issue tab takes; other work ids have no tab. */
const bdId = (workId: string | undefined) =>
  workId?.startsWith("bd:") ? workId.slice(3) : undefined;

const projectOf = (row: TriageEntry) =>
  row.kind === "ask"
    ? row.group.primary.project_slug
    : row.kind === "mail"
      ? row.mail.project
      : row.decision.project_slug;

export function ZmDecisionsContent(
  props: Omit<RightPanelExtensionContentProps, "threadRef"> & {
    readonly threadRef?: ScopedThreadRef | undefined;
    /** On the Mac-hosted phone page: point to the zm authority's own Decisions page. */
    readonly stablePage?: boolean;
    readonly autoOpen?: boolean;
    readonly requestedAskId?: string | undefined;
  },
) {
  const target = { environmentId: props.environmentId, input: {} };
  const decisionsAtom = props.visible ? zmDecisions(target) : null;
  const inboxAtom = props.visible ? zmInbox(target) : null;
  // A failed poll drops `data` from the query; the last good list stays on screen instead.
  const decisionsQuery = useEnvironmentQuery(decisionsAtom);
  const decisionsLast = useEnvironmentQuerySelector(decisionsAtom, lastGood);
  const decisions = {
    data: decisionsLast?.value ?? null,
    error: decisionsQuery.error,
    refresh: decisionsQuery.refresh,
  };
  const inboxQuery = useEnvironmentQuery(inboxAtom);
  const inboxLast = useEnvironmentQuerySelector(inboxAtom, lastGood);
  const inbox = {
    data: inboxLast?.value ?? null,
    error: inboxQuery.error,
    refresh: inboxQuery.refresh,
  };
  const [showAgentLog, setShowAgentLog] = useState(false);
  // Projects zm turned down as not the owner's (`refusedKey`), and a GitHub login linked here.
  const [refused, setRefused] = useState<ReadonlyArray<string>>([]);
  const [linked, setLinked] = useState<string | null>(null);
  // The account chip's sheet: opened by the chip, or by a card's sign-in row.
  const [signInOpen, setSignInOpen] = useState(false);
  // Set when a card opened it: the sign-in runs for that card's project, at its authority.
  const [signInFor, setSignInFor] = useState<{
    readonly environmentId: EnvironmentId;
    readonly project: string;
  } | null>(null);
  // Where a sign-in code is showing: nothing moves the sign-in elsewhere until it ends.
  const [codeAt, setCodeAt] = useState<{
    readonly environmentId: EnvironmentId;
    readonly project: string;
  } | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  // What the person decided or acked here, kept in place until they leave the surface.
  const [settled, setSettled] = useState<
    ReadonlyMap<string, { readonly entry: TriageEntry; readonly done: string }>
  >(new Map());
  const [wasVisible, setWasVisible] = useState(props.visible);
  if (wasVisible !== props.visible) {
    setWasVisible(props.visible);
    if (!props.visible) {
      setSettled(new Map());
      setExpanded(null);
      setCodeAt(null);
    }
  }
  // The store is the window's; an answer held from another environment's list isn't this one's.
  const everyPending = usePendingAnswers();
  const pending = everyPending.filter((entry) => entry.environmentId === props.environmentId);
  // An answer sent while this list is showing stays settled in its slot, like one decided before
  // the hold; it outlives the store's entry, which a newer read drops.
  const adopt = props.visible
    ? pending.filter(
        (entry) =>
          entry.state.kind === "done" &&
          entry.snapshot.row !== undefined &&
          !settled.has(entry.snapshot.row.key),
      )
    : [];
  if (adopt.length > 0) {
    setSettled((map) => {
      const next = new Map(map);
      for (const entry of adopt) {
        if (entry.state.kind === "done" && entry.snapshot.row) {
          next.set(entry.snapshot.row.key, { entry: entry.snapshot.row, done: entry.state.line });
        }
      }
      return next;
    });
  }
  const readAt = decisionsQuery.error === null ? decisionsQuery.dataUpdatedAt : 0;
  const readData = decisions.data;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the held-answer store what zm lists as open now
  useEffect(() => {
    if (readAt === 0 || readData === null) return;
    pendingAnswers.read(props.environmentId, readAt, readData.decisions);
  }, [props.environmentId, readAt, readData]);
  // Decided asks too: a reminder that one is approved but not done is shown from its record.
  const asksById = new Map<string, ZmDecision>(
    (decisions.data?.decisions ?? []).flatMap((entry) =>
      entry.ask ? [[entry.ask.id, entry] as const] : [],
    ),
  );
  const listRef = useRef<HTMLDivElement>(null);
  const agentLog = useEnvironmentQuery(
    props.visible && showAgentLog ? zmAgentDecisions(target) : null,
  );

  // An answered ask waits on the agent that asked, not on the person.
  const routedAsks = routeAsks(
    (decisions.data?.decisions ?? []).filter((entry) => entry.ask?.status === "open"),
    decisions.data?.reader ?? [],
    {
      machine: decisions.data?.machine,
      person: decisions.data?.readerPerson,
      people: decisions.data?.people,
    },
  );
  const yoursAndEveryones = [...routedAsks.mine, ...routedAsks.everyone];
  const minute = useNowMinuteMs();
  // Answered cards by whose turn: the reader's own step or a retry is theirs, work in flight folds.
  const decided = splitDecided(
    decisions.data?.decisions ?? [],
    decisions.data?.reader ?? [],
    decisions.data?.readerPerson,
    minute,
  );
  const requested = props.requestedAskId;
  const asks = groupAsks(yoursAndEveryones, requested);
  // Asks for another person fold under their name, and asks held for an outside party in that
  // party's box: neither waits on the reader, though any owner can still answer the first kind.
  const foldedBoxes = [
    ...routedAsks.others.map((box) => ({
      kind: "person" as const,
      key: `for:${box.name}`,
      title: box.name,
      github: box.github,
      entries: box.entries,
    })),
    ...routedAsks.held.map((box) => ({ kind: "party" as const, ...box })),
  ].map((box) => ({ ...box, groups: groupAsks(box.entries, requested) }));
  const askProjects = [
    ...new Set(
      [...asks, ...foldedBoxes.flatMap((box) => box.groups)].flatMap(
        (group) => group.primary.project_slug ?? [],
      ),
    ),
  ].toSorted();
  // The owner read also names the linked GitHub login, so a list with no asks reads one project.
  const ownerProjects =
    askProjects.length > 0
      ? askProjects
      : [...new Set((decisions.data?.decisions ?? []).flatMap((entry) => entry.project_slug ?? []))]
          .toSorted()
          .slice(0, 1);
  // Folded boxes opened by a decision link, by box id.
  const [openBoxes, setOpenBoxes] = useState<ReadonlySet<string>>(new Set());
  const boxOf = (askId: string) => foldedBoxes.find((box) => askRowKey(box.groups, askId))?.key;
  const {
    owners,
    listing,
    ownersAt,
    routeOf,
    refresh: refreshOwners,
  } = useAnswerRouting({
    environmentId: props.environmentId,
    projects: ownerProjects,
    visible: props.visible,
    refused,
  });
  const [focused, setFocused] = useState<string>();
  const focusId =
    requested ?? (props.autoOpen && readData && !focused ? firstPendingAskId(readData) : undefined);
  if (props.visible && focusId && focused === undefined) {
    const everyGroup = [...asks, ...foldedBoxes.flatMap((box) => box.groups)];
    const key = asksById.get(focusId)?.ask?.decision
      ? `ask:${focusId}`
      : askRowKey(everyGroup, focusId);
    if (key !== undefined) {
      setFocused(key);
      setExpanded(key);
      const box = boxOf(focusId);
      if (box !== undefined) setOpenBoxes((open) => new Set(open).add(OTHERS).add(box));
    }
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus to the requested row
  useEffect(() => {
    if (focused === undefined) return;
    if (!requested && document.activeElement?.closest("input, textarea, [contenteditable]")) return;
    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-zm-row="${CSS.escape(focused)}"]`,
    );
    row?.scrollIntoView({ block: "nearest" });
    row?.focus();
  }, [focused, requested]);
  const toggleBox = (box: string, open: boolean) =>
    setOpenBoxes((boxes) => {
      const next = new Set(boxes);
      if (open) next.add(box);
      else next.delete(box);
      return next;
    });
  const ownerOf = (project: string | undefined) =>
    owners.data?.projects.find((status) => status.project === project);
  const actionOf = (group: (typeof asks)[number]) => {
    const route = routeOf(group.primary.project_slug);
    return askAction(group.primary.ask!, route?.owner, {
      refused: route?.refused ?? false,
      linked,
    });
  };
  const signInProject = asks.find((group) => actionOf(group).kind === "sign-in")?.primary
    .project_slug;
  // Where the chip's sign-in runs, and so where it reads Z3's key: the same environment.
  const signInAt =
    codeAt?.environmentId ??
    signInFor?.environmentId ??
    routeOf(signInProject ?? ownerProjects[0])?.via.environmentId ??
    props.environmentId;
  const key = useEnvironmentQuery(
    props.visible ? zmApprover({ environmentId: signInAt, input: {} }) : null,
  );
  if (decisions.data === null) {
    return (
      <ZmSurfaceStatus
        icon={Inbox}
        title="Could not reach zm"
        error={decisions.error}
        onRetry={decisions.refresh}
      />
    );
  }
  if (props.requestedAskId && !asksById.has(props.requestedAskId)) {
    return (
      <Notice retry={decisions.refresh} retrying={decisionsQuery.isPending}>
        This decision is unavailable on this machine.
      </Notice>
    );
  }
  const { stale, inboxMissing } = refreshNotices({
    decisionsFailed: decisions.error !== null,
    inboxFailed: inbox.error !== null,
    inboxLoaded: inbox.data !== null,
  });
  const retrying = decisionsQuery.isPending || inboxQuery.isPending;
  const retry = () => {
    if (decisions.error !== null) decisions.refresh();
    if (inbox.error !== null) inbox.refresh();
  };
  const needsSignIn = asks.find((group) => actionOf(group).kind === "sign-in");
  // Read where the key is read, so the chip never mixes two environments' accounts.
  const github =
    linked ?? ownersAt(signInAt).data?.projects.find((status) => status.github)?.github ?? null;
  const chip = accountChip({
    approver: key.data === null && key.error === null ? undefined : key.data,
    approverError: key.error,
    github,
  });
  // A key replaced behind Z3's back is taken back by signing in where it was bound.
  const alarmProject = chip.kind === "replaced" ? chip.project : undefined;
  const chipProject =
    codeAt?.project ??
    signInFor?.project ??
    alarmProject ??
    needsSignIn?.primary.project_slug ??
    ownerProjects[0];
  // The sign-in unmounted with its code (the key went to reading): nothing holds it now.
  if (codeAt && (chip.kind === "reading" || chip.kind === "unread")) setCodeAt(null);
  // An item with an open ask shows as that ask's card, not twice.
  const asked = new Set(
    [...yoursAndEveryones, ...foldedBoxes.flatMap((box) => box.entries)].flatMap(
      (entry) => entry.ask?.subject?.work ?? [],
    ),
  );
  const work = routeWork(
    decisions.data.decisions.filter((entry) => entry.work && !asked.has(entry.work.id)),
    decisions.data.reader ?? [],
  );
  const listed = new Set(
    [...asks, ...foldedBoxes.flatMap((box) => box.groups)].map((group) => group.primary.ask!.id),
  );
  const heldRows = pending.flatMap((entry) =>
    (entry.state.kind === "held" || entry.state.kind === "sending") &&
    entry.snapshot.row &&
    !listed.has(entry.id)
      ? [entry.snapshot.row]
      : [],
  );
  const busy = new Set(
    pending.flatMap((entry) =>
      entry.state.kind === "held" || entry.state.kind === "sending" ? [entry.id] : [],
    ),
  );
  const isBusy = (row: TriageRow) =>
    row.kind === "ask" &&
    [row.group.primary, ...row.group.duplicates].some((entry) => busy.has(entry.ask!.id));
  const triaged = triage(
    [
      ...heldRows,
      ...asks.map((group) => askEntry(group, actionOf(group))),
      ...personMail(inbox.data?.mail ?? []).map(mailEntry),
    ],
    // An answer given inside another person's fold shows its done line there; it never moves
    // into Needs you.
    new Map(
      [...settled].filter(
        ([, { entry }]) =>
          entry.kind !== "work" &&
          !(
            entry.kind === "ask" &&
            entry.group.primary.owner_name &&
            !namesReader(
              entry.group.primary,
              decisions.data?.reader ?? [],
              decisions.data?.readerPerson,
            )
          ),
      ),
    ),
  );
  // Asks that name nobody reach every owner: they keep their own section after the named ones.
  const forEveryone = (row: TriageRow) => row.kind === "ask" && !row.group.primary.owner_name;
  const yourRows = triaged.filter((row) => !forEveryone(row));
  const everyoneRows = triaged.filter(forEveryone);
  const rows = [...yourRows, ...everyoneRows];
  const todoRows: ReadonlyArray<TriageRow> = work.mine.map((entry) => {
    const row = workEntry(entry);
    const done = settled.get(row.key)?.done;
    return { ...row, lane: "work", ...(done ? { done } : {}) };
  });
  const showProject = new Set(rows.map(projectOf)).size > 1;

  const focusRow = (key: string) =>
    listRef.current?.querySelector<HTMLElement>(`[data-zm-row="${CSS.escape(key)}"]`)?.focus();

  const advance = (row: TriageRow) => {
    const index = rows.findIndex((entry) => entry.key === row.key);
    const open = (entry: TriageRow) => !entry.done && !isBusy(entry);
    const next = rows.slice(index + 1).find(open) ?? rows.slice(0, index).findLast(open);
    setExpanded((key) => (key === row.key ? null : key));
    if (next && index !== -1) focusRow(next.key);
  };

  const settle: Settle = (row, done) => {
    setSettled((map) => new Map(map).set(row.key, { entry: row, done }));
    advance(row);
    if (row.kind === "mail") inbox.refresh();
    else decisions.refresh();
  };

  const reopen = (row: TriageRow, onlyIfHere = false) => {
    // A send that failed later never pulls focus from wherever the person went since.
    const active = document.activeElement;
    if (onlyIfHere && active !== document.body && !listRef.current?.contains(active)) return;
    setExpanded(row.key);
    focusRow(row.key);
  };
  // One polite announcement for the newest hold: the row's own text changes silently.
  const announced = pending.findLast((entry) => entry.state.kind === "held");

  const context = (row: TriageRow): ItemContext => {
    const project = projectOf(row);
    const route = row.kind === "ask" ? routeOf(project) : undefined;
    const via = route?.via ?? listing;
    return {
      environmentId: props.environmentId,
      answer: { environmentId: via.environmentId, label: via.label },
      answerLine: row.kind === "ask" ? answerViaLine(listing, via, project) : undefined,
      notOwnerLine:
        row.kind === "ask" && row.action.kind === "not-owner"
          ? notOwnerLine(via, route?.owner, project)
          : undefined,
      threadRef: props.threadRef,
      approvals: ownerOf(projectOf(row))?.approvals,
      showProject,
      reader: decisions.data?.reader ?? [],
      readerPerson: decisions.data?.readerPerson,
      people: decisions.data?.people,
      expanded: expanded === row.key,
      onToggle: () => setExpanded((open) => (open === row.key ? null : row.key)),
      settle,
      advance,
      reopen,
      openSignIn: () => {
        if (!codeAt) setSignInFor(project ? { environmentId: via.environmentId, project } : null);
        setSignInOpen(true);
      },
    };
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (fromPortal(event) || isTyping(event.target)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const item = (event.target as HTMLElement).closest<HTMLElement>("[data-zm-item]");
    if (event.key === "Escape" && expanded !== null) {
      event.preventDefault();
      const open = expanded;
      setExpanded(null);
      focusRow(open);
      return;
    }
    if (event.key === "o") {
      const row = [...rows, ...todoRows].find((entry) => entry.key === item?.dataset.zmItem);
      const id =
        row?.kind === "ask"
          ? bdId(row.group.primary.ask!.subject?.work)
          : row?.kind === "work"
            ? bdId(row.decision.work!.id)
            : undefined;
      if (!id || !props.threadRef) return;
      event.preventDefault();
      openIssueTab(props.threadRef, id);
      return;
    }
    const down = event.key === "ArrowDown" || event.key === "j";
    const up = event.key === "ArrowUp" || event.key === "k";
    if (!down && !up) return;
    const all = [
      ...event.currentTarget.querySelectorAll<HTMLElement>("[data-zm-row]:not(:disabled)"),
    ];
    if (all.length === 0) return;
    const current = item?.querySelector<HTMLElement>("[data-zm-row]");
    const index = current ? all.indexOf(current) : -1;
    const next = down
      ? all[index === -1 ? 0 : Math.min(index + 1, all.length - 1)]
      : all[Math.max(index - 1, 0)];
    event.preventDefault();
    next?.focus();
  };

  const renderLanes = (list: ReadonlyArray<TriageRow>) =>
    lanes(list).map(([lane, laneRows]) => (
      <section key={lane} aria-label={LANE_LABELS[lane]} className="flex flex-col">
        <LaneHeader label={LANE_LABELS[lane]} count={laneRows.filter((row) => !row.done).length} />
        <ul className="flex flex-col">{laneRows.map(renderItem)}</ul>
      </section>
    ));
  const answerVia = (project: string | undefined) => {
    const via = routeOf(project)?.via ?? listing;
    return { environmentId: via.environmentId, label: via.label };
  };
  if (props.requestedAskId) {
    const target = asksById.get(props.requestedAskId);
    if (target?.ask?.decision) {
      return (
        <ScrollArea className="min-h-0 flex-1">
          <div ref={listRef}>
            <Decided
              decisions={[target]}
              reader={decisions.data.reader ?? []}
              readerPerson={decisions.data.readerPerson}
              log={NO_AGENT_LOG}
              error={null}
              showProject={showProject}
              answerVia={answerVia}
              onRefresh={decisions.refresh}
              unfolded
            />
          </div>
        </ScrollArea>
      );
    }
    if (target?.ask?.status !== "open") {
      return (
        <Nothing>
          {target?.ask?.status === "withdrawn"
            ? "This decision was withdrawn."
            : "This decision is no longer open."}
        </Nothing>
      );
    }
  }
  const boxFor = (person: string) => foldedBoxes.find((box) => box.key === `for:${person}`);
  const workFor = (person: string) => work.others.find(([name]) => name === person)?.[1];
  const loginFor = (person: string) => {
    const box = boxFor(person);
    return (
      (box?.kind === "person" ? box.github : undefined) ??
      loginOf(decisions.data?.people, { owner_name: person })
    );
  };
  const people = [
    ...new Set([
      ...foldedBoxes.flatMap((box) => (box.kind === "person" ? [box.title] : [])),
      ...work.others.map(([name]) => name),
    ]),
  ].sort((a, b) => a.localeCompare(b));

  const renderItem = (row: TriageRow) => {
    const ctx = context(row);
    switch (row.kind) {
      case "ask":
        return (
          <AskItem
            key={row.key}
            row={row}
            ctx={ctx}
            onRefused={(environmentId, project) =>
              setRefused((list) => [...list, refusedKey(environmentId, project)])
            }
            onRefresh={decisions.refresh}
          />
        );
      case "mail":
        return <MailItem key={row.key} row={row} ctx={ctx} asks={asksById} />;
      case "work":
        return <WorkItem key={row.key} row={row} ctx={ctx} />;
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ScrollArea className="min-h-0 flex-1">
        <div ref={listRef} className="flex flex-col gap-3 p-2" onKeyDown={onKeyDown}>
          <p role="status" className="sr-only">
            {announced ? `Sending ${announced.label} in 5 seconds, Undo` : ""}
          </p>
          {props.stablePage ? (
            <StableDecisionsPage
              url={owners.data?.projects.find((status) => status.approvals)?.approvals}
            />
          ) : null}
          <ZmReaderHeader
            reader={decisions.data.reader ?? []}
            github={github}
            machine={decisions.data.machine}
          />
          {stale ? (
            <Notice retry={retry} retrying={retrying}>
              {stale}
            </Notice>
          ) : null}
          <ZmUnstartedHands
            decisions={[...decided.waiting, ...decided.rest]}
            via={(project) => (routeOf(project)?.via ?? listing).environmentId}
          >
            {(entries) => (
              <section aria-label="Your agent hasn't started" className="flex flex-col">
                <LaneHeader label="Your agent hasn't started" count={entries.length} />
                <Decided
                  decisions={entries}
                  reader={decisions.data?.reader ?? []}
                  readerPerson={decisions.data?.readerPerson}
                  log={NO_AGENT_LOG}
                  error={null}
                  showProject={showProject}
                  answerVia={answerVia}
                  onRefresh={decisions.refresh}
                  unfolded
                />
              </section>
            )}
          </ZmUnstartedHands>
          {rows.length === 0 && decided.yours.length === 0 && !inboxMissing ? (
            <Nothing>No decisions are waiting on you.</Nothing>
          ) : null}
          {yourRows.length > 0 || decided.yours.length > 0 ? (
            <SectionHeader
              label="Needs you"
              count={yourRows.filter((row) => !row.done).length + decided.yours.length}
            />
          ) : null}
          {renderLanes(yourRows)}
          {decided.yours.length > 0 ? (
            <section aria-label={YOUR_PART} className="flex flex-col">
              <LaneHeader label={YOUR_PART} count={decided.yours.length} />
              <Decided
                decisions={decided.yours}
                reader={decisions.data.reader ?? []}
                readerPerson={decisions.data.readerPerson}
                log={NO_AGENT_LOG}
                error={null}
                showProject={showProject}
                answerVia={answerVia}
                onRefresh={decisions.refresh}
                turn={{
                  expanded,
                  onToggle: (key) => setExpanded((open) => (open === key ? null : key)),
                }}
              />
            </section>
          ) : null}
          {inboxMissing ? (
            <section aria-label={LANE_LABELS.mail}>
              <Notice retry={inbox.refresh} retrying={inboxQuery.isPending}>
                Messages for you could not load.
              </Notice>
            </section>
          ) : null}
          {/* Work labelled for the reader with no ask is a to-do, not a decision: it stays out of
            the list and the badge, folded here. */}
          {todoRows.length > 0 ? (
            <Folded
              label="Your to-dos (not decisions)"
              count={todoRows.filter((row) => !row.done).length}
              open={openBoxes.has("todo")}
              onOpenChange={(open) => toggleBox("todo", open)}
            >
              <ul className="flex flex-col">{todoRows.map(renderItem)}</ul>
            </Folded>
          ) : null}
          {everyoneRows.length > 0 ? (
            <>
              <SectionHeader
                label="For all owners"
                count={everyoneRows.filter((row) => !row.done).length}
              />
              {renderLanes(everyoneRows)}
            </>
          ) : null}
          {/* Whatever waits on someone else (another person, an outside party, work running on
            the reader's answer) folds here, outside the counts and alerts, until it is their turn. */}
          {people.length > 0 ||
          foldedBoxes.some((box) => box.kind === "party") ||
          decided.waiting.length > 0 ? (
            <Folded
              label="Waiting on others"
              open={openBoxes.has(OTHERS)}
              onOpenChange={(open) => toggleBox(OTHERS, open)}
            >
              <div className="flex flex-col gap-1 ps-2">
                {/* Each other person's asks and work (any owner can still answer them). */}
                {people.map((person) => (
                  <Folded
                    key={person}
                    label={`For ${person}`}
                    login={loginFor(person)}
                    count={(boxFor(person)?.groups.length ?? 0) + (workFor(person)?.length ?? 0)}
                    open={openBoxes.has(`for:${person}`)}
                    onOpenChange={(open) => toggleBox(`for:${person}`, open)}
                  >
                    <ul className="flex flex-col">
                      {boxFor(person)?.groups.map((group) => {
                        const action = actionOf(group);
                        return renderItem({
                          ...askEntry(group, action),
                          lane: askLane(group, action),
                        });
                      })}
                      {workFor(person)?.map((entry) =>
                        renderItem({ ...workEntry(entry), lane: "work" }),
                      )}
                    </ul>
                  </Folded>
                ))}
                {foldedBoxes
                  .filter((box) => box.kind === "party")
                  .map((box) => (
                    <Folded
                      key={box.key}
                      label={`Waiting on ${box.title}`}
                      count={box.groups.length}
                      open={openBoxes.has(box.key)}
                      onOpenChange={(open) => toggleBox(box.key, open)}
                    >
                      <ul className="flex flex-col">
                        {box.groups.map((group) => {
                          const action = actionOf(group);
                          return renderItem({
                            ...askEntry(group, action),
                            lane: askLane(group, action),
                          });
                        })}
                      </ul>
                    </Folded>
                  ))}
                {decided.waiting.length > 0 ? (
                  <Folded
                    label="Approved, in progress"
                    count={decided.waiting.length}
                    open={openBoxes.has("in-progress")}
                    onOpenChange={(open) => toggleBox("in-progress", open)}
                  >
                    <Decided
                      decisions={decided.waiting}
                      reader={decisions.data.reader ?? []}
                      readerPerson={decisions.data.readerPerson}
                      log={NO_AGENT_LOG}
                      error={null}
                      showProject={showProject}
                      answerVia={answerVia}
                      onRefresh={decisions.refresh}
                    />
                  </Folded>
                ) : null}
              </div>
            </Folded>
          ) : null}
          <Folded label="Decided" open={showAgentLog} onOpenChange={setShowAgentLog}>
            <Decided
              decisions={decided.rest}
              reader={decisions.data.reader ?? []}
              readerPerson={decisions.data.readerPerson}
              log={agentLog.data}
              error={agentLog.error}
              showProject={showProject}
              answerVia={answerVia}
              onRefresh={decisions.refresh}
            />
          </Folded>
        </div>
      </ScrollArea>
      <footer className="flex shrink-0 items-center justify-end gap-2 border-t px-2 py-1.5">
        <SkinRankBadge />
        <ZmAccountChip
          environmentId={signInAt}
          project={chipProject}
          chip={chip}
          suggestion={ownersAt(signInAt).data?.localGithub}
          open={signInOpen}
          onOpenChange={(open) => {
            setSignInOpen(open);
            if (!open) setSignInFor(null);
          }}
          waiting={codeAt !== null}
          onWaiting={(waiting) =>
            setCodeAt(
              waiting && chipProject ? { environmentId: signInAt, project: chipProject } : null,
            )
          }
          onSignedIn={(signedIn) => {
            setLinked(signedIn);
            setRefused([]);
            refreshOwners();
            key.refresh();
          }}
          onRetry={key.refresh}
        />
      </footer>
    </div>
  );
}

const lanes = (rows: ReadonlyArray<TriageRow>) => {
  const groups: Array<[TriageLane, TriageRow[]]> = [];
  for (const row of rows) {
    const last = groups.at(-1);
    if (last?.[0] === row.lane) last[1].push(row);
    else groups.push([row.lane, [row]]);
  }
  return groups;
};

/** Whom the list below is for: the reader, or every owner. */
function SectionHeader(props: { label: string; count: number }) {
  return (
    <h2 className="flex items-baseline gap-2 px-1 font-semibold text-sm">
      {props.label}
      <span className="font-normal text-muted-foreground text-xs tabular-nums">{props.count}</span>
    </h2>
  );
}

function LaneHeader(props: { label: string; count: number }) {
  return (
    <h3 className="flex h-6 items-baseline gap-2 px-1.5 font-medium text-muted-foreground text-xs">
      {props.label}
      <span className="tabular-nums">{props.count}</span>
    </h3>
  );
}

/** A section that stays one line until opened: for what nobody needs to act on now. */
function Folded(props: {
  label: string;
  /** A person's GitHub login, muted beside the label. */
  login?: string | undefined;
  count?: number | undefined;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: React.ReactNode;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = props.open ?? localOpen;
  const setOpen = props.onOpenChange ?? setLocalOpen;
  return (
    <section aria-label={props.label} className="flex flex-col gap-1">
      <Button
        size="xs"
        variant="ghost"
        aria-expanded={open}
        className="self-start"
        onClick={() => setOpen(!open)}
      >
        <ChevronRight className={cn("transition-transform", open && "rotate-90")} />
        {props.label}
        {props.login ? <span className="text-muted-foreground/70">@{props.login}</span> : null}
        {props.count === undefined ? null : <span className="tabular-nums">{props.count}</span>}
      </Button>
      {open ? props.children : null}
    </section>
  );
}

function Age(props: { at: string | undefined }) {
  const relative = useRelativeTimeState(props.at ?? null);
  return relative.status === "relative" ? relative.value : null;
}

/**
 * One dense line that opens in place: priority, title, project when the list spans several,
 * age, or what the person did with it once settled.
 */
function ItemRow(props: {
  row: TriageRow;
  ctx: ItemContext;
  priority?: number | undefined;
  title: React.ReactNode;
  extra?: string | undefined;
  /** The owner an ask names when that is not the reader. */
  owner?: string | undefined;
  at: string | undefined;
  /** Who does the work after a yes; shown on open asks only. */
  kind?: CardKind | undefined;
  /** An answer held or on its way ("Sending: Ship it"): the row waits like a settled one. */
  status?: string | undefined;
}) {
  const { row, ctx } = props;
  const done = row.done !== undefined;
  const waiting = done || props.status !== undefined;
  return (
    <button
      type="button"
      data-zm-row={row.key}
      aria-expanded={waiting ? undefined : ctx.expanded}
      // A held row keeps focus (its Undo sits beside it); only a settled one leaves the tab order.
      disabled={done}
      aria-disabled={waiting || undefined}
      className={cn(
        "flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 text-left outline-none hover:bg-accent/60 focus-visible:bg-accent/60 aria-disabled:cursor-default aria-disabled:hover:bg-transparent",
        ctx.expanded && "bg-accent/40",
      )}
      onClick={waiting ? undefined : ctx.onToggle}
    >
      {done ? (
        <Check className="size-3.5 w-5 shrink-0 text-success" />
      ) : props.priority === undefined ? (
        <span className="w-5 shrink-0" />
      ) : (
        <span
          className={cn(
            "w-5 shrink-0 text-xs tabular-nums",
            props.priority <= 1 ? "font-medium text-warning" : "text-muted-foreground",
          )}
        >
          P{props.priority}
        </span>
      )}
      <span
        className={cn(
          "flex min-w-0 flex-1 items-baseline gap-2 truncate text-sm",
          waiting && "text-muted-foreground",
        )}
      >
        {props.title}
      </span>
      {props.kind && !waiting ? <ZmCardKindBadge kind={props.kind} /> : null}
      {props.owner ? (
        <Badge variant="outline" size="sm">
          {props.owner}
        </Badge>
      ) : null}
      {props.extra ? (
        <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{props.extra}</span>
      ) : null}
      {ctx.showProject && projectOf(row) ? (
        <span className="max-w-20 shrink-0 truncate text-muted-foreground text-xs">
          {projectOf(row)}
        </span>
      ) : null}
      <span className="shrink-0 text-right text-muted-foreground text-xs tabular-nums">
        {done ? row.done : (props.status ?? <Age at={props.at} />)}
      </span>
    </button>
  );
}

function Detail(props: { children: React.ReactNode }) {
  return <div className="flex flex-col gap-2 pt-1 pr-1.5 pb-3 pl-8">{props.children}</div>;
}

function Meta(props: { items: ReadonlyArray<string | undefined> }) {
  const items = props.items.filter(Boolean);
  return items.length > 0 ? (
    <p className="text-muted-foreground text-xs">{items.join(" · ")}</p>
  ) : null;
}

/** Actions under an open item; a composer that opens takes the full width. */
function Actions(props: { children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start gap-1 *:has-[textarea]:basis-full">
      {props.children}
    </div>
  );
}

function OpenInTab(props: { ctx: ItemContext; id: string | undefined }) {
  const { id } = props;
  const { threadRef } = props.ctx;
  if (!id || !threadRef) return null;
  return (
    <div>
      <Button size="xs" variant="ghost" onClick={() => openIssueTab(threadRef, id)}>
        <PanelRightOpen />
        Open {id}
      </Button>
    </div>
  );
}

/** The ask's work item carries more: attachments the card lacks and the asker's notes since. */
function ItemBrief(props: {
  ctx: ItemContext;
  id: string;
  attachments: ReadonlyArray<ZmShownAttachment>;
  notes: number;
}) {
  const { threadRef } = props.ctx;
  const count = props.attachments.length;
  const parts = [
    count > 0 && `${count} attachment${count === 1 ? "" : "s"}`,
    props.notes > 0 && `${props.notes} note${props.notes === 1 ? "" : "s"} since asking`,
  ].filter(Boolean);
  return (
    <div className="flex flex-col gap-1.5 border-l-2 pl-2">
      <p className="text-muted-foreground text-xs">
        On {props.id}: {parts.join(", ")}
      </p>
      {count > 0 ? (
        <ZmAttachmentStrip
          environmentId={props.ctx.environmentId}
          issueId={props.id}
          attachments={props.attachments}
          size="thumb"
        />
      ) : null}
      {threadRef ? (
        <div>
          <Button size="xs" variant="outline" onClick={() => openIssueTab(threadRef, props.id)}>
            <PanelRightOpen />
            Open item
          </Button>
        </div>
      ) : null}
    </div>
  );
}

const failureText = (failure: unknown) =>
  failure instanceof Error
    ? failure.message
    : typeof failure === "object" && failure !== null && "message" in failure
      ? String(failure.message)
      : String(failure);

/** A held row's Undo: when the send starts under focus, focus goes to the row, not the page. */
function keepFocusOnRow(button: HTMLButtonElement | null) {
  const rowButton = button?.parentElement?.querySelector<HTMLElement>("[data-zm-row]");
  return () => {
    if (button && document.activeElement === button) rowButton?.focus();
  };
}

function AskItem(props: {
  row: TriageRow & { kind: "ask" };
  ctx: ItemContext;
  onRefused: (environmentId: EnvironmentId, project: string) => void;
  onRefresh: () => void;
}) {
  const { row, ctx } = props;
  const decision = row.group.primary;
  const ask = decision.ask!;
  const card = ask.card;
  const workId = ask.subject?.work || undefined;
  const issueId = bdId(workId);
  const project = decision.project_slug;
  const thread = useThreadShell(
    decision.thread_id
      ? scopeThreadRef(ctx.environmentId, ThreadId.make(decision.thread_id))
      : null,
  );
  const navigate = useNavigate();
  const isDraft = ask.topic === "draft";
  const draft = useEnvironmentQuery(
    ctx.expanded && isDraft && workId && project
      ? zmWorkRead({ environmentId: ctx.environmentId, input: { id: workId, project } })
      : null,
  );
  const copy = draftCopy(draft.data?.body);
  const targetUrl = draftTargetUrl(copy?.target);
  const draftReady = !isDraft || (draft.isSuccess && !draft.isPending && copy !== null);
  // Longer context and images live on the linked item; read it only while the card is open.
  const item = useEnvironmentQuery(
    ctx.expanded && issueId
      ? zmIssue({ environmentId: ctx.environmentId, input: { id: issueId } })
      : null,
  );
  const brief = item.data ? decisionBrief(ask, item.data, item.dataUpdatedAt) : null;
  const [shownAt] = useState(Date.now);
  const attachments = issueId ? briefAttachments(ask, shownAt) : [];
  const choose = useAtomCommand(zmChoose, { label: "decide ask", reportFailure: false });
  const decide = useAtomCommand(zmDecide, { label: "decide ask signed", reportFailure: false });
  // A failure's cause carries the request; its value is Redacted, and still never reported.
  const sendSecretDrop = useAtomCommand(zmSecretSend, {
    label: "send secret",
    reportFailure: false,
    reportDefect: false,
  });
  const startHandAfterPress = useStartHandAfterPress();
  const via = ctx.answer.environmentId;
  const allowed = useAtomValue(zmChoose.permissionAtom(via));
  // The card's action: what its `on` choice runs, and where; and how it is answered here.
  const action = cardAction(ask);
  // A secret card's action choice goes only with the value its form hands on (`secretHandoff`).
  const secretCard = isSecretAsk(ask);
  const secret = secretTarget(ask);
  const isSecretChoice = (choice: string) =>
    secretCard && choice.trim().toLowerCase() === action?.on.trim().toLowerCase();
  const gate = actionGate(ask, ctx.reader, { person: ctx.readerPerson, people: ctx.people });
  // Set when a choice can't go until Z3's key is signed in: zm said it takes a signed answer, or
  // Z3's key at this authority no longer answers.
  const [mustSign, setMustSign] = useState<string | null>(null);
  // A card zm's judge could not check is held: its only answer is Z3's signed release.
  const notChecked = isNotChecked(ask);
  // Every answer routes by Z3's key at the ask's authority: signed when it is active there.
  const approver = useEnvironmentQuery(
    ctx.expanded ? zmApprover({ environmentId: via, input: {} }) : null,
  );
  const keyRead = approver.data !== null || approver.error !== null;
  const keyUnread = approver.data === null && approver.error !== null;
  const [sending, setSending] = useState<string | null>(null);
  // Released here: the button stays gone until the next read shows the card as sent.
  const [released, setReleased] = useState(false);
  // The undo of an applied default, or a note too long to send; an answer's problems are held below.
  const [problem, setProblem] = useState<ZmProblem | null>(null);
  const pending = usePendingAnswer(ctx.environmentId, ask.id);
  const waiting = pending?.state.kind === "held" || pending?.state.kind === "sending";
  const failed = pending?.state.kind === "failed" ? pending.state.problem : undefined;
  const done = row.done ?? (pending?.state.kind === "done" ? pending.state.line : undefined);
  // Off by default: a held ask is the reader's answer unless its contact said this.
  const [asContact, setAsContact] = useState(false);
  // What the person typed in "Answer in my words": a choice they pick while it is non-empty goes
  // with it, so "B, but only for staging" is one answer.
  const [note, setNote] = useState("");
  const held = heldFor(ask);
  // A held ask already says whose it is; it waits on its party, not on an owner.
  const addressed = held ? undefined : addressedTo(decision, ctx.reader, ctx.readerPerson);
  const canDecide =
    allowed &&
    gate?.kind !== "theirs" &&
    row.action.kind === "decide" &&
    done === undefined &&
    !waiting &&
    draftReady &&
    !notChecked;
  const canRelease = allowed && notChecked && done === undefined && !waiting && !!project;
  const sealConnection = usePreparedConnection(secretCard ? via : null);
  // The socket the value's RPC frame travels on; the server refuses it off loopback anyway.
  const sealPlain = sealConnection._tag === "None" || plainRoute(sealConnection.value.socketUrl);
  const secretKeys = useEnvironmentQuery(
    ctx.expanded && secret && project && canDecide
      ? zmSecretKey({ environmentId: via, input: { project, machine: secret.machine } })
      : null,
  );
  const releaseAt =
    canRelease && project && keyRead
      ? releaseRoute(ask, project, approver.data ?? undefined)
      : undefined;
  const undoDefault = useAtomCommand(zmUndoDefault, {
    label: "undo default",
    reportFailure: false,
  });
  const fallback = done === undefined ? askDefault(ask) : undefined;

  const unreachable: ZmChooseResult = {
    _tag: "refused",
    problem: {
      message: `Mezze can't reach ${ctx.answer.label} right now. Try again in a minute.`,
      action: "retry",
    },
  };

  const undo = async () => {
    if (!canDecide || sending !== null || !project) return;
    setSending("undo");
    setProblem(null);
    const result = await undoDefault({ environmentId: via, input: { id: ask.id, project } });
    const outcome = result._tag === "Success" ? result.value : unreachable;
    setSending(null);
    if (outcome._tag === "refused") {
      if (refusal(outcome.problem) === "not-owner" && project) props.onRefused(via, project);
      else setProblem(outcome.problem);
      return;
    }
    props.onRefresh();
  };

  // Sends a held card on to the people it is for, as it is: a signed answer that decides nothing.
  const release = async () => {
    if (!canRelease || released || sending !== null || releaseAt?.kind !== "decide") return;
    setSending("release");
    setProblem(null);
    const result = await decide({ environmentId: via, input: releaseAt.input });
    setSending(null);
    // Released, it is an ordinary card the reader may answer at once: read it again. Release
    // stays off until that read lands.
    if (result._tag === "Success") {
      setReleased(true);
      props.onRefresh();
      return;
    }
    approver.refresh();
    setProblem(signedProblem(failureText(squashAtomCommandFailure(result))));
  };

  // The owner's choose, or Z3's signed decide for a choice that runs something (zm SPEC 16).
  const answerOne = async (
    entry: ZmDecision,
    choice: string,
    text?: string,
    confirm?: string,
  ): Promise<ZmChooseResult> => {
    if (!entry.ask || !entry.project_slug) return unreachable;
    const as = asContact && heldFor(entry.ask) ? ("contact" as const) : undefined;
    const route = answerRoute(
      entry.ask,
      { project: entry.project_slug, decision: choice, text, as, confirm },
      approver.data ?? undefined,
    );
    if (route.kind === "sign-in") {
      return { _tag: "refused", problem: signInProblem(signInLine(route.machine, route.reason)) };
    }
    if (route.kind === "decide") {
      const signed = await decide({ environmentId: via, input: route.input });
      if (signed._tag === "Success") {
        startHandAfterPress(via, entry, choice);
        return { _tag: "decided", decision: signed.value.decision };
      }
      // A key zm no longer takes shows as ended or missing on the next look.
      approver.refresh();
      return {
        _tag: "refused",
        problem: signedProblem(failureText(squashAtomCommandFailure(signed))),
      };
    }
    const result = await choose({ environmentId: via, input: route.input });
    return result._tag === "Success" ? result.value : unreachable;
  };

  const send = (choice: string, text?: string, confirm?: string): Promise<PendingOutcome> =>
    submitSelectedAsk(
      row.group,
      (entry) => answerOne(entry, choice, text, confirm),
      (key) =>
        key === NEEDS_CONTEXT
          ? SENT_BACK_LABEL
          : card?.choices.find((entry) => entry.key === key)?.label,
    );

  // Refusals known before sending come first: an answer that can't go is never held.
  const answer = async (
    choice: string,
    text?: string,
    confirm?: string,
    handoff?: () => Promise<SecretHandoffResult>,
  ) => {
    if (!canDecide || sending !== null || !project) return false;
    if (handoff !== undefined && !isSecretChoice(choice)) return false;
    if (text && noteTooLong(text)) {
      setProblem({ message: NOTE_TOO_LONG });
      return false;
    }
    if (handoff === undefined && actionBlocked(gate, choice, confirm)) return false;
    // While Z3's key is still being read nothing goes, so a signed answer never falls to the owner path.
    if (!keyRead) return false;
    // Z3 couldn't read its key: the action's choice waits (its row says so) rather than go unsigned.
    if (keyUnread && choice === gate?.on) return false;
    if (
      answerRoute(ask, { project, decision: choice }, approver.data ?? undefined).kind === "sign-in"
    ) {
      setMustSign(choice);
      approver.refresh();
      return false;
    }
    const label =
      choice === "other"
        ? "your answer"
        : choice === NEEDS_CONTEXT
          ? "your request for more context"
          : (card?.choices.find((entry) => entry.key === choice)?.label ?? choice.toUpperCase());
    const holding = pendingAnswers.hold(ask, {
      project,
      environmentId: ctx.environmentId,
      label:
        text && choice !== "other" && choice !== NEEDS_CONTEXT ? `${label}, with your note` : label,
      text,
      snapshot: { choice, row },
      commit: handoff
        ? async (): Promise<PendingOutcome> => {
            const handed = await handoff();
            if (!handed.ok) return { kind: "failed", problem: handed.problem };
            return send(choice, text ? `${text}\n\n${handed.note}` : handed.note, confirm);
          }
        : () => send(choice, text, confirm),
    });
    if (!holding) return false;
    setProblem(null);
    setNote("");
    ctx.advance(row);
    return true;
  };

  const undoHold = () => {
    if (!pending) return;
    let back: { readonly text?: string } | undefined;
    flushSync(() => {
      back = pendingAnswers.undo(ctx.environmentId, pending.id);
      if (back?.text) setNote(back.text);
    });
    if (back) ctx.reopen(row);
  };

  // A refusal this row acts on itself, as when it sent at once: once, then the entry goes. Every
  // render, since the send may have finished while this row was unmounted. The closing
  // question's own holds (no row) show their refusals there.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- acts on a send that ended in the held-answer store, outside React
  useEffect(() => {
    if (!pending?.snapshot.row || pendingAnswers.get(ctx.environmentId, pending.id) !== pending)
      return;
    if (pending.state.kind !== "failed") return;
    const kind = refusal(pending.state.problem);
    if (kind === "show") return;
    pendingAnswers.dismiss(ctx.environmentId, pending.id);
    if (kind === "not-owner") {
      if (project) props.onRefused(via, project);
      return;
    }
    // Takes a signed answer: the sign-in row under that choice says what to do.
    // oxlint-disable-next-line react/set-state-in-effect -- the refusal arrived through the store, not an event here
    setMustSign(pending.snapshot.choice);
    approver.refresh();
    ctx.reopen(row, true);
  });

  // A choice Z3 can't sign yet: no button, the sign-in row instead. The action's choice is locked
  // with no row while the key is still being read, so a tap never falls to the owner path.
  const withNote = canDecide && note.trim() !== "";
  const pick = (key: string) => void answer(key, withNote ? note.trim() : undefined);
  const runAction = (key: string, confirm: string | undefined) =>
    void answer(key, withNote ? note.trim() : undefined, confirm);
  const sendSecretValue = (
    value: string,
    key: { readonly fingerprint: string; readonly trustFirst: boolean },
  ) => {
    if (!secret || !project || sealPlain) return Promise.resolve(false);
    const handoff = secretHandoff(value, secret.machine, async (redacted) => {
      const result = await sendSecretDrop({
        environmentId: via,
        input: {
          project,
          machine: secret.machine,
          label: secret.label,
          ...key,
          value: redacted,
        },
      });
      if (result._tag !== "Success")
        return { failure: failureText(squashAtomCommandFailure(result)) };
      if (result.value._tag === "refused") secretKeys.refresh();
      return result.value;
    });
    return answer(secret.on, withNote ? note.trim() : undefined, undefined, handoff);
  };

  // An unread key holds the action's choice first: it must never go unsigned.
  const actionKey = gate?.kind === "run" ? gate.on : action?.on;
  const lockedKey = keyUnread && actionKey ? actionKey : (mustSign ?? actionKey);
  const lockedRoute =
    canDecide && lockedKey && project && keyRead
      ? answerRoute(ask, { project, decision: lockedKey }, approver.data ?? undefined)
      : undefined;
  const locked =
    !canDecide || !lockedKey || !project
      ? undefined
      : !keyRead
        ? { key: lockedKey, row: undefined }
        : keyUnread && lockedKey === actionKey
          ? {
              key: lockedKey,
              row: { machine: action?.machine || undefined, reason: "none" as const },
            }
          : lockedRoute?.kind === "sign-in"
            ? { key: lockedKey, row: lockedRoute }
            : mustSign && lockedRoute?.kind !== "decide"
              ? {
                  key: mustSign,
                  row: {
                    machine: mustSign === actionKey ? action?.machine || undefined : undefined,
                    reason: "none" as const,
                  },
                }
              : undefined;

  return (
    <li
      data-zm-item={row.key}
      onKeyDown={(event) => {
        if (!ctx.expanded || !card || !canDecide) return;
        const choice = choiceForKey(
          {
            key: event.key,
            modified: event.metaKey || event.ctrlKey || event.altKey,
            typing: isTyping(event.target),
            fromInside: !fromPortal(event),
          },
          card.choices,
        );
        // The action's choice goes only through its own button (and typed word on a risk card).
        if (!choice || choice.key === gate?.on) return;
        event.preventDefault();
        pick(choice.key);
      }}
    >
      <div className="flex min-w-0 items-center gap-1">
        <ItemRow
          row={done === row.done ? row : { ...row, ...(done ? { done } : {}) }}
          ctx={ctx}
          priority={decision.priority}
          title={askHeadline(ask)}
          owner={addressed}
          kind={card && !isPullRequestAsk(ask) ? cardKind(card) : undefined}
          extra={
            row.group.duplicates.length > 0
              ? `×${row.group.duplicates.length + 1}`
              : held && decision.owner_name !== undefined
                ? `${decision.owner_name}'s`
                : pullRequestSubject(ask)
          }
          at={ask.created}
          status={waiting && pending ? `Sending: ${pending.label}` : undefined}
        />
        {pending?.state.kind === "held" ? (
          <Button
            ref={keepFocusOnRow}
            size="xs"
            variant="ghost"
            className="shrink-0"
            aria-label={`Undo ${pending.label}`}
            onClick={undoHold}
          >
            <Undo2 />
            Undo
          </Button>
        ) : null}
      </div>
      {failed && refusal(failed) === "show" && done === undefined ? (
        <div className="pt-1 pb-2 pl-8">
          <ZmProblemNote problem={failed}>
            <Button
              size="xs"
              variant="ghost"
              className="self-start"
              onClick={() => {
                if (failed.action === "retry") {
                  pendingAnswers.retry(ctx.environmentId, pending!.id);
                  return;
                }
                pendingAnswers.dismiss(ctx.environmentId, pending!.id);
                if (failed.action === "refresh") props.onRefresh();
              }}
            >
              {failed.action === "retry"
                ? "Try again"
                : failed.action === "refresh"
                  ? "Refresh"
                  : "Dismiss"}
            </Button>
          </ZmProblemNote>
        </div>
      ) : null}
      {attachments.length > 0 && issueId ? (
        <div className="pt-1 pb-2 pl-8">
          <ZmAttachmentStrip
            environmentId={ctx.environmentId}
            issueId={issueId}
            attachments={attachments}
            size="thumb"
            whenVisible
          />
        </div>
      ) : null}
      {ctx.expanded && !waiting ? (
        <Detail>
          {uncheckedLine(ask) ? (
            <div className="flex flex-col gap-1.5">
              <p className="font-medium text-sm">{uncheckedLine(ask)}</p>
              {released && notChecked ? (
                <p className="text-muted-foreground text-xs">Released. Loading the card…</p>
              ) : canRelease && releaseAt?.kind === "decide" ? (
                <Button
                  size="xs"
                  variant="outline"
                  className="self-start"
                  disabled={sending !== null}
                  onClick={() => void release()}
                >
                  <Check />
                  Release
                </Button>
              ) : canRelease && releaseAt?.kind === "sign-in" && project ? (
                <ZmSignInRow
                  host={ctx.answer.label}
                  machine={undefined}
                  line={releaseKeyLine}
                  reason={releaseAt.reason}
                  readError={approver.data === null ? approver.error : null}
                  onCheck={() => approver.refresh()}
                  onSignIn={ctx.openSignIn}
                />
              ) : null}
            </div>
          ) : null}
          {repeatLine(ask) ? (
            <p className="text-muted-foreground text-xs">{repeatLine(ask)}</p>
          ) : null}
          {fallback ? (
            <div className="flex flex-col gap-1.5">
              <p className="font-medium text-sm">{fallback.line}</p>
              {fallback.kind === "applied" &&
              canDecide &&
              // A risk action's choice is kept only through its own button, with the word typed.
              !actionBlocked(gate, fallback.recommend, undefined) ? (
                <div className="flex flex-wrap gap-1">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={sending !== null}
                    onClick={() => void undo()}
                  >
                    <Undo2 />
                    Undo
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={sending !== null}
                    onClick={() => void answer(fallback.recommend)}
                  >
                    <Check />
                    Keep it
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
          {isDraft ? (
            <section className="flex flex-col gap-3" aria-label="Draft to send">
              {copy && draft.isSuccess ? (
                <>
                  <p className="font-medium text-sm">{draft.data?.title}</p>
                  {copy.target ? (
                    <p className="break-all whitespace-pre-wrap text-sm">
                      To:{" "}
                      {targetUrl ? (
                        <a
                          className="underline"
                          href={targetUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {copy.target}
                        </a>
                      ) : (
                        copy.target
                      )}
                    </p>
                  ) : null}
                  <pre className="whitespace-pre-wrap break-words font-sans text-sm">
                    {copy.body}
                  </pre>
                </>
              ) : (
                <p className="text-sm">
                  {draft.isPending
                    ? "Loading the draft…"
                    : "The draft could not be loaded. Refresh it before approving."}
                </p>
              )}
              {!draftReady && !draft.isPending ? (
                <Button size="xs" variant="outline" onClick={draft.refresh}>
                  Refresh draft
                </Button>
              ) : null}
            </section>
          ) : null}
          {card ? (
            <ZmDecisionCard
              {...askAbout(ask)}
              kind={isPullRequestAsk(ask) ? undefined : cardKind(card)}
              onOpenThread={
                thread
                  ? () =>
                      void navigate({
                        to: "/$environmentId/$threadId",
                        params: {
                          environmentId: ctx.environmentId,
                          threadId: ThreadId.make(decision.thread_id!),
                        },
                      })
                  : undefined
              }
              question={card.question}
              context={card.context}
              background={card.background}
              searched={card.searched}
              choices={card.choices}
              recommend={card.recommend}
              action={card.action}
              actionText={ask.action_text}
              outcome={
                <ZmCardOutcome
                  key={ask.id}
                  ask={ask}
                  reader={{ names: ctx.reader, person: ctx.readerPerson }}
                  pending={pending ? { label: pending.label, state: pending.state } : undefined}
                  project={project}
                  via={ctx.answer}
                  onRecorded={props.onRefresh}
                />
              }
              actionBar={gate}
              onRun={canDecide ? runAction : undefined}
              secretForm={
                !secretCard ? undefined : secret ? (
                  <ZmSecretForm
                    target={secret}
                    sealer={ctx.answer.label}
                    plainRoute={sealPlain}
                    keys={secretKeys.data ?? undefined}
                    keysError={
                      secretKeys.data === null ? (secretKeys.error ?? undefined) : undefined
                    }
                    onCheckAgain={secretKeys.refresh}
                    onSend={canDecide && locked?.key !== secret.on ? sendSecretValue : undefined}
                    sending={sending !== null}
                  />
                ) : (
                  <p className="text-sm">
                    This card doesn't name a machine and a label Mezze can send a secret to, so
                    nothing can be sent from it. Ask the asker to file it again.
                  </p>
                )
              }
              locked={locked?.key}
              lockedRow={
                locked?.row && project ? (
                  <ZmSignInRow
                    host={ctx.answer.label}
                    machine={locked.row.machine}
                    reason={locked.row.reason}
                    readError={approver.data === null ? approver.error : null}
                    onCheck={() => {
                      setMustSign(null);
                      approver.refresh();
                    }}
                    onSignIn={ctx.openSignIn}
                  />
                ) : undefined
              }
              recommendWhy={card.why}
              afterPress={card.after_press}
              verify={card.verify}
              onChoose={canDecide ? pick : undefined}
              sending={sending !== null}
              withNote={withNote}
            />
          ) : ask.body ? (
            <p className="whitespace-pre-wrap text-sm">{ask.body}</p>
          ) : null}
          {addressed && canDecide ? (
            <p className="text-muted-foreground text-xs">
              Asked of {addressed}. Any owner of {project ?? "this project"} can answer it.
            </p>
          ) : null}
          {held ? (
            <div className="flex flex-col gap-1.5">
              <p className="text-sm">
                For {ask.for?.contact || "the contact"} at {held.title}
              </p>
              {canDecide ? (
                <label className="flex items-center gap-2 text-muted-foreground text-xs">
                  <Checkbox
                    checked={asContact}
                    disabled={sending !== null}
                    onCheckedChange={(checked) => setAsContact(checked === true)}
                  />
                  {ask.for?.contact || "The contact"} said this, not me
                </label>
              ) : null}
            </div>
          ) : null}
          {brief && issueId ? (
            <ItemBrief ctx={ctx} id={issueId} attachments={brief.attachments} notes={brief.notes} />
          ) : null}
          <Meta
            items={[
              project,
              workId,
              held ? undefined : askForLabel(decision),
              askFromLabel(ask) ?? ask.asked_by,
              thread?.title === askAbout(ask).about ? undefined : thread?.title,
              row.group.duplicates.length > 0
                ? `asked ${row.group.duplicates.length + 1} times`
                : undefined,
            ]}
          />
          {row.lane === "phone" ? (
            <p className="text-muted-foreground text-xs">
              Answer on your phone: approve or decline {pullRequestSubject(ask)} in zm there. Its
              signed receipt is what lets this commit merge.
            </p>
          ) : row.action.kind === "elsewhere" ? (
            <p className="text-muted-foreground text-xs">{row.action.reason}</p>
          ) : row.action.kind === "sign-in" && done === undefined ? (
            <ZmSignInRow
              host={ctx.answer.label}
              machine={undefined}
              reason="none"
              line={() =>
                `zm doesn't know this Mezze is you yet. Sign in with GitHub to answer ${project ?? "this project"}'s cards here.`
              }
              readError={null}
              onCheck={props.onRefresh}
              onSignIn={ctx.openSignIn}
            />
          ) : null}
          {isPullRequestAsk(ask) && ctx.approvals ? (
            <Button
              size="xs"
              variant="outline"
              className="self-start"
              render={<a href={ctx.approvals} target="_blank" rel="noreferrer noopener" />}
            >
              <ExternalLink />
              Open Decisions page
            </Button>
          ) : null}
          {ctx.notOwnerLine ? (
            <p className="text-muted-foreground text-xs">{ctx.notOwnerLine}</p>
          ) : ctx.answerLine && canDecide ? (
            <p className="text-muted-foreground text-xs">{ctx.answerLine}</p>
          ) : null}
          {problem ? (
            <ZmProblemNote problem={problem}>
              {problem.action === "refresh" ? (
                <Button size="xs" variant="ghost" className="self-start" onClick={props.onRefresh}>
                  Refresh
                </Button>
              ) : problem.action === "retry" && (canDecide || canRelease) ? (
                <Button
                  size="xs"
                  variant="ghost"
                  className="self-start"
                  disabled={sending !== null}
                  onClick={() => void (canRelease ? release() : undo())}
                >
                  Try again
                </Button>
              ) : null}
            </ZmProblemNote>
          ) : null}
          <Actions>
            {canDecide ? (
              <div>
                <ZmComposer
                  openLabel="Answer in my words"
                  openIcon={PenLine}
                  placeholder="Your answer"
                  submitLabel="Decide"
                  onSubmit={(text) => answer("other", text)}
                  value={note}
                  onChange={setNote}
                  {...(canSendBack(ask)
                    ? {
                        secondary: {
                          label: "Need more context",
                          placeholder: "What context is missing?",
                          onSubmit: (text: string) => answer(NEEDS_CONTEXT, text),
                        },
                      }
                    : {})}
                  {...(card
                    ? {
                        hint: "Pick a choice to send it with this note, or send to answer in your own words",
                      }
                    : {})}
                />
              </div>
            ) : null}
            {workId ? (
              <div>
                <ZmCommentOnWork workId={workId} environmentId={ctx.environmentId} />
              </div>
            ) : null}
            {brief ? null : <OpenInTab ctx={ctx} id={issueId} />}
            {done === undefined ? (
              <div>
                <ZmWithdrawAsk
                  environmentId={ctx.environmentId}
                  asks={[decision, ...row.group.duplicates]}
                  onWithdrawn={(line) => ctx.settle(row, line)}
                  onRefresh={props.onRefresh}
                />
              </div>
            ) : null}
          </Actions>
        </Detail>
      ) : null}
    </li>
  );
}

function MailItem(props: {
  row: TriageRow & { kind: "mail" };
  ctx: ItemContext;
  asks: ReadonlyMap<string, ZmDecision>;
}) {
  const { row, ctx } = props;
  const { mail } = row;
  const notDone = notDoneAskIds(mail.body).flatMap((id) => {
    const entry = props.asks.get(id);
    return entry?.ask ? [notDoneCard(entry.ask, entry.turn)] : [];
  });
  const gotIt = useAtomCommand(zmMailGotIt, "mark read");
  const share = useAtomCommand(zmTeamPost, "share to Team chat");
  const allowed = useAtomValue(zmMailGotIt.permissionAtom(ctx.environmentId));
  const [busy, setBusy] = useState(false);
  const [shared, setShared] = useState(false);
  const canAct = allowed && row.done === undefined;
  // A person's note to the reader is read only by the reader's own Got it; zm refuses an ack of it.
  const doGotIt = async () => {
    if (!canAct || busy) return;
    setBusy(true);
    const result = await gotIt({ environmentId: ctx.environmentId, input: { id: mail.id } });
    setBusy(false);
    if (result._tag === "Success") ctx.settle(row, "Got it");
  };
  // Sharing is the reader's own post to the project's Team chat; the item stays theirs.
  const doShare = async () => {
    if (!canAct || busy || shared || !mail.project) return;
    setBusy(true);
    const result = await share({
      environmentId: ctx.environmentId,
      input: { project: mail.project, body: sharedToTeam(mail) },
    });
    setBusy(false);
    if (result._tag === "Success") setShared(true);
  };
  return (
    <li
      data-zm-item={row.key}
      onKeyDown={(event) => {
        if (event.key !== "e" || isTyping(event.target)) return;
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        event.preventDefault();
        void doGotIt();
      }}
    >
      <ItemRow
        row={row}
        ctx={ctx}
        title={
          notDone.length > 0 ? (
            <>
              <span className="shrink-0 font-medium">
                {notDone.some((card) => card.open) ? "Approved, not done" : "Done now"}
              </span>
              <span className="min-w-0 truncate text-muted-foreground">
                {notDone[0]!.headline}
                {notDone.length > 1 ? ` and ${notDone.length - 1} more` : ""}
              </span>
            </>
          ) : (
            <>
              <span className="max-w-32 shrink-0 truncate font-medium">{mail.from}</span>
              <span className="min-w-0 truncate text-muted-foreground">
                {mail.body.split("\n").find((line) => line.trim()) ?? ""}
              </span>
            </>
          )
        }
        at={mail.created}
      />
      {ctx.expanded ? (
        <Detail>
          {notDone.length > 0 ? (
            <>
              {notDone.map((card) => (
                <div key={card.id} className="flex flex-col gap-1 text-sm">
                  {notDone.length > 1 ? <p className="font-medium">{card.headline}</p> : null}
                  <p>{card.status}</p>
                  {card.turn ? <p className="font-medium">{card.turn}</p> : null}
                  {card.onIt ? <p className="text-muted-foreground">{card.onIt}</p> : null}
                  {card.chose ? <p className="text-muted-foreground">{card.chose}</p> : null}
                </div>
              ))}
              <details className="text-muted-foreground text-xs">
                <summary className="cursor-pointer select-none">Details</summary>
                {notDone.flatMap((card) =>
                  card.details.map((line) => (
                    <p key={`${card.id}:${line}`} className="mt-1 break-words">
                      {line}
                    </p>
                  )),
                )}
                <p className="mt-1 whitespace-pre-wrap break-words">{mail.body}</p>
              </details>
            </>
          ) : (
            <>
              <p className="whitespace-pre-wrap text-sm">{mail.body}</p>
              <Meta items={[mail.from, mail.kind, mail.ref]} />
            </>
          )}
          {canAct ? (
            <Actions>
              <Button size="xs" variant="outline" disabled={busy} onClick={() => void doGotIt()}>
                <Check />
                Got it
              </Button>
              {mail.project ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy || shared}
                  onClick={() => void doShare()}
                >
                  <Share2 />
                  {shared ? "Shared to Team chat" : "Share to Team chat"}
                </Button>
              ) : null}
            </Actions>
          ) : null}
        </Detail>
      ) : null}
    </li>
  );
}

const STEP_INSTRUCTION = "Only you can do this. Mark it done when it's finished.";
const DECIDE_INSTRUCTION = "Nobody has written options for this yet. Write what you decide.";

function WorkItem(props: { row: TriageRow & { kind: "work" }; ctx: ItemContext }) {
  const { row, ctx } = props;
  const work = row.decision.work!;
  const id = bdId(work.id);
  // The list carries a preview of the body; the open item reads the whole record.
  const detail = useEnvironmentQuery(
    ctx.expanded && id ? zmIssue({ environmentId: ctx.environmentId, input: { id } }) : null,
  );
  const edit = useAtomCommand(zmIssueEdit, "update work item");
  const comment = useAtomCommand(zmWorkComment, "comment on work");
  const allowed = useAtomValue(zmIssueEdit.permissionAtom(ctx.environmentId));
  const [busy, setBusy] = useState(false);
  const body = detail.data?.issue.description ?? work.body;
  const action = workAction(work, ctx.reader);
  const canAct = allowed && id !== undefined && row.done === undefined;
  const run = async (done: string, step: () => Promise<boolean>) => {
    if (!canAct || busy) return false;
    setBusy(true);
    const ok = await step();
    setBusy(false);
    if (ok) ctx.settle(row, done);
    return ok;
  };
  const handBack = (extra: ReadonlyArray<string> = []) =>
    edit({
      environmentId: ctx.environmentId,
      input: {
        action: "update",
        id: id!,
        removeLabels: [...action.handBack],
        ...(extra.length > 0 ? { addLabels: [...extra] } : {}),
      },
    }).then((result) => result._tag === "Success");
  const who = ctx.reader[0] ?? "the owner";
  return (
    <li data-zm-item={row.key}>
      <ItemRow
        row={row}
        ctx={ctx}
        priority={row.decision.priority}
        title={work.title}
        at={work.updated}
      />
      {ctx.expanded ? (
        <Detail>
          <ZmDecisionCard
            context={body}
            instruction={action.kind === "step" ? STEP_INSTRUCTION : DECIDE_INSTRUCTION}
          />
          <Meta items={[row.decision.project_slug, work.id]} />
          <Actions>
            {canAct && action.kind === "step" ? (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void run("Done", () =>
                    edit({
                      environmentId: ctx.environmentId,
                      input: {
                        action: "close",
                        id: id!,
                        reason: `Done: ${who} marked it done in Mezze.`,
                      },
                    }).then((result) => result._tag === "Success"),
                  )
                }
              >
                <CircleCheck />
                Done
              </Button>
            ) : null}
            {canAct && action.kind === "decide" ? (
              <div>
                <ZmComposer
                  openLabel="Decide in my words"
                  openIcon={PenLine}
                  placeholder="What you decide, and why"
                  submitLabel="Decide"
                  onSubmit={(text) =>
                    run("Decided", async () => {
                      const posted = await comment({
                        environmentId: ctx.environmentId,
                        input: {
                          workId: work.id,
                          body: `OWNER DECISION (${who}, in Mezze): ${text}`,
                        },
                      });
                      return posted._tag === "Success" && (await handBack(["ruled"]));
                    })
                  }
                />
              </div>
            ) : null}
            {canAct && action.handBack.length > 0 ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => void run("Given to agents", () => handBack())}
              >
                <Undo2 />
                Not mine: give to an agent
              </Button>
            ) : null}
            <div>
              <ZmCommentOnWork workId={work.id} environmentId={ctx.environmentId} />
            </div>
            <OpenInTab ctx={ctx} id={id} />
          </Actions>
        </Detail>
      ) : null}
    </li>
  );
}

type DecidedEntry =
  | {
      readonly kind: "ask";
      readonly key: string;
      readonly at: string;
      readonly decision: ZmDecision;
    }
  | {
      readonly kind: "agent";
      readonly key: string;
      readonly at: string;
      readonly entry: ZmAgentDecisionList["decisions"][number];
    };

const DECIDED_LIMIT = 25;
/** The surface's one open row, shared with the rows above so only one card is open. */
interface DecidedTurn {
  readonly expanded: string | null;
  readonly onToggle: (key: string) => void;
}

/** For an unfolded list of the reader's own asks, which shows no agents' calls. */
const NO_AGENT_LOG: ZmAgentDecisionList = { decisions: [] };

/** What was decided, newest first: people's answers and agents' calls, on the same card. */
function Decided(props: {
  decisions: ReadonlyArray<ZmDecision>;
  reader: ReadonlyArray<string>;
  readerPerson: ReadonlyArray<string> | undefined;
  log: ZmAgentDecisionList | null;
  error: string | null;
  showProject: boolean;
  /** Where an answer about the ask's project goes. */
  answerVia: (project: string | undefined) => ItemContext["answer"];
  onRefresh: () => void;
  /** Rows start unfolded (the reader's own steps, whose buttons must show). */
  unfolded?: boolean;
  /** Cards on the reader's turn: they open one at a time with the rows above, and say why. */
  turn?: DecidedTurn | undefined;
}) {
  const entries: Array<DecidedEntry> = [
    ...props.decisions.flatMap((decision): DecidedEntry[] =>
      decision.ask?.decision
        ? [
            {
              kind: "ask",
              key: `ask:${decision.ask.id}`,
              at: decision.ask.decision.time,
              decision,
            },
          ]
        : [],
    ),
    ...(props.log?.decisions ?? []).map((entry): DecidedEntry => ({
      kind: "agent",
      key: `agent:${entry.issue_id}:${entry.created_at}`,
      at: entry.created_at,
      entry,
    })),
  ];
  const shown = entries
    .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, DECIDED_LIMIT);
  return (
    <div className="flex flex-col">
      {shown.length === 0 ? (
        <Nothing>
          {props.log === null ? (props.error ?? "Loading…") : "Nothing decided yet."}
        </Nothing>
      ) : null}
      <ul className="flex flex-col">
        {shown.map((entry) => (
          <DecidedItem
            key={entry.key}
            item={entry}
            reader={props.reader}
            readerPerson={props.readerPerson}
            showProject={props.showProject}
            answerVia={props.answerVia}
            onRefresh={props.onRefresh}
            unfolded={props.unfolded}
            turn={props.turn}
          />
        ))}
      </ul>
      {props.log === null && shown.length > 0 ? (
        <Nothing>{props.error ?? "Loading agents' decisions…"}</Nothing>
      ) : null}
    </div>
  );
}

function DecidedItem(props: {
  item: DecidedEntry;
  reader: ReadonlyArray<string>;
  readerPerson: ReadonlyArray<string> | undefined;
  showProject: boolean;
  answerVia: (project: string | undefined) => ItemContext["answer"];
  onRefresh: () => void;
  unfolded?: boolean | undefined;
  turn?: DecidedTurn | undefined;
}) {
  const [ownOpen, setOwnOpen] = useState(props.unfolded ?? false);
  const { item, turn } = props;
  const open = turn ? turn.expanded === item.key : ownOpen;
  const toggle = turn ? () => turn.onToggle(item.key) : () => setOwnOpen(!ownOpen);
  const agent = item.kind === "agent";
  const ask = item.kind === "ask" ? item.decision.ask! : undefined;
  const answer = ask?.decision;
  const card = ask?.card;
  const title =
    item.kind === "agent" ? (item.entry.title ?? item.entry.issue_id) : askHeadline(ask!);
  const project = item.kind === "agent" ? item.entry.project : item.decision.project_slug;
  const by = agent
    ? "An agent chose"
    : ask && !answeredByReader(ask, props.reader, props.readerPerson)
      ? `${answer?.approver ?? "Someone else"} chose`
      : "You chose";
  const parts = item.kind === "agent" ? agentDecisionParts(item.entry.text) : undefined;
  const state =
    turn && ask ? cardState(ask, { names: props.reader, person: props.readerPerson }) : undefined;
  const failed = state?.kind === "didNotHappen";
  const Icon = agent ? Bot : turn ? (failed ? TriangleAlert : Hand) : Check;
  const why = state && ask ? outcomeSentence(state, () => undefined, ask) : null;
  return (
    <li data-zm-item={turn ? item.key : undefined}>
      <button
        type="button"
        aria-expanded={open}
        data-zm-decided=""
        data-zm-row={turn || props.unfolded ? item.key : undefined}
        className={cn(
          "flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 text-left outline-none hover:bg-accent/60 focus-visible:bg-accent/60",
          open && "bg-accent/40",
        )}
        onClick={toggle}
      >
        <Icon
          className={cn(
            "size-3.5 w-5 shrink-0",
            turn ? (failed ? "text-warning" : "text-foreground") : "text-muted-foreground",
          )}
        />
        <span className="min-w-0 flex-1 truncate text-sm">{title}</span>
        {state ? (
          <Badge variant={failed ? "warning" : "outline"} size="sm">
            {failed ? "Didn't run" : "Your step"}
          </Badge>
        ) : null}
        {props.showProject && project ? (
          <span className="max-w-20 shrink-0 truncate text-muted-foreground text-xs">
            {project}
          </span>
        ) : null}
        <span className="shrink-0 text-right text-muted-foreground text-xs tabular-nums">
          <Age at={item.at} />
        </span>
      </button>
      {why && !open ? (
        <p className="truncate pb-1 pl-8 text-muted-foreground text-xs">{why}</p>
      ) : null}
      {open ? (
        <Detail>
          {item.kind === "agent" ? (
            <ZmDecisionCard chosen={{ text: parts!.choice, by }} why={parts!.why} />
          ) : (
            <ZmDecisionCard
              {...(ask ? askAbout(ask) : {})}
              question={card?.question}
              context={card?.context ?? (card ? undefined : ask?.body)}
              choices={card?.choices}
              recommend={card?.recommend}
              action={card?.action}
              outcome={
                ask ? (
                  <ZmCardOutcome
                    key={ask.id}
                    ask={ask}
                    reader={{ names: props.reader, person: props.readerPerson }}
                    project={project}
                    via={props.answerVia(project)}
                    onRecorded={props.onRefresh}
                  />
                ) : null
              }
              chosen={{
                key: answer!.decision,
                by,
                ...((answer!.text ?? (card ? undefined : answer!.answer))
                  ? { text: answer!.text ?? answer!.answer! }
                  : {}),
              }}
            />
          )}
          <Meta
            items={
              item.kind === "agent"
                ? [project, item.entry.issue_id, item.entry.author]
                : [project, ask!.subject?.work, answer!.approver]
            }
          />
        </Detail>
      ) : null}
    </li>
  );
}

function Notice(props: { children: React.ReactNode; retry: () => void; retrying: boolean }) {
  return (
    <div
      role="status"
      className="flex items-center justify-between gap-2 px-1.5 text-muted-foreground text-sm"
    >
      <span>{props.children}</span>
      <Button size="xs" variant="outline" onClick={props.retry} disabled={props.retrying}>
        {props.retrying ? "Retrying…" : "Retry"}
      </Button>
    </div>
  );
}

function Nothing(props: { children: React.ReactNode }) {
  return <p className="px-1.5 text-muted-foreground text-sm">{props.children}</p>;
}

export const zmDecisionsSurface: RightPanelExtension = {
  id: "zm-decisions",
  label: "Decisions",
  icon: Inbox,
  shortcut: "N",
  Content: ZmDecisionsPanel,
};

function ZmDecisionsPanel(props: RightPanelExtensionContentProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {props.visible ? <ZmWentWrong environmentId={props.environmentId} /> : null}
      {props.visible ? <ZmHqBanners environmentId={props.environmentId} /> : null}
      <ZmDecisionsContent key={props.environmentId} {...props} autoOpen />
    </div>
  );
}

/**
 * This page lives on the Mac and works only while Z3 runs there; zm's authority serves the same
 * decisions at its own tailnet HTTPS address, up whenever zm is, and installs to the home screen.
 */
function StableDecisionsPage(props: { readonly url: string | undefined }) {
  return (
    <p className="rounded-md border px-3 py-2 text-muted-foreground text-xs">
      This page works only while this Mac runs Mezze.{" "}
      {props.url ? (
        <a className="underline" href={props.url} target="_blank" rel="noreferrer noopener">
          Use zm's Decisions page instead
        </a>
      ) : (
        "Use zm's Decisions page on your zm authority instead"
      )}
      : it is always up and adds to your home screen.
    </p>
  );
}
