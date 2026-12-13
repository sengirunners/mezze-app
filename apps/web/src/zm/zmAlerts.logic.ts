import type { MergedRow } from "@t3tools/zm-client/merge";
import { mergeTerminals } from "@t3tools/zm-client/agents";
import { canRetry, cardState, decidedTurn } from "@t3tools/zm-client/cardState";
import {
  answeredByReader,
  askDefault,
  personMail,
  type AskGroup,
  asksForReader,
  groupAsks,
} from "@t3tools/zm-client/decisions";
import { isTeammateNote } from "@t3tools/zm-client/teamChat";
import type { AutomationSummary, ZmAutomationList } from "@t3tools/zm-client/automations";
import type {
  ZmAgent,
  ZmAgentList,
  ZmAsk,
  ZmDecisionList,
  ZmMail,
  ZmTeamRoom,
} from "@t3tools/zm-client/schema";

import { decisionRoute } from "./zmDecisionRoute";

/** What the last look saw; `null` until a first look, which only remembers. */
export interface ZmAlertSeen {
  readonly asks: ReadonlyArray<string> | null;
  readonly failed: ReadonlyArray<string> | null;
  readonly mail: ReadonlyArray<string> | null;
  readonly team: ReadonlyArray<string> | null;
  readonly incidents: ReadonlyArray<string> | null;
  readonly waiting: ReadonlyArray<string> | null;
}

export const NOTHING_SEEN: ZmAlertSeen = {
  asks: null,
  failed: null,
  mail: null,
  team: null,
  incidents: null,
  waiting: null,
};

const ASK_SUMMARY_OVER = 3;

/** Each summary opens the first card on the machine that supplied its list. */
export function askAlerts(groups: ReadonlyArray<AskGroup>, rows: ReadonlyArray<MergedRow>) {
  if (groups.length === 0) return [];
  const sources = new Map(rows.map(({ entry, from }) => [entry.ask?.id, from]));
  const bySource = new Map<string, ZmAsk[]>();
  for (const { primary } of groups) {
    const ask = primary.ask!;
    const source = sources.get(ask.id)!;
    const batch = bySource.get(source);
    if (batch) batch.push(ask);
    else bySource.set(source, [ask]);
  }
  return Array.from(bySource).flatMap(([source, asks]) =>
    (asks.length > ASK_SUMMARY_OVER ? [asks] : asks.map((ask) => [ask])).map((batch) => ({
      asks: batch,
      route: decisionRoute(source, batch[0]!.id),
    })),
  );
}

/** An agent stopped at a prompt alerts only once it has waited this long. */
export const AGENT_WAIT_MS = 2 * 60_000;

/** A failing automation alerts once per local day: again the next day if it still fails. */
const dayOf = (now: number) => `@${new Date(now).toDateString()}`;

// An ask zm decided by default waits on nobody here: it is folded, never badged or alerted.
const readerAskGroups = (list: ZmDecisionList) =>
  groupAsks(
    asksForReader(list.decisions, list.reader ?? [], list.readerPerson).filter(
      (entry) => askDefault(entry.ask!)?.kind !== "applied",
    ),
  );

const readerOf = (list: ZmDecisionList) => ({
  names: list.reader ?? [],
  person: list.readerPerson,
});

/** The reader's approved asks whose action failed and can run again, until they confirm it. */
const failedActions = (list: ZmDecisionList, now: number): ReadonlyArray<ZmAsk> =>
  list.decisions.flatMap((entry) => {
    const ask = entry.ask;
    return ask?.decision !== undefined &&
      canRetry(ask, now) &&
      answeredByReader(ask, list.reader ?? [], list.readerPerson)
      ? [ask]
      : [];
  });

/** Answered cards that are the reader's turn: their own step not done yet, a failure to retry. */
const decidedOnYou = (list: ZmDecisionList, now: number) =>
  list.decisions.filter(
    (entry) => entry.ask !== undefined && decidedTurn(entry.ask, readerOf(list), now) === "you",
  ).length;

/**
 * What Decisions' Needs you holds from this list: the reader's open ask groups and the answered
 * cards that are their turn. Work labelled for them with no ask is a to-do, and work in flight on
 * their answer waits on others: neither counts. The Dock and panel toggle badge it.
 */
export function pendingDecisionCount(list: ZmDecisionList, now: number): number {
  return readerAskGroups(list).length + decidedOnYou(list, now);
}

/** The first ask group Decisions shows the reader, for a shortcut that opens it. */
export const firstPendingAskId = (list: ZmDecisionList): string | undefined =>
  readerAskGroups(list)[0]?.primary.ask?.id;

/**
 * One look at the reader's asks, inbox, Team chat, automations and agents: what is new since the
 * last look, one alert each, and the badge (plan 2.4). A group any of whose asks was seen is not
 * new, and a list that could not be read (`null`) keeps its last look, so nothing alerts twice.
 * Room chatter, agent reports and asks decided by default never alert or badge.
 */
export function zmAlertStep(
  seen: ZmAlertSeen,
  input: {
    readonly decisions: ZmDecisionList | null;
    readonly mail: ReadonlyArray<ZmMail> | null;
    readonly team: ZmTeamRoom | null;
    readonly automations: ZmAutomationList | null;
    readonly agents: ZmAgentList | null;
    readonly now: number;
  },
): {
  readonly asks: ReadonlyArray<AskGroup>;
  /** Approved asks whose action failed and can run again: Went wrong, once each. */
  readonly failed: ReadonlyArray<ZmAsk>;
  /** Asks that waited on the reader and someone else answered: a toast, never a banner or badge. */
  readonly taken: ReadonlyArray<{ readonly by: string; readonly choice: string }>;
  readonly mail: ReadonlyArray<ZmMail>;
  readonly team: ReadonlyArray<ZmMail>;
  readonly broken: ReadonlyArray<AutomationSummary>;
  readonly waiting: ReadonlyArray<ZmAgent>;
  readonly badge: number | null;
  readonly seen: ZmAlertSeen;
} {
  let asks: ReadonlyArray<AskGroup> = [];
  let badge: number | null = null;
  let seenAsks = seen.asks;
  let failed: ReadonlyArray<ZmAsk> = [];
  let taken: ReadonlyArray<{ readonly by: string; readonly choice: string }> = [];
  let seenFailed = seen.failed;
  if (input.decisions !== null) {
    const groups = readerAskGroups(input.decisions);
    const failing = failedActions(input.decisions, input.now);
    badge = pendingDecisionCount(input.decisions, input.now);
    const before = new Set(seen.asks ?? []);
    if (seen.asks !== null) {
      asks = groups.filter(
        (group) => ![group.primary, ...group.duplicates].some((entry) => before.has(entry.ask!.id)),
      );
    }
    seenAsks = groups.flatMap((group) =>
      [group.primary, ...group.duplicates].map((entry) => entry.ask!.id),
    );
    if (seen.failed !== null) {
      const before = new Set(seen.failed);
      failed = failing.filter((ask) => !before.has(ask.id));
    }
    // With no identity at all nobody can say it was someone else (cardState keeps it theirs).
    const names = input.decisions.reader ?? [];
    const person = input.decisions.readerPerson;
    const reader = names.length > 0 || (person?.length ?? 0) > 0 ? { names, person } : undefined;
    const said = new Map<string, { readonly by: string; readonly choice: string }>();
    for (const entry of input.decisions.decisions) {
      if (!entry.ask || !before.has(entry.ask.id)) continue;
      const state = cardState(entry.ask, reader);
      // One answer to a group of asks (same_as) is one toast.
      if (state.kind === "answeredElsewhere" && state.by && state.choice) {
        said.set(`${state.by}\n${state.choice}`, { by: state.by, choice: state.choice });
      }
    }
    taken = [...said.values()];
    seenFailed = failing.map((ask) => ask.id);
  }

  let mail: ReadonlyArray<ZmMail> = [];
  let seenMail = seen.mail;
  if (input.mail !== null) {
    const human = personMail(input.mail).filter((entry) => !entry.acked_at);
    if (seen.mail !== null) {
      const before = new Set(seen.mail);
      mail = human
        .filter((entry) => !before.has(entry.id))
        .toSorted((left, right) => left.created.localeCompare(right.created));
    }
    seenMail = human.map((entry) => entry.id);
    if (badge !== null) badge += human.length;
  }
  let team: ReadonlyArray<ZmMail> = [];
  let seenTeam = seen.team;
  if (input.team !== null) {
    const { me } = input.team;
    if (seen.team !== null) {
      // Mail already alerted from the inbox (a nudge to the reader) alerts once. Only a note to
      // the reader alerts; mail to everyone is room chatter, shown by Team chat's dot.
      const before = new Set([...seen.team, ...mail.map((entry) => entry.id)]);
      team = input.team.mail
        .filter((entry) => isTeammateNote(entry, (address) => address === me))
        .filter((entry) => !before.has(entry.id))
        .toSorted((left, right) => left.created.localeCompare(right.created));
    }
    seenTeam = input.team.mail.map((entry) => entry.id);
  }
  let broken: ReadonlyArray<AutomationSummary> = [];
  let seenIncidents = seen.incidents;
  if (input.automations !== null) {
    const failing = input.automations.automations.filter((entry) => entry.incidentAt !== null);
    if (seen.incidents !== null) {
      const before = new Set(seen.incidents);
      broken = failing.filter((entry) => !before.has(`${entry.taskId}${dayOf(input.now)}`));
    }
    // Today's alerts stay remembered after a recovery, so a second failure that day is quiet.
    const today = dayOf(input.now);
    seenIncidents = [
      ...new Set([
        ...(seen.incidents ?? []).filter((key) => key.endsWith(today)),
        ...failing.map((entry) => `${entry.taskId}${today}`),
      ]),
    ];
    if (badge !== null) badge += failing.length;
  }
  let waiting: ReadonlyArray<ZmAgent> = [];
  let seenWaiting = seen.waiting;
  const agents = input.agents;
  // Without its own machine name the list cannot say which agents are here.
  if (agents?.machine !== undefined) {
    // A terminal agent at a prompt has no ask or mail to alert from. A pipe session's thread
    // notifies itself, and an agent with an open ask or unread mail alerted through that.
    const spoke = new Set([
      ...(input.decisions?.decisions ?? []).flatMap((entry) => entry.ask?.asked_by ?? []),
      ...(input.mail ?? []).filter((entry) => !entry.acked_at).map((entry) => entry.from),
    ]);
    // One that stopped under two minutes ago is not remembered yet, so it alerts once it has.
    const prompted = mergeTerminals(agents.agents)
      .map((entry) => entry.agent)
      .filter((agent) => {
        if (agent.state !== "needs_human" || agent.machine !== agents.machine || agent.pipe) {
          return false;
        }
        const since = Date.parse(agent.activity_at ?? agent.updated ?? "");
        return Number.isNaN(since) || input.now - since >= AGENT_WAIT_MS;
      });
    // Without both lists an agent's ask or mail can't be told from a prompt; remember, don't alert.
    if (seen.waiting !== null && input.decisions !== null && input.mail !== null) {
      const before = new Set(seen.waiting);
      waiting = prompted.filter((agent) => !before.has(agent.address) && !spoke.has(agent.address));
    }
    seenWaiting = prompted.map((agent) => agent.address);
    if (badge !== null) badge += prompted.filter((agent) => !spoke.has(agent.address)).length;
  }
  return {
    asks,
    failed,
    taken,
    mail,
    team,
    broken,
    waiting,
    badge,
    seen: {
      asks: seenAsks,
      failed: seenFailed,
      mail: seenMail,
      team: seenTeam,
      incidents: seenIncidents,
      waiting: seenWaiting,
    },
  };
}
