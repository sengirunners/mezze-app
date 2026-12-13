import type { EnvironmentId } from "@t3tools/contracts";
import { outcomeSentence } from "@t3tools/zm-client/cardOutcome";
import { type CardReader, type CardState, canRetry, cardState } from "@t3tools/zm-client/cardState";
import { CARD, STATE } from "@t3tools/zm-client/copy";
import type { PendingState } from "@t3tools/zm-client/pendingAnswers";
import type { ZmAsk, ZmProblem } from "@t3tools/zm-client/schema";
import { useAtomValue } from "@effect/atom-react";
import { Ban, Check, CircleHelp, ExternalLink, RefreshCw, Send, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useNowMinuteMs } from "./zmClock";
import { usePrimarySettings } from "~/hooks/useSettings";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatDayAwareTimestamp } from "~/timestampFormat";

import { ZmHandAction } from "./hand/ZmHandAction";
import { zmAskOutcome } from "./state";
import { ZmProblemNote } from "./ZmGitHubSignIn";

/**
 * The sentence a decided card says about how its work went, from zm's fields via `cardState`, with
 * the owner's answers: Looks right (`action/confirm`) or Something's wrong (`object`) to work that
 * ran unchecked; Try again (`action/retry`) or Don't run it (`action/confirm`) to a failure that
 * can run again. Nothing for a card waiting, held, being sent, or with nothing to run.
 */
export function ZmCardOutcome(props: {
  ask: ZmAsk;
  reader: CardReader;
  pending?: { readonly label: string; readonly state: PendingState } | undefined;
  /** The ask's project and the environment that answers for it; without a project it only shows. */
  project: string | undefined;
  via: { readonly environmentId: EnvironmentId; readonly label: string };
  onRecorded: () => void;
}) {
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const allowed = useAtomValue(zmAskOutcome.permissionAtom(props.via.environmentId));
  const send = useAtomCommand(zmAskOutcome, { label: "say how it went", reportFailure: false });
  const [busy, setBusy] = useState(false);
  // A second press can land before React re-renders with `busy`.
  const sending = useRef(false);
  // The reader's word, shown until the next read carries it.
  const [said, setSaid] = useState<"confirm" | "object" | "retry" | null>(null);
  const [problem, setProblem] = useState<ZmProblem | null>(null);
  const read = cardState(props.ask, props.reader, props.pending);
  const state: CardState =
    said === "object" && read.kind === "ranNotChecked" ? { ...read, objected: true } : read;
  const now = useNow(15_000, state.kind === "yourStep" && state.checkingSince !== undefined);
  const minute = useNowMinuteMs();
  const { project } = props;
  const canSay =
    allowed && project !== undefined && state.kind === "ranNotChecked" && !state.objected;
  // Don't run it needs no card hash, so a failure on the reader's turn always has a way out.
  const canDismiss =
    allowed &&
    project !== undefined &&
    state.kind === "didNotHappen" &&
    said === null &&
    canRetry(props.ask, minute);
  const canRetryHere = canDismiss && props.ask.card_sha256 !== undefined;
  const stepReady =
    allowed &&
    project !== undefined &&
    props.ask.card_sha256 !== undefined &&
    state.kind === "yourStep";
  // Each press is said once, until a read carries a newer zm time than the one seen at the press:
  // a second press would mail the asker again.
  const doneAt = props.ask.action_state?.step_done_at ?? "";
  const stuckAt = props.ask.action_state?.step_stuck_at ?? "";
  const [stepSaid, setStepSaid] = useState<string | undefined>(undefined);
  const [stuckSaid, setStuckSaid] = useState<string | undefined>(undefined);
  const canStep = stepReady && (stepSaid === undefined || doneAt !== stepSaid);
  const canStuck = stepReady && (stuckSaid === undefined || stuckAt !== stuckSaid);
  // "Need more context" opens one line for what is missing.
  const [stuckOpen, setStuckOpen] = useState(false);
  // Cancel takes a second press: it fails the work and the agent that asked stops.
  const [cancelOpen, setCancelOpen] = useState(false);
  const [stuckNote, setStuckNote] = useState("");
  const say = (outcome: "confirm" | "object" | "stepDone" | "stuck" | "retry" | "cancel") => {
    const forCard = outcome !== "confirm" && outcome !== "object";
    const can =
      outcome === "cancel"
        ? stepReady
        : outcome === "stepDone"
          ? canStep
          : outcome === "stuck"
            ? canStuck
            : outcome === "retry"
              ? canRetryHere
              : state.kind === "didNotHappen"
                ? canDismiss
                : canSay;
    if (project === undefined || !can) return;
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setProblem(null);
    void send({
      environmentId: props.via.environmentId,
      input: {
        id: props.ask.id,
        project,
        outcome,
        ...(forCard && props.ask.card_sha256 ? { card_sha256: props.ask.card_sha256 } : {}),
        ...(outcome === "stuck" && stuckNote.trim() ? { note: stuckNote.trim() } : {}),
      },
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
        if (outcome === "stepDone" || outcome === "stuck") {
          if (outcome === "stepDone") setStepSaid(doneAt);
          else setStuckSaid(stuckAt);
          setStuckOpen(false);
          setStuckNote("");
        } else if (outcome === "cancel") setCancelOpen(false);
        else setSaid(outcome);
        props.onRecorded();
      })
      .finally(() => {
        sending.current = false;
        setBusy(false);
      });
  };
  const at = (iso: string | undefined) =>
    iso ? formatDayAwareTimestamp(iso, timestampFormat) : undefined;
  const since = state.kind === "yourStep" ? state.checkingSince : undefined;
  // A time zm sent that does not parse never leaves the person on "Checking…" for good.
  const unseen = since !== undefined && !(now - Date.parse(since) < STEP_UNSEEN_MS);
  const sentence =
    said === "confirm" && state.kind !== "didNotHappen"
      ? STATE.confirmed
      : unseen
        ? STATE.notSeenYet
        : outcomeSentence(state, at, props.ask);
  const hand = <ZmHandAction ask={props.ask} via={props.via} project={project} />;
  if (sentence === null) return hand;
  return (
    <section aria-label="How it went" className="flex flex-col gap-1.5">
      <p className="text-sm">{sentence}</p>
      {hand}
      {state.kind === "yourStep" && state.checkingSince === undefined ? (
        <>
          <ol className="text-muted-foreground list-decimal pl-5 text-xs">
            {state.step.steps.map((line, index) => (
              // oxlint-disable-next-line react/no-array-index-key -- the lines are frozen with the card
              <li key={index}>{line}</li>
            ))}
          </ol>
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="xs"
              variant="outline"
              render={<a href={state.step.link} target="_blank" rel="noopener noreferrer" />}
            >
              <ExternalLink />
              {CARD.openSite(state.step.domain)}
            </Button>
            {canStep ? (
              <Button size="xs" variant="outline" disabled={busy} onClick={() => say("stepDone")}>
                <Check />
                {CARD.didIt}
              </Button>
            ) : null}
            {canStuck && !stuckOpen ? (
              <Button size="xs" variant="ghost" disabled={busy} onClick={() => setStuckOpen(true)}>
                <CircleHelp />
                {CARD.imStuck}
              </Button>
            ) : null}
            {stepReady && !cancelOpen ? (
              <Button size="xs" variant="ghost" disabled={busy} onClick={() => setCancelOpen(true)}>
                <Ban />
                {CARD.cancelStep}
              </Button>
            ) : null}
            {stepReady && cancelOpen ? (
              <>
                <Button
                  size="xs"
                  variant="destructive-outline"
                  disabled={busy}
                  onClick={() => say("cancel")}
                >
                  <Ban />
                  {CARD.cancelStepConfirm}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setCancelOpen(false)}
                >
                  {CARD.keepStep}
                </Button>
              </>
            ) : null}
          </div>
          {canStuck && stuckOpen ? (
            <form
              className="flex gap-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                say("stuck");
              }}
            >
              <div className="min-w-0 flex-1">
                <Input
                  size="compact"
                  maxLength={500}
                  placeholder={CARD.stuckNote}
                  aria-label={CARD.stuckNote}
                  value={stuckNote}
                  onChange={(event) => setStuckNote(event.target.value)}
                />
              </div>
              <Button size="xs" type="submit" disabled={busy}>
                <Send />
                {CARD.tellAgent}
              </Button>
            </form>
          ) : null}
        </>
      ) : null}
      {unseen && canStep ? (
        <div className="flex flex-wrap gap-1.5">
          <Button size="xs" variant="outline" disabled={busy} onClick={() => say("stepDone")}>
            <RefreshCw />
            {CARD.checkAgain}
          </Button>
        </div>
      ) : null}
      {state.kind === "didNotHappen" && props.ask.action_state_text?.trim() ? (
        <details className="text-muted-foreground text-xs">
          <summary className="cursor-pointer select-none">{CARD.details}</summary>
          <p className="mt-1 whitespace-pre-wrap break-words">{props.ask.action_state_text}</p>
        </details>
      ) : null}
      {canDismiss ? (
        <div className="flex flex-wrap gap-1.5">
          {canRetryHere ? (
            <Button size="xs" variant="outline" disabled={busy} onClick={() => say("retry")}>
              <RefreshCw />
              {CARD.tryAgain}
            </Button>
          ) : null}
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => say("confirm")}>
            <Ban />
            {CARD.dontRunIt}
          </Button>
        </div>
      ) : null}
      {canSay && said === null ? (
        <div className="flex flex-wrap gap-1.5">
          <Button size="xs" variant="outline" disabled={busy} onClick={() => say("confirm")}>
            <Check />
            {CARD.looksRight}
          </Button>
          <Button size="xs" variant="outline" disabled={busy} onClick={() => say("object")}>
            <TriangleAlert />
            {CARD.somethingWrong}
          </Button>
        </div>
      ) : null}
      {problem ? <ZmProblemNote problem={problem} /> : null}
    </section>
  );
}

/** How long "Checking…" waits for zm's check before it offers Check again (Z3 UX plan 3.4). */
const STEP_UNSEEN_MS = 2 * 60_000;

/** The current time, re-read every `everyMs` while `active`, so a waiting sentence moves on. */
function useNow(everyMs: number, active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a clock is outside React
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs, active]);
  return now;
}
