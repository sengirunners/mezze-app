import { type CardReader, decidedTurn, readerStep } from "@t3tools/zm-client/cardState";
import { type AskGroup, isNotChecked, selectedAsk } from "@t3tools/zm-client/decisions";
import type { ZmDecision, ZmDecisionList } from "@t3tools/zm-client/schema";

/** Only the notification Mac's current read can confirm what happened to this exact ask. */
export function notificationDecision(list: ZmDecisionList | null, id: string) {
  if (!list) return { kind: "unavailable" } as const;
  const group = selectedAsk(list.decisions, id);
  if (group) return { kind: "open", group } as const;
  const status = list.decisions.find((entry) => entry.ask?.id === id)?.ask?.status;
  if (status === "withdrawn") return { kind: "withdrawn" } as const;
  if (status === "answered" || status === "recorded") return { kind: "answered" } as const;
  return { kind: "unavailable" } as const;
}

const timeOr = (at: string | undefined, none: number) => {
  const time = at ? Date.parse(at) : Number.NaN;
  return Number.isNaN(time) ? none : time;
};

/**
 * Open cards zm could not check leave the open ones and follow them (zm-eakh.54.40, as the
 * desktop's Not checked lane): soonest deadline first, those with none after.
 */
export function splitNotChecked(groups: ReadonlyArray<AskGroup>): {
  readonly open: ReadonlyArray<AskGroup>;
  readonly notChecked: ReadonlyArray<AskGroup>;
} {
  const open: Array<AskGroup> = [];
  const notChecked: Array<AskGroup> = [];
  for (const group of groups) {
    const ask = group.primary.ask!;
    // An owner released it: an ordinary open card again (`cardState`'s held rule).
    (isNotChecked(ask) && !ask.released_unchecked ? notChecked : open).push(group);
  }
  const deadline = (group: AskGroup) => timeOr(group.primary.ask!.by, Number.POSITIVE_INFINITY);
  notChecked.sort((a, b) => {
    const left = deadline(a);
    const right = deadline(b);
    return left === right ? 0 : left < right ? -1 : 1;
  });
  return { open, notChecked };
}

/** Decided cards Home shows, as many as the desktop's Decided list. */
export const DECIDED_LIMIT = 25;

/**
 * Decided cards on Home, newest decision first, by whose turn (`decidedTurn`, as the desktop): a
 * failure the reader can retry is Went wrong until they retry or confirm it; work in flight on
 * their answer waits on others; the rest fold under Decided. A card waiting on the reader's own
 * step on a site is left out until the phone carries that step (T20b).
 */
export function decidedCards(
  decisions: ReadonlyArray<ZmDecision>,
  reader: CardReader,
  now: number,
): {
  readonly wentWrong: ReadonlyArray<ZmDecision>;
  readonly waiting: ReadonlyArray<ZmDecision>;
  readonly decided: ReadonlyArray<ZmDecision>;
} {
  const wentWrong: Array<ZmDecision> = [];
  const waiting: Array<ZmDecision> = [];
  const decided: Array<ZmDecision> = [];
  for (const entry of decisions) {
    const ask = entry.ask;
    if (!ask?.decision || ask.status === "open") continue;
    if (readerStep(ask, reader)) continue;
    const turn = decidedTurn(ask, reader, now);
    (turn === "you" ? wentWrong : turn === "others" ? waiting : decided).push(entry);
  }
  const newest = (a: ZmDecision, b: ZmDecision) =>
    timeOr(b.ask!.decision!.time, 0) - timeOr(a.ask!.decision!.time, 0);
  return {
    wentWrong: wentWrong.sort(newest),
    waiting: waiting.sort(newest),
    decided: decided.sort(newest).slice(0, DECIDED_LIMIT),
  };
}
