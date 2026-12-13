import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { outcomeSentence } from "@t3tools/zm-client/cardOutcome";
import { type CardReader, type CardState, canRetry, cardState } from "@t3tools/zm-client/cardState";
import { CARD, STATE } from "@t3tools/zm-client/copy";
import { askHeadline } from "@t3tools/zm-client/decisions";
import type { ZmDecision, ZmProblem } from "@t3tools/zm-client/schema";
import { useRef, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { useNowMinuteMs } from "../lib/clock";
import { Button } from "../components/ui/Button";
import { useAtomCommand } from "../state/use-atom-command";
import { zmAskOutcome } from "./state";
import { ZmDetails } from "./ZmCardFace";
import { ZmPlainError } from "./ZmPlainError";

/**
 * A decided card on Home: what was chosen and the one sentence on how its work went (Z3 UX plan
 * 3.2, `outcomeSentence`, as the desktop), with the owner's two answers to work that ran
 * unchecked: Looks right (zm's `action/confirm`) and Something's wrong (`object`).
 */
export function ZmDecidedCard(props: {
  readonly entry: ZmDecision;
  readonly reader: CardReader;
  /** The environment that answers for the card's project. */
  readonly via: { readonly environmentId: EnvironmentId; readonly label: string };
  readonly onRecorded: () => void;
}) {
  const ask = props.entry.ask!;
  const project = props.entry.project_slug;
  const allowed = useAtomValue(zmAskOutcome.permissionAtom(props.via.environmentId));
  const send = useAtomCommand(zmAskOutcome, { label: "say how it went", reportFailure: false });
  const [busy, setBusy] = useState(false);
  // A second press can land before React re-renders with `busy`.
  const sending = useRef(false);
  // The reader's word, shown until the next read carries it.
  const [said, setSaid] = useState<"confirm" | "object" | "retry" | null>(null);
  const [problem, setProblem] = useState<ZmProblem | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const read = cardState(ask, props.reader);
  const now = useNowMinuteMs();
  const state: CardState =
    said === "object" && read.kind === "ranNotChecked" ? { ...read, objected: true } : read;
  const canSay =
    allowed &&
    project !== undefined &&
    said === null &&
    state.kind === "ranNotChecked" &&
    !state.objected;
  // A failure that can run again: Try again (`action/retry`), or Don't run it (`action/confirm`).
  const canDismiss =
    allowed &&
    project !== undefined &&
    said === null &&
    state.kind === "didNotHappen" &&
    canRetry(ask, now);
  const canRetryHere = canDismiss && ask.card_sha256 !== undefined;
  const say = (outcome: "confirm" | "object" | "retry") => {
    const can =
      outcome === "retry" ? canRetryHere : state.kind === "didNotHappen" ? canDismiss : canSay;
    if (project === undefined || !can || sending.current) return;
    sending.current = true;
    setBusy(true);
    setProblem(null);
    const card = outcome === "retry" && ask.card_sha256 ? { card_sha256: ask.card_sha256 } : {};
    void send({
      environmentId: props.via.environmentId,
      input: { id: ask.id, project, outcome, ...card },
    })
      .then((result) => {
        if (result._tag !== "Success") {
          setProblem({
            message: `Mezze can't reach ${props.via.label} right now. Try again in a minute.`,
            action: "retry",
          });
          return;
        }
        if (result.value._tag === "refused") {
          // The card moved on (someone else confirmed, or it is gone): read it again instead.
          if (result.value.problem.action === "refresh") props.onRecorded();
          else setProblem(result.value.problem);
          return;
        }
        setSaid(outcome);
        props.onRecorded();
      })
      .finally(() => {
        sending.current = false;
        setBusy(false);
      });
  };
  const sentence =
    said === "confirm" && state.kind !== "didNotHappen"
      ? STATE.confirmed
      : outcomeSentence(state, localTime, ask);
  const decision = ask.decision!;
  const chosen =
    decision.answer ??
    ask.card?.choices.find((choice) => choice.key === decision.decision)?.label ??
    decision.decision;
  const by = state.kind === "answeredElsewhere" ? (state.by ?? "Someone else") : "You";
  return (
    <View className="gap-3 rounded-[22px] border border-border bg-card p-5">
      <View className="gap-1">
        <Text textRole="headline" className="font-t3-bold text-foreground">
          {askHeadline(ask)}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          {[project, `${by} chose: ${chosen}`].filter(Boolean).join(" · ")}
        </Text>
      </View>
      {sentence ? (
        <Text accessibilityLiveRegion="polite" textRole="body" className="text-foreground">
          {sentence}
        </Text>
      ) : null}
      {canSay ? (
        <View className="flex-row flex-wrap gap-3">
          <Button
            tone="secondary"
            label={CARD.looksRight}
            disabled={busy}
            onPress={() => say("confirm")}
          />
          <Button
            tone="secondary"
            label={CARD.somethingWrong}
            disabled={busy}
            onPress={() => say("object")}
          />
        </View>
      ) : null}
      {canDismiss ? (
        <View className="flex-row flex-wrap gap-3">
          {canRetryHere ? (
            <Button
              tone="secondary"
              label={CARD.tryAgain}
              disabled={busy}
              onPress={() => say("retry")}
            />
          ) : null}
          <Button
            tone="secondary"
            label={CARD.dontRunIt}
            disabled={busy}
            onPress={() => say("confirm")}
          />
        </View>
      ) : null}
      {state.kind === "didNotHappen" && ask.action_state_text?.trim() ? (
        <ZmDetails
          actionText={ask.action_state_text}
          verify={undefined}
          open={detailsOpen}
          alwaysOpen={false}
          onToggle={setDetailsOpen}
        />
      ) : null}
      {problem ? (
        <ZmPlainError
          sentence={problem.message}
          detail={problem.detail}
          actionLabel="Dismiss"
          onAction={() => setProblem(null)}
        />
      ) : null}
    </View>
  );
}

/** A zm time, local: the clock time today, else the weekday and time. */
function localTime(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return undefined;
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return date.toDateString() === new Date().toDateString()
    ? time
    : `${date.toLocaleDateString([], { weekday: "short" })} ${time}`;
}
