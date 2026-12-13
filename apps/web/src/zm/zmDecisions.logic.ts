import {
  groupAsks,
  isNotChecked,
  isPullRequestAsk,
  routeAsks,
  type askAction,
} from "@t3tools/zm-client/decisions";
import { decidedTurn } from "@t3tools/zm-client/cardState";
import type { ZmAskAction, ZmDecision, ZmMail } from "@t3tools/zm-client/schema";

export { groupAsks, routeAsks };

/**
 * Work waiting on a person, split by who it names: unnamed items and the reader's own stay in
 * view; items naming someone else fold under that person.
 */
export function routeWork<T extends { readonly owner_name?: string | undefined }>(
  entries: ReadonlyArray<T>,
  reader: ReadonlyArray<string>,
): { readonly mine: ReadonlyArray<T>; readonly others: ReadonlyArray<readonly [string, T[]]> } {
  const mine: Array<T> = [];
  const others = new Map<string, Array<T>>();
  for (const entry of entries) {
    const owner = entry.owner_name;
    if (!owner || reader.includes(owner)) {
      mine.push(entry);
      continue;
    }
    const list = others.get(owner);
    if (list) list.push(entry);
    else others.set(owner, [entry]);
  }
  return { mine, others: [...others.entries()] };
}

export type AskAction = ReturnType<typeof askAction>;
export type AskGroup = ReturnType<typeof groupAsks<ZmDecision>>[number];

export type TriageEntry =
  | {
      readonly kind: "ask";
      readonly key: string;
      readonly group: AskGroup;
      readonly action: AskAction;
    }
  | { readonly kind: "mail"; readonly key: string; readonly mail: ZmMail }
  | { readonly kind: "work"; readonly key: string; readonly decision: ZmDecision };

/**
 * Act-now first: asks to decide, cards zm's judge could not check (held until released), agents'
 * mail, work labelled for you, pull requests to approve on the phone, then asks that can't
 * be answered here.
 */
const TRIAGE_LANES = ["decide", "unchecked", "mail", "work", "phone", "elsewhere"] as const;
export type TriageLane = (typeof TRIAGE_LANES)[number];

export type TriageRow = TriageEntry & {
  readonly lane: TriageLane;
  /** Set once the person settled it here ("Decided: Ship it", "Acked"). */
  readonly done?: string;
};

export const askEntry = (group: AskGroup, action: AskAction): TriageEntry => ({
  kind: "ask",
  key: `ask:${group.primary.ask!.id}`,
  group,
  action,
});
export const mailEntry = (mail: ZmMail): TriageEntry => ({
  kind: "mail",
  key: `mail:${mail.id}`,
  mail,
});
export const workEntry = (decision: ZmDecision): TriageEntry => ({
  kind: "work",
  key: `work:${decision.work!.id}`,
  decision,
});

/**
 * A pull request's signed receipt comes from the phone, so its ask waits on the phone. An
 * ask no reachable zm of the reader's decides stays in Decide with its own line: "elsewhere" is
 * only for asks no zm answers here (zm-khzu).
 */
export const askLane = (group: AskGroup, action: AskAction): TriageLane =>
  isNotChecked(group.primary.ask!)
    ? "unchecked"
    : action.kind === "decide" || action.kind === "sign-in" || action.kind === "not-owner"
      ? "decide"
      : isPullRequestAsk(group.primary.ask!)
        ? "phone"
        : "elsewhere";

const laneOf = (entry: TriageEntry): TriageLane =>
  entry.kind === "ask" ? askLane(entry.group, entry.action) : entry.kind;

const priorityOf = (entry: TriageEntry) =>
  entry.kind === "ask"
    ? entry.group.primary.priority
    : entry.kind === "work"
      ? entry.decision.priority
      : undefined;

/** A held card's deadline: the soonest first, and one with none after them. */
const deadlineOf = (entry: TriageEntry) => {
  const by = entry.kind === "ask" ? entry.group.primary.ask!.by : undefined;
  const time = by ? Date.parse(by) : Number.NaN;
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
};

const timeOf = (entry: TriageEntry) => {
  const at =
    entry.kind === "ask"
      ? entry.group.primary.ask!.created
      : entry.kind === "mail"
        ? entry.mail.created
        : entry.decision.work!.updated;
  const time = at ? Date.parse(at) : Number.NaN;
  return Number.isNaN(time) ? 0 : time;
};

const compareDeadlines = (a: TriageEntry, b: TriageEntry) => {
  const left = deadlineOf(a);
  const right = deadlineOf(b);
  return left === right ? 0 : left < right ? -1 : 1;
};

/**
 * One list in the order a person acts on it: by lane, then priority, then waiting longest. A
 * settled row keeps its snapshot, and so its slot, until the list is reset: deciding or acking
 * never moves the rows around it, even after zm drops or re-files the item.
 */
export function triage(
  entries: ReadonlyArray<TriageEntry>,
  settled: ReadonlyMap<string, { readonly entry: TriageEntry; readonly done: string }>,
): ReadonlyArray<TriageRow> {
  const rows = new Map<string, TriageRow>();
  for (const entry of entries) rows.set(entry.key, { ...entry, lane: laneOf(entry) });
  for (const [key, { entry, done }] of settled) {
    rows.set(key, { ...entry, lane: laneOf(entry), done });
  }
  return [...rows.values()].toSorted(
    (a, b) =>
      TRIAGE_LANES.indexOf(a.lane) - TRIAGE_LANES.indexOf(b.lane) ||
      (a.lane === "unchecked" ? compareDeadlines(a, b) : 0) ||
      (priorityOf(a) ?? 9) - (priorityOf(b) ?? 9) ||
      timeOf(a) - timeOf(b) ||
      a.key.localeCompare(b.key),
  );
}

/** Open asks the agent of this thread asked, one per card. */
export const threadAskGroups = (
  decisions: ReadonlyArray<ZmDecision>,
  threadId: string,
): ReadonlyArray<AskGroup> =>
  groupAsks(
    decisions.filter((entry) => entry.thread_id === threadId && entry.ask?.status === "open"),
  );

/** The row that shows this ask: its own, or the one its card's first ask stands in for. */
export const askRowKey = (groups: ReadonlyArray<AskGroup>, askId: string): string | undefined => {
  const group = groups.find((candidate) =>
    [candidate.primary, ...candidate.duplicates].some((entry) => entry.ask?.id === askId),
  );
  return group ? `ask:${group.primary.ask!.id}` : undefined;
};

/**
 * What picking `choiceKey` runs on the server, for a card that carries an action: the choice
 * named by `action.on` runs it, every other choice runs nothing. Samples stay raw strings for
 * React to render as text; they come from other agents and are never markup.
 */
export function choiceConsequence(
  action: ZmAskAction | undefined,
  choiceKey: string,
):
  | { readonly runs: boolean; readonly line: string; readonly samples: ReadonlyArray<string> }
  | undefined {
  if (!action) return undefined;
  if (choiceKey !== action.on) return { runs: false, line: "Runs nothing", samples: [] };
  if (action.kind === "ack-mail") {
    const count = action.count ?? action.ids?.length ?? 0;
    return {
      runs: true,
      line: `Runs: acks ${count} ${count === 1 ? "mail" : "mails"} as you`,
      samples: [...new Set(action.samples)].slice(0, 3),
    };
  }
  return { runs: true, line: ACTION_LINES[action.kind] ?? "Runs a step for you", samples: [] };
}

// Where it runs is the action box's "Runs on" line, so these say only what happens.
const ACTION_LINES: Partial<Record<string, string>> = {
  run: "Starts the work for you",
  hand: "Your own agent does the work",
  command: "Runs one command",
  "authorize-key": "Gives a machine access",
};

/**
 * The choice a digit picks on an open card. A dialog the card opened (its media) is portaled, but
 * React still bubbles its keys to the card, so only keys from inside the card's own DOM count.
 */
export function choiceForKey<C>(
  key: {
    readonly key: string;
    readonly modified: boolean;
    readonly typing: boolean;
    readonly fromInside: boolean;
  },
  choices: ReadonlyArray<C>,
): C | undefined {
  if (key.modified || key.typing || !key.fromInside || !/^[1-9]$/.test(key.key)) return undefined;
  return choices[Number(key.key) - 1];
}

/**
 * Answered cards by whose turn they are (`decidedTurn`): `yours` sit in Needs you, `waiting` fold
 * under Waiting on others until they are the reader's turn again, `rest` is every other decision.
 */
export function splitDecided(
  decisions: ReadonlyArray<ZmDecision>,
  reader: ReadonlyArray<string>,
  readerPerson: ReadonlyArray<string> | undefined,
  now: number,
): {
  readonly yours: ReadonlyArray<ZmDecision>;
  readonly waiting: ReadonlyArray<ZmDecision>;
  readonly rest: ReadonlyArray<ZmDecision>;
} {
  const yours: Array<ZmDecision> = [];
  const waiting: Array<ZmDecision> = [];
  const rest: Array<ZmDecision> = [];
  for (const decision of decisions) {
    const turn = decision.ask
      ? decidedTurn(decision.ask, { names: reader, person: readerPerson }, now)
      : undefined;
    (turn === "you" ? yours : turn === "others" ? waiting : rest).push(decision);
  }
  return { yours, waiting, rest };
}
