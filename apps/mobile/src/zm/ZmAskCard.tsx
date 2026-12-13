import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import {
  actionBlocked,
  actionGate,
  bindingFor,
  confirmLine,
  confirmTyped,
  theirsLine,
  submitSelectedAsk,
  answerRoute,
  answerVia,
  answerViaLine,
  askAbout,
  askAction,
  cardAction,
  askDefault,
  askForLabel,
  askFromLabel,
  askHeadline,
  heldFor,
  isNotChecked,
  isPullRequestAsk,
  releaseKeyLine,
  releaseRoute,
  repeatLine,
  uncheckedLine,
  canSendBack,
  NEEDS_CONTEXT,
  NOTE_TOO_LONG,
  noteTooLong,
  notOwnerLine,
  refusal,
  refusedKey,
  SENT_BACK_LABEL,
  signedProblem,
  signInLine,
  signInProblem,
  type AskGroup,
} from "@t3tools/zm-client/decisions";
import { briefAttachments, draftCopy, draftTargetUrl } from "@t3tools/zm-client/briefs";
import { type Clamped, cardFace } from "@t3tools/zm-client/cardFace";
import { cardKind } from "@t3tools/zm-client/cardState";
import type { PendingOutcome } from "@t3tools/zm-client/pendingAnswers";
import type {
  ZmChooseResult,
  ZmDecision,
  ZmDirectoryPerson,
  ZmProblem,
} from "@t3tools/zm-client/schema";
import { use, useEffect, useState } from "react";
import { Linking, Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../components/ui/AppText";
import { Button } from "../components/ui/Button";
import { NavigationRow } from "../components/ui/NavigationRow";
import { ThemedSwitch } from "../components/ui/ThemedSwitch";
import { cn } from "../lib/cn";
import { useThreadShell } from "../state/entities";
import { useEnvironmentQuery } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import {
  zmApprover,
  zmChoose,
  zmDecide,
  zmOwner,
  zmOwnersAcross,
  zmUndoDefault,
  zmWorkRead,
} from "./state";
import { ZmCardKindChip } from "./ZmCardKindChip";
import { ZmCut, ZmDetails, ZmMore } from "./ZmCardFace";
import { ZmAttachmentStrip } from "./ZmMedia";
import { ZmPlainError } from "./ZmPlainError";
import { pendingAnswers, usePendingAnswer } from "./zmPendingAnswers";
import { zmAnswerFailure } from "./zmPlainErrors";

type AskAction = ReturnType<typeof askAction>;
type Sending = { readonly choice: string } | null;
type Outcome = { readonly kind: "failed"; readonly problem: ZmProblem } | null;

/** Where a card's answer goes, and what it says about that (zm-khzu). */
export interface AskRoute {
  readonly answer: { readonly environmentId: EnvironmentId; readonly label: string };
  readonly answerLine: string | undefined;
  readonly notOwnerLine: string | undefined;
}

/**
 * Whether a zm of the person's decides each group's project (zm's owner read), the same rule the
 * desktop uses, and which connected environment answers: the listing one when its zm decides,
 * else another whose zm does. Signing in with GitHub happens on the Mac, never on the phone.
 */
export function useAskActions(
  environmentId: EnvironmentId,
  groups: ReadonlyArray<AskGroup>,
  visible: boolean,
) {
  // The first 32 projects in the order given, so open cards' projects come before decided ones'.
  const projects = [...new Set(groups.flatMap((group) => group.primary.project_slug ?? []))]
    .slice(0, 32)
    .sort();
  const reads = useAtomValue(zmOwnersAcross(JSON.stringify(visible ? projects : [])));
  const registry = use(RegistryContext);
  const listing = reads.find((read) => read.environmentId === environmentId) ?? {
    environmentId,
    label: "this environment",
    owners: undefined,
  };
  const candidates = [listing, ...reads.filter((read) => read.environmentId !== environmentId)];
  // Answers zm turned down as not the owner's (`refusedKey`), before the owner read catches up.
  const [refused, setRefused] = useState<ReadonlyArray<string>>([]);
  const resolve = (group: AskGroup) => {
    const project = group.primary.project_slug;
    const route = answerVia(project, candidates, refused);
    const action = askAction(group.primary.ask!, route?.owner, {
      refused: route?.refused ?? false,
      linked: null,
    });
    return { project, route, via: route?.via ?? listing, action };
  };
  const actionOf = (group: AskGroup): AskAction => {
    const { action } = resolve(group);
    return action.kind === "elsewhere" && isPullRequestAsk(group.primary.ask!)
      ? { kind: "elsewhere", reason: "Pull request asks are answered on zm's approvals page." }
      : action;
  };
  const routeOf = (group: AskGroup): AskRoute => {
    const { project, route, via, action } = resolve(group);
    return {
      answer: { environmentId: via.environmentId, label: via.label },
      answerLine: answerViaLine(listing, via, project),
      notOwnerLine:
        action.kind === "not-owner" ? notOwnerLine(via, route?.owner, project) : undefined,
    };
  };
  return {
    actionOf,
    routeOf,
    needsSignIn: groups.some((group) => actionOf(group).kind === "sign-in"),
    onRefused: (answeredOn: EnvironmentId, project: string) =>
      setRefused((current) => [...current, refusedKey(answeredOn, project)]),
    // Refetches each environment's owner read; refreshing the combined atom would only re-derive it.
    recheck: () => {
      setRefused([]);
      for (const read of reads) {
        registry.refresh(zmOwner({ environmentId: read.environmentId, input: { projects } }));
      }
    },
  };
}

/** The phone never runs a GitHub sign-in: it sends the person to Z3 on the Mac. */
export function ZmSignInOnMac(props: { readonly onCheckAgain: () => void }) {
  return (
    <ZmPlainError
      sentence="To answer here, sign in with GitHub in Mezze on your Mac."
      actionLabel="Check again"
      onAction={props.onCheckAgain}
    />
  );
}

/** One open ask: its choices as big buttons, plus an answer in the person's own words. */
export function ZmAskCard(props: {
  readonly group: AskGroup;
  /** The owner this ask names when that is not the reader. */
  readonly addressedTo?: string | undefined;
  /** The reader's names: a card on another person's own machine is theirs to answer. */
  readonly reader: ReadonlyArray<string>;
  readonly readerPerson: ReadonlyArray<string> | undefined;
  readonly people: ReadonlyArray<ZmDirectoryPerson> | undefined;
  readonly action: AskAction;
  /** The listing environment: it reads the card's draft, item and attachments. */
  readonly environmentId: EnvironmentId;
  readonly route: AskRoute;
  readonly highlighted?: boolean;
  /** After an undo of a default or a refresh; a sent answer refreshes the lists from the store. */
  readonly onDecided: () => void;
  readonly onRefused: (environmentId: EnvironmentId, project: string) => void;
}) {
  const { primary, duplicates } = props.group;
  const ask = primary.ask!;
  const card = ask.card;
  const navigation = useNavigation();
  const about = askAbout(ask);
  const thread = useThreadShell(
    primary.thread_id
      ? { environmentId: props.environmentId, threadId: ThreadId.make(primary.thread_id) }
      : null,
  );
  // Only bd items have an issue screen and attachments; the brief (memo, notes) lives there.
  const issueId = ask.subject?.work?.startsWith("bd:") ? ask.subject.work.slice(3) : undefined;
  const [shownAt] = useState(Date.now);
  const attachments = issueId ? briefAttachments(ask, shownAt) : [];
  const isDraft = ask.topic === "draft";
  const project = primary.project_slug;
  const workId = ask.subject?.work;
  const draft = useEnvironmentQuery(
    isDraft && workId && project
      ? zmWorkRead({ environmentId: props.environmentId, input: { id: workId, project } })
      : null,
  );
  const copy = draftCopy(draft.data?.body);
  const targetUrl = draftTargetUrl(copy?.target);
  const draftReady = !isDraft || (draft.isSuccess && !draft.isPending && copy !== null);
  const choose = useAtomCommand(zmChoose, { label: "decide ask", reportFailure: false });
  const decide = useAtomCommand(zmDecide, { label: "decide ask signed", reportFailure: false });
  const via = props.route.answer.environmentId;
  const allowed = useAtomValue(zmChoose.permissionAtom(via));
  // The card's action: what its `on` choice runs, and where; and how it is answered here.
  const action = cardAction(ask);
  const gate = actionGate(ask, props.reader, {
    person: props.readerPerson,
    people: props.people,
  });
  const irreversible = gate?.kind === "run" && gate.confirm !== undefined;
  // The face keeps to the postcard budgets; the rest folds under More, zm's exact words under
  // Details. On an irreversible action both stay open, so its button is never pressed unread.
  const question = card?.title && card.question !== card.title ? card.question : undefined;
  const context = card?.context ?? (card ? undefined : ask.body);
  const face = cardFace({
    question,
    context,
    background: card?.background,
    searched: card?.searched,
    choices: card?.choices ?? [],
    why: card?.why,
    afterPress: card?.after_press,
  });
  const [moreOpen, setMoreOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const showAll = () => setMoreOpen(true);
  // A risk card's word, typed before its action's button takes.
  const [word, setWord] = useState("");
  // Set when a choice can't go until the Mac's Z3 key is signed in: zm said it takes a signed
  // answer, or the key at this authority no longer answers.
  const [mustSign, setMustSign] = useState<string | null>(null);
  // A card zm's judge could not check is held: its only answer is the Mac's signed release.
  const notChecked = isNotChecked(ask);
  // Every answer routes by the Mac's Z3 key at the ask's authority: signed when it is active there.
  const approver = useEnvironmentQuery(zmApprover({ environmentId: via, input: {} }));
  // Whom this card's answer is signed as: Z3's key at this ask's own authority.
  const binding = bindingFor(ask, approver.data ?? undefined);
  const signedAs = binding?.state === "active" ? binding.login : undefined;
  // Only the undo of an applied default runs here; an answer is held in the store below.
  const [sending, setSending] = useState<Sending>(null);
  // A note too long to send, or a failed undo of a default.
  const [outcome, setOutcome] = useState<Outcome>(null);
  const pending = usePendingAnswer(props.environmentId, ask.id);
  const waiting = pending?.state.kind === "held" || pending?.state.kind === "sending";
  const failed = pending?.state.kind === "failed" ? pending.state.problem : undefined;
  const doneLine = pending?.state.kind === "done" ? pending.state.line : undefined;
  const [writing, setWriting] = useState(false);
  // Opened by "Need more context": the box is for that alone, and its button is the one that sends.
  const [sendingBack, setSendingBack] = useState(false);
  const [text, setText] = useState("");
  // What they wrote in "Answer in my words": a choice they tap while it is there goes with it.
  const withNote = writing && !sendingBack && text.trim() !== "";
  // Off by default: a held ask is the reader's answer unless its contact said this.
  const [asContact, setAsContact] = useState(false);
  const held = heldFor(ask);
  // A held ask already says whose it is; it waits on its party, not on an owner.
  const addressed = held ? undefined : props.addressedTo;
  const decides =
    allowed && props.action.kind === "decide" && !notChecked && gate?.kind !== "theirs";
  const canRelease = allowed && notChecked && doneLine === undefined && !waiting && !!project;
  const [released, setReleased] = useState(false);
  const canDecide = decides && doneLine === undefined && !waiting && sending === null && draftReady;
  const undoDefault = useAtomCommand(zmUndoDefault, {
    label: "undo default",
    reportFailure: false,
  });
  const fallback = doneLine !== undefined ? undefined : askDefault(ask);

  const undo = async () => {
    if (!canDecide || !primary.project_slug) return;
    setSending({ choice: "undo" });
    setOutcome(null);
    const result = await undoDefault({
      environmentId: via,
      input: { id: ask.id, project: primary.project_slug },
    });
    if (isAtomCommandInterrupted(result)) {
      setSending(null);
      return;
    }
    if (result._tag !== "Success") {
      setSending(null);
      setOutcome({
        kind: "failed",
        problem: zmAnswerFailure(squashAtomCommandFailure(result), props.route.answer.label),
      });
      return;
    }
    if (result.value._tag === "refused") {
      setSending(null);
      const { problem } = result.value;
      if (refusal(problem) === "not-owner") props.onRefused(via, primary.project_slug);
      else setOutcome({ kind: "failed", problem });
      return;
    }
    setSending(null);
    props.onDecided();
  };

  const unreachable: ZmChooseResult = {
    _tag: "refused",
    problem: {
      message: `Mezze can't reach ${props.route.answer.label} right now. Try again in a minute.`,
      action: "retry",
    },
  };

  // The owner's choose, or the Mac's signed decide for a choice that runs something. Unsent (no
  // project, or the send was interrupted) counts as not recorded, which the card retries.
  const answerOne = async (
    entry: ZmDecision,
    choice: string,
    words?: string,
    confirm?: string,
  ): Promise<ZmChooseResult> => {
    if (!entry.ask || !entry.project_slug) return unreachable;
    const as = asContact && heldFor(entry.ask) ? ("contact" as const) : undefined;
    const route = answerRoute(
      entry.ask,
      { project: entry.project_slug, decision: choice, text: words, as, confirm },
      approver.data ?? undefined,
    );
    if (route.kind === "sign-in") {
      return {
        _tag: "refused",
        problem: signInProblem(signInLine(route.machine, route.reason, true)),
      };
    }
    const result =
      route.kind === "decide"
        ? await decide({ environmentId: via, input: route.input })
        : await choose({ environmentId: via, input: route.input });
    if (isAtomCommandInterrupted(result)) return unreachable;
    if (result._tag !== "Success") {
      const problem = zmAnswerFailure(squashAtomCommandFailure(result), props.route.answer.label);
      if (route.kind !== "decide") return { _tag: "refused", problem };
      // A key zm no longer takes reads as unconfirmed on the next look.
      approver.refresh();
      return { _tag: "refused", problem: signedProblem(problem.detail ?? "") };
    }
    const value = result.value;
    return "_tag" in value ? value : { _tag: "decided", decision: value.decision };
  };

  const send = (
    choice: string,
    label: string,
    words?: string,
    confirm?: string,
  ): Promise<PendingOutcome> =>
    submitSelectedAsk(
      props.group,
      (entry) => answerOne(entry, choice, words, confirm),
      (key) =>
        key === NEEDS_CONTEXT
          ? `Done. ${SENT_BACK_LABEL}.`
          : `Done. You chose: ${card?.choices.find((entry) => entry.key === key)?.label ?? label}${
              words && choice !== "other" ? ` · "${words}"` : ""
            }`,
    );

  // Refusals known before sending come first: an answer that can't go is never held.
  const answer = (choice: string, label: string, words?: string, confirm?: string) => {
    if (!canDecide || actionBlocked(gate, choice, confirm)) return;
    if (words && noteTooLong(words)) {
      setOutcome({ kind: "failed", problem: { message: NOTE_TOO_LONG } });
      return;
    }
    // While the key is still being read nothing goes, so a signed answer never falls to the owner path.
    if (approver.data === null && approver.error === null) return;
    if (
      project &&
      answerRoute(ask, { project, decision: choice }, approver.data ?? undefined).kind === "sign-in"
    ) {
      setMustSign(choice);
      approver.refresh();
      return;
    }
    const holding = pendingAnswers.hold(ask, {
      project,
      environmentId: props.environmentId,
      label:
        choice === "other"
          ? "your answer"
          : choice === NEEDS_CONTEXT
            ? "your request for more context"
            : words
              ? `${label}, with your note`
              : label,
      text: words,
      snapshot: { choice },
      commit: () => send(choice, label, words, confirm),
    });
    if (!holding) return;
    setOutcome(null);
    setWriting(false);
    setSendingBack(false);
    setText("");
  };

  const undoHold = () => {
    if (!pending) return;
    const back = pendingAnswers.undo(props.environmentId, pending.id);
    if (back?.text) {
      setText(back.text);
      setWriting(true);
      setSendingBack(pending.snapshot.choice === NEEDS_CONTEXT);
    }
  };

  // What a send that ended in the store means for this card, once and on any render: the send may
  // have finished while the card was off screen.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- acts on a send that ended in the held-answer store, outside React
  useEffect(() => {
    if (!pending || pendingAnswers.get(props.environmentId, pending.id) !== pending) return;
    if (pending.state.kind !== "failed") return;
    const kind = refusal(pending.state.problem);
    if (kind === "show") return;
    pendingAnswers.dismiss(props.environmentId, pending.id);
    if (kind === "not-owner") {
      if (project) props.onRefused(via, project);
      return;
    }
    // Takes a signed answer: the row in place of that choice says what to do, never "not an owner".
    // oxlint-disable-next-line react/set-state-in-effect -- the refusal arrived through the store, not an event here
    setMustSign(pending.snapshot.choice);
    approver.refresh();
  });

  // A choice the Mac's key can't sign yet: no button, the reason instead (signing in happens in Z3
  // on the Mac). The action's choice is locked with no line while the key is being read.
  const actionKey = gate?.kind === "run" ? gate.on : action?.on;
  const lockedKey = decides ? (mustSign ?? actionKey) : undefined;
  const keyRead = approver.data !== null || approver.error !== null;
  const lockedRoute =
    lockedKey && project && keyRead
      ? answerRoute(ask, { project, decision: lockedKey }, approver.data ?? undefined)
      : undefined;
  const locked = !lockedKey
    ? undefined
    : !keyRead
      ? { key: lockedKey, line: undefined }
      : approver.data === null
        ? {
            key: lockedKey,
            line: `This choice runs a command, so it waits for Mezze's key on ${props.route.answer.label}, which Mezze can't read right now.`,
            retry: true,
          }
        : lockedRoute?.kind === "sign-in"
          ? { key: lockedKey, line: signInLine(lockedRoute.machine, lockedRoute.reason, true) }
          : mustSign && lockedRoute?.kind !== "decide"
            ? {
                key: mustSign,
                line: signInLine(
                  mustSign === actionKey ? action?.machine || undefined : undefined,
                  "none",
                  true,
                ),
              }
            : undefined;

  // While a choice waits for the sign-in on the Mac, look again every few seconds so it unlocks on its own.
  const waitingForSignIn = locked?.line !== undefined && !("retry" in locked);
  const refreshApprover = approver.refresh;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer re-reading the authority
  useEffect(() => {
    if (!waitingForSignIn) return;
    const timer = setInterval(refreshApprover, 4_000);
    return () => clearInterval(timer);
  }, [waitingForSignIn, refreshApprover]);

  // A key Z3 couldn't read is no reason to sign in again.
  const releaseAt =
    canRelease && project && keyRead && approver.data !== null
      ? releaseRoute(ask, project, approver.data ?? undefined)
      : undefined;
  const release = async () => {
    if (releaseAt?.kind !== "decide" || sending !== null) return;
    setSending({ choice: "release" });
    setOutcome(null);
    const result = await decide({ environmentId: via, input: releaseAt.input });
    setSending(null);
    if (result._tag === "Success") {
      setReleased(true);
      props.onDecided();
      return;
    }
    approver.refresh();
    setOutcome({
      kind: "failed",
      problem: signedProblem(String(squashAtomCommandFailure(result))),
    });
  };

  // Also under a card that is sending or sent, so a Show all there still opens it.
  const more = face.more ? (
    <ZmMore
      face={face}
      question={question}
      context={context}
      background={card?.background}
      searched={card?.searched}
      why={card?.why}
      afterPress={card?.after_press}
      open={moreOpen}
      alwaysOpen={irreversible}
      onToggle={setMoreOpen}
    />
  ) : null;

  return (
    <View
      className={cn(
        "gap-4 rounded-[22px] border bg-card p-5",
        props.highlighted ? "border-primary" : "border-border",
      )}
    >
      <View className="gap-1">
        {card && !isPullRequestAsk(ask) ? <ZmCardKindChip kind={cardKind(card)} /> : null}
        <Text textRole="headline" className="font-t3-bold text-foreground">
          {askHeadline(ask)}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          {[
            primary.project_slug,
            held && primary.owner_name !== undefined ? `${primary.owner_name}'s` : undefined,
            held ? undefined : askForLabel(primary),
            askFromLabel(ask),
            duplicates.length > 0 ? `asked ${duplicates.length + 1} times` : undefined,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
        {addressed && decides ? (
          <Text textRole="footnote" className="text-foreground-muted">
            Any owner of {primary.project_slug ?? "this project"} can answer it.
          </Text>
        ) : null}
      </View>
      {about.about ? (
        <Text textRole="body" className="font-t3-bold text-foreground">
          About {about.about}
        </Text>
      ) : null}
      {about.prUrl ? (
        <NavigationRow
          title="Open pull request"
          className="-mx-5 border-border border-y"
          onPress={() => void Linking.openURL(about.prUrl!).catch(() => undefined)}
        />
      ) : null}
      {thread ? (
        <NavigationRow
          title="Open thread"
          subtitle={thread.title === about.about ? undefined : thread.title}
          className="-mx-5 border-border border-y"
          onPress={() =>
            navigation.dispatch(
              StackActions.push("Thread", {
                environmentId: props.environmentId,
                threadId: thread.id,
              }),
            )
          }
        />
      ) : null}
      {issueId ? (
        <NavigationRow
          title="Open item"
          subtitle={issueId}
          className="-mx-5 border-border border-y"
          onPress={() =>
            navigation.navigate("ZmIssue", { environmentId: props.environmentId, issueId })
          }
        />
      ) : null}
      {held ? (
        <View className="gap-2">
          <Text textRole="footnote" className="text-foreground">
            For {ask.for?.contact || "the contact"} at {held.title}
          </Text>
          {decides ? (
            <View className="flex-row items-center justify-between gap-3">
              <Text textRole="footnote" className="min-w-0 shrink text-foreground-muted">
                {ask.for?.contact || "The contact"} said this, not me
              </Text>
              <ThemedSwitch value={asContact} disabled={!canDecide} onValueChange={setAsContact} />
            </View>
          ) : null}
        </View>
      ) : null}
      {face.question ? (
        <Text textRole="body" className="text-foreground">
          <ZmCut part={face.question} onShowAll={showAll} />
        </Text>
      ) : null}
      {face.context && (face.context.text || face.context.cut) ? (
        <Text textRole="footnote" className="text-foreground-muted">
          <ZmCut part={face.context} onShowAll={showAll} />
        </Text>
      ) : null}
      {issueId && attachments.length > 0 ? (
        <ZmAttachmentStrip
          environmentId={props.environmentId}
          issueId={issueId}
          attachments={attachments}
        />
      ) : null}

      {isDraft ? (
        <View className="gap-3">
          {copy && draft.isSuccess ? (
            <>
              <Text selectable textRole="body" className="font-t3-bold text-foreground">
                {draft.data?.title}
              </Text>
              {copy.target ? (
                <Text selectable textRole="body" className="text-foreground">
                  To:{" "}
                  {targetUrl ? (
                    <Text
                      accessibilityRole="link"
                      className="underline"
                      onPress={() => void Linking.openURL(targetUrl)}
                    >
                      {copy.target}
                    </Text>
                  ) : (
                    copy.target
                  )}
                </Text>
              ) : null}
              <Text selectable textRole="body" className="text-foreground">
                {copy.body}
              </Text>
            </>
          ) : (
            <Text textRole="body" className="text-foreground">
              {draft.isPending
                ? "Loading the draft…"
                : "The draft could not be loaded. Refresh it before approving."}
            </Text>
          )}
          {!draftReady && !draft.isPending ? (
            <Button tone="secondary" label="Refresh draft" onPress={draft.refresh} />
          ) : null}
        </View>
      ) : null}
      {uncheckedLine(ask) ? (
        <View className="gap-2.5">
          <Text textRole="body" className="font-t3-medium text-foreground">
            {released ? "Released unchecked." : uncheckedLine(ask)}
          </Text>
          {released ? null : releaseAt?.kind === "decide" ? (
            <Button
              tone="secondary"
              label="Release"
              disabled={sending !== null}
              loading={sending?.choice === "release"}
              onPress={() => void release()}
            />
          ) : canRelease && keyRead && approver.data === null ? (
            <Text textRole="footnote" className="text-foreground-muted">
              Mezze can't read its key on the Mac right now, so it can't release this card. Try
              again in a minute, or release it on zm's Decisions page.
            </Text>
          ) : releaseAt?.kind === "sign-in" ? (
            <Text textRole="footnote" className="text-foreground-muted">
              {releaseKeyLine(releaseAt.reason, true)}
            </Text>
          ) : null}
        </View>
      ) : null}
      {repeatLine(ask) ? (
        <Text textRole="footnote" className="text-foreground-muted">
          {repeatLine(ask)}
        </Text>
      ) : null}
      {fallback ? (
        <View className="gap-2.5">
          <Text textRole="body" className="font-t3-medium text-foreground">
            {fallback.line}
          </Text>
          {fallback.kind === "applied" &&
          decides &&
          !actionBlocked(gate, fallback.recommend, undefined) ? (
            <View className="flex-row gap-3">
              <Button
                tone="secondary"
                label="Undo"
                disabled={!canDecide}
                loading={sending?.choice === "undo"}
                onPress={() => void undo()}
              />
              <Button
                tone="secondary"
                label="Keep it"
                disabled={!canDecide}
                onPress={() =>
                  answer(
                    fallback.recommend,
                    card?.choices.find((choice) => choice.key === fallback.recommend)?.label ??
                      "Kept",
                  )
                }
              />
            </View>
          ) : null}
        </View>
      ) : null}
      {pending && (waiting || doneLine !== undefined) ? (
        <View className="gap-2.5 rounded-2xl bg-subtle p-4">
          <Text
            accessibilityLiveRegion="polite"
            textRole="body"
            className="font-t3-medium text-foreground"
          >
            {waiting ? `Sending: ${pending.label}` : doneLine}
          </Text>
          {pending.state.kind === "held" ? (
            <Button
              tone="secondary"
              label="Undo"
              accessibilityLabel={`Undo ${pending.label}`}
              onPress={undoHold}
            />
          ) : null}
          {more}
        </View>
      ) : (
        <>
          {card ? (
            <View className="gap-2.5">
              {byReach(card.choices, card.recommend).map((choice) =>
                choice.key === locked?.key ? (
                  <View key={choice.key} className="gap-1 rounded-2xl border border-border p-4">
                    <Text textRole="body" className="font-t3-bold text-foreground-muted">
                      {choice.label}
                    </Text>
                    <ChoiceLine line={face.lines.get(choice.key)} />
                    {locked.line ? (
                      <Text textRole="footnote" className="text-foreground">
                        {locked.line}
                      </Text>
                    ) : null}
                    {"retry" in locked ? (
                      <Button tone="secondary" label="Try again" onPress={approver.refresh} />
                    ) : null}
                  </View>
                ) : gate?.kind === "run" && choice.key === gate.on ? (
                  <View key={choice.key} className="gap-1 rounded-2xl border border-border p-4">
                    <Text textRole="body" className="font-t3-bold text-foreground">
                      {choice.label}
                    </Text>
                    <ChoiceLine line={face.lines.get(choice.key)} />
                    <Text textRole="caption" className="text-foreground-muted">
                      Its button is in the box below.
                    </Text>
                  </View>
                ) : (
                  <ChoiceButton
                    key={choice.key}
                    choice={choice}
                    line={face.lines.get(choice.key)}
                    recommended={choice.key === card.recommend}
                    enabled={canDecide}
                    withNote={withNote}
                    onPress={() =>
                      answer(choice.key, choice.label, withNote ? text.trim() : undefined)
                    }
                  />
                ),
              )}
            </View>
          ) : null}
          {face.why ? (
            <Text textRole="footnote" className="text-foreground-muted">
              <ZmCut part={face.why} onShowAll={showAll} />
            </Text>
          ) : null}
          {face.afterPress ? (
            <Text textRole="footnote" className="text-foreground-muted">
              <Text textRole="footnote" className="font-t3-medium text-foreground">
                After you press:{" "}
              </Text>
              <ZmCut part={face.afterPress} onShowAll={showAll} />
            </Text>
          ) : null}
          {more}
          {ask.action_text || card?.verify || gate ? (
            <View className="gap-2 rounded-2xl border border-warning-border bg-subtle p-4">
              {ask.action_text || card?.verify ? (
                <ZmDetails
                  actionText={ask.action_text}
                  verify={card?.verify}
                  open={detailsOpen}
                  alwaysOpen={irreversible}
                  onToggle={setDetailsOpen}
                />
              ) : null}
              {gate?.machine ? (
                <Text textRole="footnote" className="text-foreground-muted">
                  Runs on {gate.machine}
                </Text>
              ) : null}
              {ask.action_state_text ? (
                <Text textRole="footnote" className="text-foreground-muted">
                  {ask.action_state_text}
                </Text>
              ) : null}
              {gate?.kind === "theirs" ? (
                <Text textRole="body" className="text-foreground">
                  {theirsLine(gate.person, gate.machine)}
                </Text>
              ) : null}
              {gate?.kind === "run" && decides && signedAs ? (
                <Text textRole="footnote" className="text-foreground-muted">
                  Answers as @{signedAs}, signed by Mezze on {props.route.answer.label}.
                </Text>
              ) : null}
              {gate?.kind === "run" && gate.secret ? (
                <Text textRole="body" className="text-foreground">
                  Send this secret from Mezze on a computer: the phone doesn't take secrets yet.
                </Text>
              ) : gate?.kind === "run" && card && gate.on !== locked?.key ? (
                card.choices
                  .filter((choice) => choice.key === gate.on)
                  .map((choice) => (
                    <View key={choice.key} className="gap-2">
                      {gate.confirm ? (
                        <>
                          <Text textRole="footnote" className="font-t3-medium text-foreground">
                            {confirmLine(gate.confirm)}
                          </Text>
                          {gate.confirm.word ? (
                            <AppTextInput
                              accessibilityLabel={`Type ${gate.confirm.word} to approve`}
                              autoCapitalize="none"
                              autoCorrect={false}
                              value={word}
                              onChangeText={setWord}
                              placeholder={gate.confirm.word}
                              className="rounded-2xl border border-input-border bg-input px-4 py-3 text-base text-foreground"
                            />
                          ) : null}
                        </>
                      ) : null}
                      <Button
                        tone="primary"
                        label={choice.label}
                        accessibilityLabel={`Approve: ${choice.label}`}
                        disabled={!canDecide || !confirmTyped(gate.confirm, word)}
                        onPress={() =>
                          answer(
                            choice.key,
                            choice.label,
                            withNote ? text.trim() : undefined,
                            gate.confirm ? word.trim() : undefined,
                          )
                        }
                      />
                    </View>
                  ))
              ) : null}
            </View>
          ) : null}
          {props.action.kind === "elsewhere" ? (
            <Text textRole="footnote" className="text-foreground-muted">
              {props.action.reason}
            </Text>
          ) : props.route.notOwnerLine ? (
            <Text textRole="footnote" className="text-foreground-muted">
              {props.route.notOwnerLine}
            </Text>
          ) : props.route.answerLine && decides ? (
            <Text textRole="footnote" className="text-foreground-muted">
              {props.route.answerLine}
            </Text>
          ) : null}
          {decides ? (
            writing ? (
              <View className="gap-2.5">
                <AppTextInput
                  accessibilityLabel="Your answer"
                  autoFocus
                  multiline
                  value={text}
                  onChangeText={setText}
                  placeholder={
                    sendingBack
                      ? "What context is missing?"
                      : "Say what you want, in your own words"
                  }
                  className="min-h-24 rounded-2xl border border-input-border bg-input px-4 py-3 text-base text-foreground"
                />
                {withNote && card ? (
                  <Text textRole="footnote" className="text-foreground-muted">
                    Pick a choice to send it with this note, or send to answer in your own words
                  </Text>
                ) : null}
                <View className="flex-row flex-wrap gap-3">
                  {sendingBack ? (
                    <Button
                      tone="primary"
                      label="Need more context"
                      disabled={text.trim().length === 0 || !canDecide}
                      onPress={() => answer(NEEDS_CONTEXT, "your note", text.trim())}
                    />
                  ) : (
                    <Button
                      tone="primary"
                      label="Send answer"
                      disabled={text.trim().length === 0 || !canDecide}
                      onPress={() => answer("other", text.trim(), text.trim())}
                    />
                  )}
                  <Button
                    tone="text"
                    label="Cancel"
                    onPress={() => {
                      setWriting(false);
                      setSendingBack(false);
                      setText("");
                    }}
                  />
                </View>
              </View>
            ) : (
              <View className="gap-2">
                <Button
                  tone="secondary"
                  icon="square.and.pencil"
                  label="Answer in my words"
                  disabled={!canDecide}
                  onPress={() => setWriting(true)}
                />
                {canSendBack(ask) ? (
                  <Button
                    tone="secondary"
                    label="Need more context"
                    disabled={!canDecide}
                    onPress={() => {
                      setSendingBack(true);
                      setWriting(true);
                    }}
                  />
                ) : null}
              </View>
            )
          ) : null}
        </>
      )}
      {failed && refusal(failed) === "show" && doneLine === undefined ? (
        <ZmPlainError
          sentence={failed.message}
          detail={failed.detail}
          actionLabel={
            failed.action === "retry"
              ? "Retry"
              : failed.action === "refresh"
                ? "Refresh"
                : "Dismiss"
          }
          onAction={() => {
            if (failed.action === "retry") {
              pendingAnswers.retry(props.environmentId, pending!.id);
              return;
            }
            pendingAnswers.dismiss(props.environmentId, pending!.id);
            if (failed.action === "refresh") props.onDecided();
          }}
        />
      ) : null}
      {outcome?.kind === "failed" ? (
        <ZmPlainError
          sentence={outcome.problem.message}
          detail={outcome.problem.detail}
          actionLabel={
            outcome.problem.action === "refresh"
              ? "Refresh"
              : outcome.problem.action === "retry"
                ? "Try again"
                : "Dismiss"
          }
          onAction={() => {
            setOutcome(null);
            if (outcome.problem.action === "refresh") props.onDecided();
            else if (outcome.problem.action === "retry") void (notChecked ? release() : undo());
          }}
        />
      ) : null}
    </View>
  );
}

/**
 * The choices in reach order (Z3 UX plan 6.7): the recommended one last, nearest the thumb, the
 * rest as zm sent them.
 */
function byReach<T extends { readonly key: string }>(
  choices: ReadonlyArray<T>,
  recommend: string | undefined,
): ReadonlyArray<T> {
  const recommended = choices.find((choice) => choice.key === recommend);
  return recommended
    ? [...choices.filter((choice) => choice !== recommended), recommended]
    : choices;
}

/** A choice's one line on the face (`cardFace`): its effect, or its pros and cons on an older card. */
function ChoiceLine(props: { readonly line: Clamped | undefined; readonly inverted?: boolean }) {
  if (!props.line) return null;
  return (
    <Text
      textRole="footnote"
      className={props.inverted ? "text-primary-foreground" : "text-foreground-muted"}
    >
      {props.line.text}
      {props.line.cut && !props.line.text.endsWith("…") ? " …" : ""}
    </Text>
  );
}

function ChoiceButton(props: {
  readonly choice: { readonly key: string; readonly label: string };
  readonly line: Clamped | undefined;
  readonly recommended: boolean;
  readonly enabled: boolean;
  readonly withNote: boolean;
  readonly onPress: () => void;
}) {
  const { choice } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${choice.label}${props.recommended ? ", recommended" : ""}`}
      accessibilityState={{ disabled: !props.enabled }}
      disabled={!props.enabled}
      onPress={props.onPress}
      className={cn(
        "justify-center gap-1 rounded-2xl border px-4 active:opacity-70",
        props.recommended
          ? "min-h-16 border-primary bg-primary py-4"
          : "min-h-14 border-border bg-subtle py-3",
        !props.enabled && "opacity-60",
      )}
    >
      <View className="flex-row items-center gap-2">
        <Text
          textRole="body"
          className={cn(
            "min-w-0 shrink font-t3-bold",
            props.recommended ? "text-primary-foreground" : "text-foreground",
          )}
        >
          {choice.label}
        </Text>
        {props.recommended ? (
          <Text textRole="caption" className="text-primary-foreground">
            Recommended
          </Text>
        ) : null}
        {props.withNote ? (
          <Text
            textRole="caption"
            className={props.recommended ? "text-primary-foreground" : "text-foreground-muted"}
          >
            with your note
          </Text>
        ) : null}
      </View>
      <ChoiceLine line={props.line} inverted={props.recommended} />
    </Pressable>
  );
}
