import { answeredByReader } from "./decisions.ts";
import type { PendingState } from "./pendingAnswers.ts";
import type { ZmAsk, ZmAskCard } from "./schema.ts";

/**
 * The state a decision card shows (Z3 UX plan 3.2), read from zm's fields only: never from
 * `action_state_text` or mail lines. Times stay ISO; each client formats them local and relative.
 */
export type CardState =
  | { readonly kind: "waiting" }
  /** zm's judge could not check the card, so zm holds it until an owner releases it. */
  | { readonly kind: "held"; readonly since: string | undefined }
  /** The reader pressed a choice and Z3 is holding it for Undo, or sending it. */
  | { readonly kind: "sending"; readonly label: string }
  | { readonly kind: "working"; readonly queued: boolean; readonly since: string | undefined }
  | { readonly kind: "handedOver"; readonly at: string; readonly machine: string | undefined }
  /** `checkedBy` is set when a person recorded it done with evidence rather than a passing check. */
  | {
      readonly kind: "done";
      readonly at: string | undefined;
      readonly evidence: string | undefined;
      readonly checkedBy: string | undefined;
    }
  /** `objected`: an owner already said something is wrong with it. */
  | { readonly kind: "ranNotChecked"; readonly at: string | undefined; readonly objected: boolean }
  | {
      readonly kind: "didNotHappen";
      readonly reason: string | undefined;
      readonly plain?: { readonly why: string; readonly next: string };
    }
  | { readonly kind: "saidYes"; readonly at: string | undefined; readonly checkFailed: boolean }
  /**
   * The work waits on the reader's own step on a service's site. `checkingSince`: they said they
   * did it and zm's check has not answered yet. `stuckSince`: they said they are stuck since they
   * last said they did it, and it is still their turn.
   */
  | {
      readonly kind: "yourStep";
      readonly step: OwnerStep;
      readonly checkingSince: string | undefined;
      readonly stuckSince?: string;
    }
  /** Answered by the reader, and nothing runs. */
  | { readonly kind: "answered" }
  | {
      readonly kind: "answeredElsewhere";
      readonly by: string | undefined;
      readonly choice: string | undefined;
    }
  | { readonly kind: "withdrawn" }
  /** An action state this client does not know yet; the card shows zm's own words for it. */
  | { readonly kind: "other"; readonly state: string | undefined };

export interface CardReader {
  /** The reader's approver names, and their directory person ids when zm gives them. */
  readonly names: ReadonlyArray<string>;
  readonly person?: ReadonlyArray<string> | undefined;
}

const LIVE = new Set(["queued", "running", "approved"]);

/** A card's `owner_step` with a link a button may open: https only, its host as the domain. */
export interface OwnerStep {
  readonly label: string;
  readonly steps: ReadonlyArray<string>;
  readonly link: string;
  readonly domain: string;
  readonly minutes: number | undefined;
}

/**
 * The card's owner step, or undefined when it has none or its link is not plain https (zm refuses
 * those; an older or foreign answer is never opened). The domain shown is the URL's own host.
 */
export function ownerStepOf(ask: ZmAsk): OwnerStep | undefined {
  const step = ask.card?.owner_step;
  if (!step) return undefined;
  let url: URL;
  try {
    url = new URL(step.link);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname) return undefined;
  return {
    label: step.label,
    steps: step.steps,
    link: url.href,
    domain: url.hostname.replace(/^www\./, ""),
    minutes: step.minutes,
  };
}

/** Who does the work a card's yes leads to. */
export type CardKind = "yours" | "agent" | "choice";

/**
 * Read from the card's structured fields only. An owner step wins over an action: the reader's
 * own step comes first even when an agent follows it.
 */
export function cardKind(card: ZmAskCard): CardKind {
  if (card.owner_step) return "yours";
  return card.action ? "agent" : "choice";
}

function chosenLabel(ask: ZmAsk): string | undefined {
  const key = ask.decision?.decision;
  return (
    ask.decision?.answer ?? ask.card?.choices.find((choice) => choice.key === key)?.label ?? key
  );
}

export function cardState(
  ask: ZmAsk,
  reader?: CardReader,
  pending?: { readonly label: string; readonly state: PendingState },
): CardState {
  if (ask.status === "withdrawn") return { kind: "withdrawn" };
  const decision = ask.decision;
  // Without the reader's identity nobody can say it was someone else, so the card stays theirs.
  if (decision && reader && !answeredByReader(ask, reader.names, reader.person)) {
    return { kind: "answeredElsewhere", by: decision.approver, choice: chosenLabel(ask) };
  }
  if (pending && (pending.state.kind === "held" || pending.state.kind === "sending")) {
    return { kind: "sending", label: pending.label };
  }
  const action = ask.action_state;
  const decidedAt = decision?.time;
  if (action) {
    const state = action.state;
    // A lane's failing check hands a person's step back to them: their turn, not the lane's.
    if (state && LIVE.has(state) && action.relaned_at && action.relane_task && !ask.your_step) {
      return { kind: "handedOver", at: action.relaned_at, machine: action.relane_machine };
    }
    switch (state) {
      case "queued":
        return { kind: "working", queued: true, since: decidedAt };
      case "running":
        return { kind: "working", queued: false, since: action.started_at ?? decidedAt };
      case "approved": {
        const step = ownerStepOf(ask);
        if (step) {
          const checking = !ask.your_step && action.step_done_at !== undefined;
          const stuck = action.step_stuck_at;
          const stuckNow =
            !checking &&
            stuck !== undefined &&
            // A time that does not parse shows the stuck line rather than hiding it.
            !(Date.parse(stuck) <= Date.parse(action.step_done_at ?? ""));
          return {
            kind: "yourStep",
            step,
            checkingSince: checking ? action.step_done_at : undefined,
            ...(stuckNow ? { stuckSince: stuck } : {}),
          };
        }
        return {
          kind: "saidYes",
          at: decidedAt,
          checkFailed: action.check_exit !== undefined && action.check_exit !== 0,
        };
      }
      case "done":
        if (action.verified_at || action.done_evidence || action.confirmed_at) {
          const byEvidence = !action.verified_at && action.done_evidence !== undefined;
          return {
            kind: "done",
            at: action.verified_at ?? action.confirmed_at ?? action.ended_at,
            evidence: byEvidence ? action.done_evidence : undefined,
            checkedBy: byEvidence ? action.checked_by : undefined,
          };
        }
        return {
          kind: "ranNotChecked",
          at: action.ended_at,
          objected: ask.objection !== undefined,
        };
      case "failed":
        return {
          kind: "didNotHappen",
          reason: action.reason,
          ...(action.outcome?.plain.trim() &&
            action.outcome.next_what.trim() && {
              plain: { why: action.outcome.plain, next: action.outcome.next_what },
            }),
        };
      default:
        return { kind: "other", state };
    }
  }
  if (ask.status === "open") {
    return ask.not_checked && !ask.released_unchecked
      ? { kind: "held", since: ask.not_checked_since }
      : { kind: "waiting" };
  }
  return { kind: "answered" };
}

/**
 * The reader's own owner step on this ask, when the work waits on it (or zm is checking it):
 * the card is for them by name or directory person and reads as `yourStep`.
 */
export function readerStep(
  ask: ZmAsk,
  reader: CardReader,
): Extract<CardState, { kind: "yourStep" }> | undefined {
  const forReader =
    (ask.owner !== undefined && reader.names.includes(ask.owner)) ||
    (ask.owner_person !== undefined && (reader.person ?? []).includes(ask.owner_person));
  if (!forReader) return undefined;
  const state = cardState(ask, reader);
  return state.kind === "yourStep" ? state : undefined;
}

/** A failed action zm may start again now, identical (`action/retry`), until an owner confirms it. */
export function canRetry(ask: ZmAsk, now: number): boolean {
  const action = ask.action_state;
  return (
    action?.state === "failed" &&
    action.retryable === true &&
    action.confirmed_at === undefined &&
    Date.parse(action.retry_until ?? "") > now
  );
}

const IN_FLIGHT = new Set<CardState["kind"]>(["working", "handedOver", "saidYes", "yourStep"]);

/**
 * Whose turn an answered card is, for Decisions: `you` for the reader's own step not done yet and
 * a failure of theirs they can retry; `others` for work in flight on their answer (running,
 * approved and not done, a step someone said is done or another person's step). Anything else is
 * undefined: decided, nothing waits on anyone here. Read from zm's fields via `cardState`.
 */
export function decidedTurn(
  ask: ZmAsk,
  reader: CardReader,
  now: number,
): "you" | "others" | undefined {
  const step = readerStep(ask, reader);
  if (step) return step.checkingSince === undefined ? "you" : "others";
  if (ask.status === "open" || !answeredByReader(ask, reader.names, reader.person)) {
    return undefined;
  }
  if (canRetry(ask, now)) return "you";
  return IN_FLIGHT.has(cardState(ask, reader).kind) ? "others" : undefined;
}
