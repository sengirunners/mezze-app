import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import type { AsyncResult } from "effect/reactivity";

import { isLaneAsk } from "./lanes.ts";
import type { PendingOutcome } from "./pendingAnswers.ts";
import { RELEASE_UNCHECKED } from "./schema.ts";
import { SECRET_ACTION } from "./secretDrop.ts";

import type {
  ZmApproverStatus,
  ZmAsk,
  ZmAskAction,
  ZmChooseInput,
  ZmChooseResult,
  ZmDecideInput,
  ZmDecision,
  ZmDirectoryPerson,
  ZmMail,
  ZmOwnerStatus,
  ZmPerson,
  ZmPriorDecision,
  ZmProblem,
} from "./schema.ts";

export const isPullRequestAsk = (ask: ZmAsk) =>
  Boolean(ask.subject?.pr) || Boolean(ask.subject?.repo);

/** What a pull request ask approves, as `owner/name #382 · 9d7e545`. */
export function pullRequestSubject(ask: ZmAsk): string | undefined {
  const { repo, head_sha: head } = ask.subject ?? {};
  // zm sends `pr: 0` and `repo: ""` on asks that are not about a pull request.
  const pr = ask.subject?.pr || undefined;
  if (!repo && pr === undefined) return undefined;
  return [
    [repo?.split("/").slice(-2).join("/"), pr === undefined ? undefined : `#${pr}`]
      .filter(Boolean)
      .join(" "),
    head?.slice(0, 7),
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * Inbox mail Decisions lists: a person's note to the reader (zm SPEC 9 "For you"). An agent's mail
 * to a person is a report (SPEC 9 "Reports"), which Team chat's Updates show, never here, even from
 * an older zm; an OWNER DECISION receipt records an answer and a "withdrawn by" notice that none is
 * coming.
 */
export const personMail = (mail: ReadonlyArray<ZmMail>): ReadonlyArray<ZmMail> =>
  mail.filter(
    (entry) =>
      entry.for_you !== undefined &&
      entry.from.startsWith("human:") &&
      entry.kind !== "report" &&
      !entry.body.startsWith("OWNER DECISION") &&
      !entry.body.startsWith("withdrawn by "),
  );

const SESSION_ADDRESS = /^([^:/\s]+)\/[0-9a-f]{8}$/;

/** The machine of an agent session's address (`<machine>/<id8>`); undefined for anyone else. */
export const sessionMachine = (address: string): string | undefined =>
  SESSION_ADDRESS.exec(address)?.[1];

/**
 * Whether an agent reads replies to a report: `live` for a live session, `resumable` for an ended
 * one whose thread Z3 here resumes with the reply (`resume: "here"`), `ended` for any other session
 * no longer listed, `other` for anyone else (zm itself, a person, or a job running as one), which
 * has no agent to answer.
 */
export function reportSender(
  report: { readonly from: string; readonly resume?: "here" | "elsewhere" | undefined },
  live: ReadonlySet<string>,
): "live" | "resumable" | "ended" | "other" {
  if (live.has(report.from)) return "live";
  if (sessionMachine(report.from) === undefined) return "other";
  return report.resume === "here" ? "resumable" : "ended";
}

/**
 * What a person's #agents post says under it, and whether its reply box opens; `sender` is that of
 * the mail a reply answers (`replyTarget`). An answer from an agent that ended out of reach is shut.
 */
export function postReach(sender: "live" | "resumable" | "ended" | "other" | undefined): {
  readonly line: string;
  readonly open: boolean;
} {
  if (sender === "ended")
    return {
      line: "Every agent on the project saw this; the one that answered last has ended, so no one will read a reply.",
      open: false,
    };
  return {
    line: "Every agent on the project sees this at its next step, without being woken; answers show under it.",
    open: true,
  };
}

/**
 * Who sees a reply to a report, whether anyone reads it, and whether a reply can be written. Owners
 * reports and their replies are on every teammate's Updates; a private reply waits in the sender's
 * mailbox, which an ended session or a job never reads, but `machine:<m>`'s goes to its next agent.
 * An ended agent Z3 here can resume reads a reply as a new turn in its thread.
 */
export function replyReach(
  report: {
    readonly from: string;
    readonly to?: string | undefined;
    readonly resume?: "here" | "elsewhere" | undefined;
  },
  sender: "live" | "resumable" | "ended" | "other",
): { readonly line: string; readonly open: boolean } {
  const machine = report.resume === "elsewhere" ? sessionMachine(report.from) : undefined;
  const ended =
    machine === undefined
      ? "the agent that posted has ended"
      : `the agent that posted ended on ${machine}, so only Mezze there can resume it`;
  if (report.to === "owners") {
    const reader =
      sender === "live" || sender === "resumable"
        ? "the agent that posted reads them"
        : sender === "ended"
          ? ended
          : report.from.startsWith("machine:")
            ? "zm sent this, so they go to that machine's next agent"
            : "no agent reads them";
    return { line: `Everyone on the project sees replies; ${reader}.`, open: true };
  }
  if (sender === "live" || sender === "resumable")
    return { line: "Only you see this; the agent that posted reads your reply.", open: true };
  if (report.from.startsWith("machine:"))
    return {
      line: "Only you see this; zm sent it, so a reply goes to that machine's next agent.",
      open: true,
    };
  return {
    line:
      sender === "ended"
        ? machine === undefined
          ? "Only you see this; the agent that posted has ended, so no one will read a reply."
          : `Only you see this; ${ended}.`
        : "Only you see this; no agent posted it, so no one will read a reply.",
    open: false,
  };
}

/** What a person sends back when a report should have been a decision: the agent files the card. */
export const TURN_INTO_DECISION =
  "This needs a decision from me, not a report. File it now as a zm ask new card (context, the question, " +
  "2 to 4 choices, your recommendation; --to human:<name> for one person), then keep working on your recommendation.";

/** What sharing a for-you item to Team chat posts: who sent it, then its words. */
export const sharedToTeam = (mail: ZmMail): string =>
  `Shared from my Decisions (${mail.from}):\n\n${mail.body}`;

/**
 * What the person can do with this ask: decide it as the project's owner, sign in with GitHub
 * first, or nothing here (with why). `refused` is set once zm turned down an answer as not the
 * owner's; `linked` is a GitHub login this page just linked, before zm's read catches up.
 */
export function askAction(
  ask: ZmAsk,
  owner: ZmOwnerStatus | undefined,
  options: { readonly refused: boolean; readonly linked: string | null },
):
  | { readonly kind: "decide" }
  | { readonly kind: "sign-in" }
  | { readonly kind: "not-owner" }
  | { readonly kind: "elsewhere"; readonly reason: string } {
  if (isPullRequestAsk(ask)) {
    return {
      kind: "elsewhere",
      reason: "A pull request's ask is answered on zm's approvals page.",
    };
  }
  if (ask.status !== "open" || !ask.card) {
    return { kind: "elsewhere", reason: "This ask can't be answered here." };
  }
  const decides = options.refused ? false : (owner?.decides ?? null);
  if (decides !== false) return { kind: "decide" };
  return (owner?.github ?? options.linked) ? { kind: "not-owner" } : { kind: "sign-in" };
}

/** An environment that could send an owner's answer: its name and its zm's owner reads. */
export interface AnswerVia<E extends string = string> {
  readonly environmentId: E;
  readonly label: string;
  /** Undefined while reading; null when it has no zm to ask (not a Z3, or its read failed). */
  readonly owners: ReadonlyArray<ZmOwnerStatus> | null | undefined;
}

/** The key `refused` holds for a project zm turned down as not the owner's on one environment. */
export const refusedKey = (environmentId: string, project: string) =>
  `${environmentId}\u0000${project}`;

/**
 * Which environment sends the owner's answer to a `project` ask: the tab's environment only lists
 * it (zm-khzu). Candidates come in preference order; the first whose zm decides wins, else the
 * first that can't say yet (still reading, or its zm didn't answer), else the first that read, so
 * the card's sign-in or not-owner line is about it. `owner` is its read, with `refused` applied.
 */
export function answerVia<E extends string>(
  project: string | undefined,
  candidates: ReadonlyArray<AnswerVia<E>>,
  refused: ReadonlyArray<string>,
):
  | {
      readonly via: AnswerVia<E>;
      readonly owner: ZmOwnerStatus | undefined;
      readonly refused: boolean;
    }
  | undefined {
  const reads = candidates
    .filter((candidate) => candidate.owners !== null)
    .map((candidate) => {
      const owner = candidate.owners?.find((status) => status.project === project);
      const wasRefused =
        project !== undefined && refused.includes(refusedKey(candidate.environmentId, project));
      return {
        via: candidate,
        owner,
        refused: wasRefused,
        decides: wasRefused ? false : (owner?.decides ?? null),
      };
    });
  const pick =
    reads.find((read) => read.decides === true) ??
    reads.find((read) => read.decides === null) ??
    reads[0];
  return pick && { via: pick.via, owner: pick.owner, refused: pick.refused };
}

/**
 * Said on a card the tab lists but another environment answers: whose zm the tab's is when it
 * is not the owner's, and which machine sends the answer. Nothing when the tab answers itself.
 */
export function answerViaLine(
  listing: AnswerVia,
  via: AnswerVia,
  project: string | undefined,
): string | undefined {
  if (via.environmentId === listing.environmentId) return undefined;
  const there = listing.owners?.find((status) => status.project === project);
  const here = via.owners?.find((status) => status.project === project);
  const who = there?.identity ?? there?.github;
  // Not an owner there but the same person here (another authority's rule): not "not you".
  if (there?.decides === false && (!who || who !== (here?.identity ?? here?.github))) {
    return `zm on ${listing.label} ${who ? `is ${who}` : "answers as someone else"}, not you; answering from ${via.label}.`;
  }
  return `Answering from ${via.label}.`;
}

/** The not-owner line: whom the answering zm is, and that it is not an owner here. */
export function notOwnerLine(
  via: AnswerVia,
  owner: ZmOwnerStatus | undefined,
  project: string | undefined,
): string {
  const who = owner?.identity ?? owner?.github;
  return `zm on ${via.label}${who ? ` is ${who}, which` : ""} isn't an owner of ${project ?? "this project"}. Ask an owner to add you, or answer from a machine whose zm is you.`;
}

/** A hand action's choice button (`hand.ts`): the yes starts the person's own agent. */
export const HAND_LABEL = "Hand to my agent";

/** The card's action, when it has one: what picking its `on` choice does, and on which machine. */
export const cardAction = (ask: ZmAsk): ZmAskAction | undefined => ask.card?.action;

/**
 * How a card's action is answered here. `run`: one button labelled with the `on` choice, and when
 * zm marks the action risky (lane Z2) the button waits for `confirm` typed exactly; a risk card
 * without its word never runs here. `theirs`: it runs on another person's own machine, so only
 * that person's answer counts and no button shows. Undefined for a card with no runnable action.
 */
export function actionGate(
  ask: ZmAsk,
  reader: ReadonlyArray<string>,
  /** The reader's person ids, and the directory that names the machine's person's id. */
  who?: {
    readonly person: ReadonlyArray<string> | undefined;
    readonly people: ReadonlyArray<ZmDirectoryPerson> | undefined;
  },
):
  | {
      readonly kind: "run";
      readonly on: string;
      readonly label: string;
      readonly machine: string | undefined;
      readonly confirm: { readonly word: string | undefined; readonly risk: string } | undefined;
      /** A secret card: the choice goes only with the value its form hands on (`secretDrop.ts`). */
      readonly secret?: true;
    }
  | { readonly kind: "theirs"; readonly person: string; readonly machine: string | undefined }
  | undefined {
  const action = cardAction(ask);
  const on = action?.on.trim().toLowerCase();
  const choice = on ? ask.card?.choices.find((entry) => entry.key.toLowerCase() === on) : undefined;
  if (!action || !choice) return undefined;
  const machine = action.machine || undefined;
  const person = action.machine_person?.trim();
  const personId = person
    ? who?.people?.find((entry) => entry.names.some((name) => sameName(name, person)))?.id
    : undefined;
  const theirs =
    person &&
    !reader.some((name) => sameName(name, person)) &&
    !(personId !== undefined && who?.person?.includes(personId));
  // Unknown reader: no button either, since only that person's answer can count.
  if (theirs) {
    return { kind: "theirs", person, machine };
  }
  const risk = action.risk?.trim();
  return {
    kind: "run",
    on: choice.key,
    label: action.kind === "hand" ? HAND_LABEL : choice.label,
    machine,
    confirm: risk ? { word: action.confirm_word?.trim() || undefined, risk } : undefined,
    ...(action.kind === SECRET_ACTION ? { secret: true as const } : {}),
  };
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Whether what was typed lets a risk card's action go: the exact word, nothing else. */
export const confirmTyped = (
  confirm: { readonly word: string | undefined } | undefined,
  typed: string,
): boolean =>
  confirm === undefined || (confirm.word !== undefined && typed.trim() === confirm.word);

/**
 * Why an answer must not go from this path: the action's choice goes only through its own button
 * with the word typed (never "Keep it", a shortcut or another path), a secret card's only with its
 * value (`secretHandoff`, which skips this check), and nothing goes for a card on another person's
 * own machine.
 */
export function actionBlocked(
  gate: ReturnType<typeof actionGate>,
  choice: string,
  confirm: string | undefined,
): boolean {
  if (gate?.kind === "theirs") return true;
  return (
    gate?.kind === "run" &&
    choice.trim().toLowerCase() === gate.on.toLowerCase() &&
    (gate.secret === true || !confirmTyped(gate.confirm, confirm ?? ""))
  );
}

/** The risk line above a risk card's box: what kind of action and what to type. */
export function confirmLine(confirm: { readonly word: string | undefined; readonly risk: string }) {
  const what =
    confirm.risk === "spending"
      ? "This spends money."
      : confirm.risk === "irreversible"
        ? "This can't be undone."
        : "zm marked this action as risky.";
  return confirm.word
    ? `${what} Type ${confirm.word} to approve it.`
    : `${what} zm didn't send the word to type, so approve it on zm's Decisions page.`;
}

/** The line a card that runs on another person's own machine shows instead of its button. */
export const theirsLine = (person: string, machine: string | undefined) =>
  `This runs on ${machine ? `${machine}, ` : ""}${person}'s own machine, so it needs ${person}'s answer. Leave it for them.`;

/**
 * The account chip's state: whom Z3 answers as, from its key's bindings and zm's GitHub link.
 * `replaced` and `many` are the alarms an agent could cause (a key bound behind Z3's back), so
 * they come from the authority's key rows, never from mail.
 */
export type AccountChip =
  | { readonly kind: "reading" }
  | { readonly kind: "unread"; readonly error: string }
  | {
      readonly kind: "replaced";
      readonly login: string | undefined;
      readonly machine: string | undefined;
      readonly at: string | undefined;
      /** The project it was bound through: signing in again there takes it back. */
      readonly project: string;
    }
  | { readonly kind: "ended"; readonly login: string | undefined; readonly missing: boolean }
  | {
      readonly kind: "signed-in";
      readonly login: string | undefined;
      readonly machine: string | undefined;
      /** Machines of every key that answers as the person there, when more than one does. */
      readonly keys: ReadonlyArray<string>;
      /** Those keys' approver ids, sorted and joined: what "these are all mine" remembers. */
      readonly keySet: string;
    }
  | { readonly kind: "linked"; readonly login: string }
  | { readonly kind: "signed-out" };

export function accountChip(input: {
  readonly approver: ZmApproverStatus | null | undefined;
  readonly approverError: string | null;
  /** zm's GitHub link for this machine's identity, when it said. */
  readonly github: string | null;
}): AccountChip {
  const { approver } = input;
  if (approver === undefined || (approver === null && input.approverError === null)) {
    return { kind: "reading" };
  }
  if (approver === null) return { kind: "unread", error: input.approverError ?? "" };
  const bindings = approver.bindings ?? [];
  const byNewest = <T extends { readonly boundAt: string }>(list: ReadonlyArray<T>) =>
    [...list].sort((a, b) => b.boundAt.localeCompare(a.boundAt));
  const replaced = byNewest(
    bindings.filter(
      (binding) =>
        binding.via === "login" && binding.state === "ended" && binding.endedWhy === "replaced",
    ),
  )[0];
  if (replaced) {
    return {
      kind: "replaced",
      login: replaced.login ?? input.github ?? undefined,
      machine: replaced.machine,
      at: replaced.ended,
      project: replaced.project,
    };
  }
  const active = byNewest(
    bindings.filter((binding) => binding.state === "active" || binding.state === "unknown"),
  );
  const current = active.find((binding) => binding.via === "login") ?? active[0];
  // An active key here still answers its cards even if a stale authority's key ended.
  if (current) {
    const active = current.activeKeys ?? [];
    const many = active.length > 1;
    return {
      kind: "signed-in",
      login: current.login ?? input.github ?? undefined,
      machine: current.machine,
      keys: many ? active.map((key) => key.machine ?? "a machine zm didn't name") : [],
      keySet: many
        ? active
            .map((key) => key.approver)
            .sort()
            .join(",")
        : "",
    };
  }
  const gone = byNewest(
    bindings.filter(
      (binding) =>
        binding.via === "login" && (binding.state === "ended" || binding.state === "missing"),
    ),
  )[0];
  if (gone) {
    return {
      kind: "ended",
      login: gone.login ?? input.github ?? undefined,
      missing: gone.state === "missing",
    };
  }
  return input.github ? { kind: "linked", login: input.github } : { kind: "signed-out" };
}

/**
 * Why Z3 can't sign an answer for this ask's authority: `none`, no key bound there; `ended`, its
 * key there was replaced or removed; `missing`, that authority no longer knows the key.
 */
export type SignInReason = "none" | "ended" | "missing";

type AnswerInput = {
  readonly project: string;
  readonly decision: string;
  readonly text?: string | undefined;
  readonly as?: "owner" | "contact" | undefined;
  /** A risk card's confirm word as typed; carried on the signed answer only. */
  readonly confirm?: string | undefined;
};

type SignInRoute = {
  readonly kind: "sign-in";
  readonly machine: string | undefined;
  readonly reason: SignInReason;
};

/** Z3's key at the authority that decides this ask (by its receipt key), if it holds one. */
export const bindingFor = (ask: ZmAsk, approver: ZmApproverStatus | undefined) =>
  ask.receipt_key
    ? approver?.bindings?.find((binding) => binding.receiptKey === ask.receipt_key)
    : undefined;

/**
 * Where one answer goes: signed when Z3's key at the ask's authority is active (or unread just
 * now); `sign-in` for the action's choice when a signed-in key there ended, never a quiet owner
 * `choose`; else the owner's `choose`, and zm says when a choice takes a signature.
 */
export function answerRoute(
  ask: ZmAsk,
  answer: AnswerInput,
  approver: ZmApproverStatus | undefined,
):
  | { readonly kind: "choose"; readonly input: ZmChooseInput }
  | { readonly kind: "decide"; readonly input: ZmDecideInput }
  | SignInRoute {
  const choose = {
    kind: "choose",
    input: {
      id: ask.id,
      project: answer.project,
      decision: answer.decision,
      ...(answer.text ? { text: answer.text } : {}),
      ...(answer.as ? { as: answer.as } : {}),
    },
  } as const;
  if (answer.decision === NEEDS_CONTEXT || isPullRequestAsk(ask)) return choose;
  const action = cardAction(ask);
  const acts = action?.on.trim().toLowerCase() === answer.decision.trim().toLowerCase();
  const route = signedRoute(ask, answer, approver, acts ? action?.machine || undefined : undefined);
  return route.kind === "sign-in" && (route.reason === "none" || !acts) ? choose : route;
}

/**
 * How a thread's closing question sends `choice` itself, or undefined to open the card in
 * Decisions instead: the action's choice (its box there shows what runs where), a card on someone's
 * own machine, a key still being read, or a choice that needs a sign-in.
 */
export function closingRoute(
  ask: ZmAsk,
  choice: string,
  route: ReturnType<typeof answerRoute>,
  keyRead: boolean,
): Exclude<ReturnType<typeof answerRoute>, SignInRoute> | undefined {
  const action = cardAction(ask);
  if (!keyRead || route.kind === "sign-in" || action?.machine_person?.trim()) return undefined;
  if (action && choice.trim().toLowerCase() === action.on.trim().toLowerCase()) return undefined;
  return route;
}

/** Z3's signed answer with its key at the ask's authority, or why it can't sign one. */
function signedRoute(
  ask: ZmAsk,
  answer: AnswerInput,
  approver: ZmApproverStatus | undefined,
  machine: string | undefined,
): { readonly kind: "decide"; readonly input: ZmDecideInput } | SignInRoute {
  const binding = bindingFor(ask, approver);
  if (!ask.project || !ask.card_sha256 || !ask.receipt_key || binding === undefined) {
    return { kind: "sign-in", machine, reason: "none" };
  }
  if (binding.state !== "active" && binding.state !== "unknown") {
    // An old paired key that never answered is no key at all: the owner path stays as it was.
    if (binding.via === "pair") return { kind: "sign-in", machine, reason: "none" };
    return { kind: "sign-in", machine, reason: binding.state === "ended" ? "ended" : "missing" };
  }
  return {
    kind: "decide",
    input: {
      id: ask.id,
      project: answer.project,
      projectId: ask.project,
      cardSha256: ask.card_sha256,
      receiptKey: ask.receipt_key,
      decision: answer.decision.trim().toLowerCase(),
      ...(answer.text ? { text: answer.text } : {}),
      ...(answer.as ? { as: answer.as } : {}),
      ...(answer.confirm ? { confirm: answer.confirm } : {}),
    },
  };
}

/**
 * A card zm's card judge could not check: zm holds it, so it reached nobody it is for and takes
 * no choice (a press is refused) until an owner releases it with a signed answer.
 */
export const isNotChecked = (ask: ZmAsk): boolean =>
  ask.not_checked === true && ask.status === "open" && ask.decision === undefined;

/**
 * Releasing a held card: Z3's signed `release-unchecked` with its key, or `sign-in` when Z3 holds
 * no active key at the ask's authority.
 */
export const releaseRoute = (ask: ZmAsk, project: string, approver: ZmApproverStatus | undefined) =>
  signedRoute(ask, { project, decision: RELEASE_UNCHECKED }, approver, undefined);

/** The row shown instead of Release while Z3 can't sign it. */
export function releaseKeyLine(
  reason: SignInReason,
  /** Read in the phone app, where signing in happens in Z3 on the Mac. */
  onPhone = false,
): string {
  const signs = "Releasing a card sends a signed answer.";
  if (onPhone) {
    return `${signs} Sign in with GitHub in Mezze on the Mac to release it here, or release it on zm's Decisions page.`;
  }
  return `${signs} ${keyGone(reason)}Sign in with GitHub to release it here, or release it on your phone.`;
}

/**
 * What a held or released card says about zm's check: held, why and that releasing sends it as
 * it is; released, who sent it on unchecked. Nothing for a card the judge passed.
 */
export function uncheckedLine(ask: ZmAsk): string | undefined {
  if (isNotChecked(ask)) {
    const reason = ask.not_checked_reason?.trim();
    return `Not checked: zm's card checker could not read this card${reason ? ` (${reason})` : ""}, so nobody it is for has seen it. Release sends it to them as it is.`;
  }
  return ask.released_unchecked
    ? `Sent on by ${ask.released_unchecked} without zm's card check.`
    : undefined;
}

/** The line a card about something that keeps breaking shows: how often, when last, and its newest state. */
export function repeatLine(ask: ZmAsk, timeZone?: string): string | undefined {
  const repeat = ask.repeat;
  if (!repeat || repeat.seen < 2) return undefined;
  const latest = repeat.latest?.trim();
  return `Happened ${repeat.seen} times while this card was open, last ${deadlineTime(repeat.last_seen, timeZone)}${latest ? `: ${latest}` : "."}`;
}

// zm's reminder to the person who approved an ask whose check has not passed; it names no ask in
// a field, so its id is read from this fixed line. One mail may carry several.
const NOT_DONE_REMINDER = /APPROVED, NOT DONE: you approved ask ([0-9A-HJKMNP-TV-Z]{26})\b/g;

/** The asks a reminder mail says are approved but not done, in its order; empty for other mail. */
export const notDoneAskIds = (body: string): ReadonlyArray<string> => [
  ...new Set(Array.from(body.matchAll(NOT_DONE_REMINDER), (match) => match[1]!)),
];

/** An approved, not done reminder as a card: plain lines first, ids and raw output in `details`. */
export interface NotDoneCard {
  readonly id: string;
  readonly headline: string;
  /** False once zm records it done or failed: the reminder is stale. */
  readonly open: boolean;
  readonly status: string;
  /** Who is on it now, from zm's own record; absent when zm did neither. */
  readonly onIt: string | undefined;
  /** "Your turn: …" or "Nothing for you: …", as the turn judge read it; absent until it answers. */
  readonly turn: string | undefined;
  readonly chose: string | undefined;
  readonly details: ReadonlyArray<string>;
}

function turnLine(judged: NonNullable<ZmDecision["turn"]>): string {
  const step = judged.step.trim();
  const who = judged.yourTurn ? "Your turn" : "Nothing for you";
  return step ? `${who}: ${step}` : `${who}.`;
}

export function notDoneCard(
  ask: ZmAsk,
  judged?: ZmDecision["turn"],
  timeZone?: string,
): NotDoneCard {
  const state = ask.action_state;
  const decided = ask.decision?.time;
  const approved = decided ? `Approved ${deadlineTime(decided, timeZone)}.` : "Approved.";
  const checkFailed = state?.check_exit !== undefined && state.check_exit !== 0;
  const status =
    state?.state === "done"
      ? `${approved} Done now: nothing is left to do.`
      : state?.state === "failed"
        ? `${approved} Its action failed.`
        : `${approved} Not done yet: ${checkFailed ? "its check hasn't passed." : "the agent hasn't reported it done."}`;
  const open = state?.state !== "done" && state?.state !== "failed";
  const onIt = !open
    ? undefined
    : state?.relaned_at
      ? `zm started a fresh agent on it ${deadlineTime(state.relaned_at, timeZone)}.`
      : state?.reminded_at
        ? `zm reminded the agent that asked ${deadlineTime(state.reminded_at, timeZone)}.`
        : undefined;
  const key = ask.decision?.decision;
  const label = ask.card?.choices.find((choice) => choice.key === key)?.label;
  const answer =
    ask.decision?.answer ?? (key && label ? `${key.toUpperCase()}) ${label}` : undefined);
  const check = state?.checked_at
    ? `Last check ${state.checked_at} exited ${state.check_exit ?? "?"}${state.check_output ? `: ${state.check_output}` : ""}`
    : undefined;
  return {
    id: ask.id,
    headline: askHeadline(ask),
    open,
    status,
    onIt,
    turn: open && judged ? turnLine(judged) : undefined,
    chose: answer ? `Chosen: ${answer}` : undefined,
    details: [`Ask ${ask.id}`, ask.asked_by && `Asked by ${ask.asked_by}`, check].filter(
      (line): line is string => Boolean(line),
    ),
  };
}

/**
 * Whether an answer came from the reader: by the directory's person ids when zm gives both (one
 * person answering from any of their accounts is still them), else by the approver's name.
 */
export function answeredByReader(
  ask: ZmAsk,
  reader: ReadonlyArray<string>,
  person?: ReadonlyArray<string> | undefined,
): boolean {
  const approver = ask.decision?.approver;
  const approverPerson = ask.decision?.approver_person;
  if (approverPerson !== undefined && person !== undefined && person.length > 0) {
    return person.includes(approverPerson);
  }
  return approver === undefined || reader.includes(approver);
}

/**
 * zm's `not_theirs` is the whole verdict on "someone other than the person it was for answered".
 * `owner_person` and `approver_person` are different id namespaces, so never compare them. Absent is
 * no verdict (an older daemon, or the answer was theirs): no warning, and no claim of "theirs".
 */
export const answeredByOther = (ask: ZmAsk): boolean => Boolean(ask.decision?.not_theirs);

/** zm takes at most this many bytes of an answer's text (asks.go normAnswer), not characters. */
export const NOTE_MAX_BYTES = 2_000;

export const noteBytes = (text: string) => new TextEncoder().encode(text).length;

export const noteTooLong = (text: string) => noteBytes(text) > NOTE_MAX_BYTES;

export const NOTE_TOO_LONG = "That note is too long. Shorten it to send.";

/**
 * What a refused answer means for the card: `not-owner` only when zm says the reader is not the
 * project's owner (the sign-in prompt covers it), `sign-in-key` when zm wants a signed answer for
 * a choice that runs something, else `show` the problem on the card.
 */
export const refusal = (problem: ZmProblem): "not-owner" | "sign-in-key" | "show" =>
  problem.action === "sign-in"
    ? "not-owner"
    : problem.action === SIGNED_ONLY_WIRE
      ? "sign-in-key"
      : "show";

/** ZmProblem's wire name for "takes a signed answer", kept for clients that already read it. */
const SIGNED_ONLY_WIRE = "pair-key";

/** A refusal that asks the person to sign in so Z3's key can answer. */
export const signInProblem = (message: string): ZmProblem => ({
  message,
  action: SIGNED_ONLY_WIRE,
});

/**
 * The line a refused answer leaves when the ask was settled some other way (answered first,
 * withdrawn, gone), as `chooseProblem` and `signedProblem` word those; undefined while the ask is
 * still open to answer, as after "the ask changed".
 */
export function settledRefusal(problem: ZmProblem): string | undefined {
  if (problem.prior) return `Answered by ${problem.prior.approver}: ${priorAnswer(problem.prior)}`;
  return problem.action === "refresh" &&
    /already (decided|answered)|withdrawn|is gone/i.test(problem.message)
    ? problem.message
    : undefined;
}

const keyGone = (reason: SignInReason) =>
  reason === "ended"
    ? "Mezze's key here was ended, most likely by a newer sign-in on another machine. "
    : reason === "missing"
      ? "This project's zm no longer knows Mezze's key. "
      : "";

/** The row shown in place of a choice Z3 can't sign yet: why, and to sign in. */
export function signInLine(
  /** Where the card's action runs, when this is its choice. */
  machine: string | undefined,
  reason: SignInReason,
  /** Read in the phone app, where signing in happens in Z3 on the Mac. */
  onPhone = false,
): string {
  const runs = machine
    ? `This choice runs a command on ${machine}.`
    : "This choice takes a signed answer.";
  if (onPhone) {
    return `${runs} Sign in with GitHub in Mezze on the Mac to approve it here, or answer on zm's Decisions page.`;
  }
  return `${runs} ${keyGone(reason)}Sign in with GitHub to approve it, or answer on your phone.`;
}

/** zm's refusal of Z3's signed answer (its message and hint), in plain words. */
export function signedProblem(detail: string): ZmProblem {
  if (/already decided|already answered/i.test(detail)) {
    return { message: "This ask was already decided.", action: "refresh", detail };
  }
  if (/withdrawn/i.test(detail))
    return { message: "This ask was withdrawn.", action: "refresh", detail };
  if (/signed for another card|read the ask again/i.test(detail)) {
    return {
      message: "The ask changed since it was read. Refresh, then answer again.",
      action: "refresh",
      detail,
    };
  }
  return {
    message: "zm didn't take Mezze's signed answer. Try again, or answer on your phone.",
    action: "retry",
    detail,
  };
}

/** The answer that stands on an ask, as zm reads it out ("B) label [text]") when it said. */
export const priorAnswer = (prior: ZmPriorDecision) =>
  prior.answer || prior.text || prior.decision.toUpperCase();

/** Only the authority can apply a selected answer to an explicitly joined ask. */
export async function submitSelectedAsk(
  group: AskGroup,
  submit: (entry: ZmDecision) => Promise<ZmChooseResult>,
  labelOf: (decision: string) => string | undefined,
): Promise<PendingOutcome> {
  const result = await submit(group.primary);
  if (result._tag === "decided")
    return { kind: "done", line: labelOf(result.decision) ?? "Decided" };
  const line = settledRefusal(result.problem);
  return line === undefined
    ? { kind: "failed", problem: result.problem }
    : { kind: "terminal", line };
}

/** A notification opens the exact open ask it named, including a held or joined ask. */
export function selectedAsk(entries: ReadonlyArray<ZmDecision>, id: string) {
  const primary = entries.find((entry) => entry.ask?.id === id && entry.ask.status === "open");
  return primary && { primary, duplicates: [] };
}

/** Only an explicit same_as relation can share a row. Keep incompatible scopes separate. */
export function groupAsks<
  T extends { readonly ask?: ZmAsk | undefined; readonly project_slug?: string | undefined },
>(
  entries: ReadonlyArray<T>,
  selectedId?: string,
): ReadonlyArray<{ readonly primary: T; readonly duplicates: ReadonlyArray<T> }> {
  const joined = new Set(entries.flatMap(({ ask }) => ask?.same_as || []));
  const groups = new Map<string, { primary: T; duplicates: Array<T> }>();
  for (const entry of entries) {
    if (!entry.ask) continue;
    const ask = entry.ask;
    const root = ask.same_as || ask.id;
    const key = joined.has(root)
      ? JSON.stringify([
          root,
          ask.project,
          entry.project_slug,
          ask.receipt_key,
          ask.for,
          ask.not_checked,
          ask.card?.recommend,
          ask.card?.choices,
          ask.card?.action,
          ask.action_text,
          ask.card?.verify,
          ask.card?.owner_step,
          ask.topic === "draft"
            ? [ask.project && ask.subject?.work ? ask.subject.work : ask.id]
            : null,
        ])
      : JSON.stringify([ask.id, ask.project, entry.project_slug]);
    const group = groups.get(key);
    if (group && ask.id === selectedId) {
      group.duplicates.push(group.primary);
      group.primary = entry;
    } else if (group) group.duplicates.push(entry);
    else groups.set(key, { primary: entry, duplicates: [] });
  }
  return [...groups.values()];
}

/**
 * The outside party an ask waits on (zm `ask.for`): `key` is zm's own dedupe key (`ref`, else
 * `group`), `title` what a box calls it. Undefined for an ask that is not held.
 */
export function heldFor(ask: ZmAsk): { readonly key: string; readonly title: string } | undefined {
  const held = ask.for;
  const key = held?.ref || held?.group;
  return held && key ? { key, title: held.group || key } : undefined;
}

/**
 * Boxes of open asks held for an outside party: each waits on its party (keyed as zm dedupes,
 * `ref` else `group`), not on the reader. Every held ask is in its party's box, whoever owns it,
 * so one party's questions are read out together; the card names an owner who is not the reader.
 */
export function heldBoxes(decisions: ReadonlyArray<ZmDecision>): ReadonlyArray<{
  readonly key: string;
  readonly title: string;
  readonly entries: ReadonlyArray<ZmDecision>;
}> {
  const boxes = new Map<string, { key: string; title: string; entries: ZmDecision[] }>();
  for (const entry of decisions) {
    const held = entry.ask?.status === "open" ? heldFor(entry.ask) : undefined;
    if (!held) continue;
    const box = boxes.get(held.key);
    if (box) box.entries.push(entry);
    else boxes.set(held.key, { ...held, entries: [entry] });
  }
  return [...boxes.values()].sort((a, b) => a.title.localeCompare(b.title));
}

const unique = (names: ReadonlyArray<string>): ReadonlyArray<string> => [...new Set(names)];

/**
 * Who the reader is, from zm's people directory: every name the person answers to and their
 * person id, plus the directory itself for naming others' logins. `local` is this machine's own
 * identity and aliases (first, for the header; they are in the person's row), and all an older zm
 * without the directory has, which leaves `person` out: an ask is then matched by name.
 */
export function readerFrom(
  local: ReadonlyArray<string>,
  people: ReadonlyArray<ZmPerson>,
): {
  readonly names: ReadonlyArray<string>;
  readonly person?: ReadonlyArray<string>;
  readonly people: ReadonlyArray<ZmDirectoryPerson>;
} {
  const directory = people.map((person): ZmDirectoryPerson => ({
    ...(person.id ? { id: person.id } : {}),
    names: unique([person.name, ...(person.names ?? []), ...(person.aliases ?? [])]),
    ...(person.github ? { github: person.github } : {}),
  }));
  // An authority that has not folded the reader's names into one account keeps a row of its own
  // (marked `you` too), under its own id: every one of them is the reader.
  const mine = directory.filter((_, index) => people[index]!.you === true);
  if (mine.length === 0) return { names: local, people: directory };
  const ids = mine.flatMap((entry) => entry.id ?? []);
  return {
    names: unique([...local, ...mine.flatMap((entry) => entry.names)]),
    ...(ids.length > 0 ? { person: unique(ids) } : {}),
    people: directory,
  };
}

/**
 * Whether an item names the reader. An ask the directory resolved carries its person (`owner_person`),
 * compared with the reader's, so any of their names counts; an older ask, a work item's label, or a
 * reader the directory does not know is matched by name.
 */
export function namesReader(
  entry: {
    readonly owner_name?: string | undefined;
    readonly ask?: { readonly owner_person?: string | undefined } | undefined;
  },
  reader: ReadonlyArray<string>,
  person?: ReadonlyArray<string> | undefined,
): boolean {
  const owner = entry.ask?.owner_person;
  if (owner !== undefined && person !== undefined) return person.includes(owner);
  return entry.owner_name !== undefined && reader.includes(entry.owner_name);
}

/** The GitHub login of the person an item names, from the directory: by person id, else by name. */
export function loginOf(
  people: ReadonlyArray<ZmDirectoryPerson> | undefined,
  entry: {
    readonly owner_name?: string | undefined;
    readonly ask?: { readonly owner_person?: string | undefined } | undefined;
  },
): string | undefined {
  const owner = entry.ask?.owner_person;
  // A person id that the directory lacks names no one else: never fall through to the name.
  const known =
    owner !== undefined
      ? people?.find((person) => person.id === owner)
      : entry.owner_name === undefined
        ? undefined
        : people?.find((person) => person.names.includes(entry.owner_name!));
  return known?.github;
}

/**
 * Open asks that are the reader's to answer: naming nobody, or the reader. An ask held for an
 * outside party is left out: it waits on them, so it neither badges nor notifies.
 */
export function asksForReader(
  decisions: ReadonlyArray<ZmDecision>,
  reader: ReadonlyArray<string>,
  person?: ReadonlyArray<string> | undefined,
): ReadonlyArray<ZmDecision> {
  return decisions.filter(
    (entry) =>
      entry.ask?.status === "open" &&
      !heldFor(entry.ask) &&
      (entry.owner_name === undefined || namesReader(entry, reader, person)),
  );
}

/**
 * Every open ask a project owner answers, whoever it names: any owner of the project can answer
 * an ask aimed at another. Held asks are left out: they wait in their
 * party's box. `routeAsks` then sorts them by whom they are for.
 */
export function openAsks(decisions: ReadonlyArray<ZmDecision>): ReadonlyArray<ZmDecision> {
  return decisions.filter((entry) => entry.ask?.status === "open" && !heldFor(entry.ask));
}

/** Who an item names when that is not the reader: the owner tag its card wears. */
export const addressedTo = (
  entry: {
    readonly owner_name?: string | undefined;
    readonly ask?: { readonly owner_person?: string | undefined } | undefined;
  },
  reader: ReadonlyArray<string>,
  person?: ReadonlyArray<string> | undefined,
): string | undefined =>
  entry.owner_name && !namesReader(entry, reader, person) ? entry.owner_name : undefined;

/**
 * The machine an ask's agent runs on: zm addresses a session `<machine>/<session8>`. A person's
 * address (no slash) has no machine.
 */
export const askedOnMachine = (ask: ZmAsk): string | undefined => {
  const at = ask.asked_by?.indexOf("/") ?? -1;
  return at > 0 ? ask.asked_by!.slice(0, at) : undefined;
};

/** "For bea", or "For all owners" for an ask that names nobody (it still reaches every owner). */
export const askForLabel = (entry: { readonly owner_name?: string | undefined }): string =>
  entry.owner_name ? `For ${entry.owner_name}` : "For all owners";

/** "From an agent on <machine>" when the asking session's address says where it runs. */
export const askFromLabel = (ask: ZmAsk): string | undefined => {
  const machine = askedOnMachine(ask);
  return machine ? `From an agent on ${machine}` : undefined;
};

/**
 * Open asks split by whom they are for: `mine` name the reader, `everyone` name nobody (they
 * still alert every owner), and each other person's fold under their name (one section per person,
 * whichever of their names the ask used), asks of agents on the reader's own machine first. Held
 * asks wait in their party's box, whoever owns them. Any owner can still answer a folded ask.
 */
export function routeAsks(
  entries: ReadonlyArray<ZmDecision>,
  reader: ReadonlyArray<string>,
  options: {
    readonly machine?: string | undefined;
    readonly person?: ReadonlyArray<string> | undefined;
    readonly people?: ReadonlyArray<ZmDirectoryPerson> | undefined;
  } = {},
): {
  readonly mine: ReadonlyArray<ZmDecision>;
  readonly everyone: ReadonlyArray<ZmDecision>;
  readonly others: ReadonlyArray<{
    readonly name: string;
    /** The person's GitHub login, when the directory knows it. */
    readonly github?: string;
    readonly entries: ReadonlyArray<ZmDecision>;
  }>;
  readonly held: ReturnType<typeof heldBoxes>;
} {
  const { machine, person, people } = options;
  const mine: Array<ZmDecision> = [];
  const everyone: Array<ZmDecision> = [];
  const others = new Map<
    string,
    { name: string; github: string | undefined; entries: Array<ZmDecision> }
  >();
  // A card asked of two people is one card (answering it answers both): it sits where its first
  // ask does, with its duplicates beside it.
  for (const group of groupAsks(openAsks(entries))) {
    const owner = group.primary.owner_name;
    const members = [group.primary, ...group.duplicates];
    if (namesReader(group.primary, reader, person)) mine.push(...members);
    else if (!owner) everyone.push(...members);
    else {
      // One section per person: an older ask (a name only) joins its person through the directory.
      const id =
        group.primary.ask?.owner_person ?? people?.find((entry) => entry.names.includes(owner))?.id;
      const key = id ?? `name:${owner}`;
      const section = others.get(key);
      if (section) section.entries.push(...members);
      else
        others.set(key, {
          name: owner,
          github: loginOf(people, group.primary),
          entries: [...members],
        });
    }
  }
  // Sections that still share a name (an ask the directory could not place) are one section: zm
  // refuses a name that two people hold, so the name is one person.
  const named = new Map<
    string,
    { name: string; github: string | undefined; entries: ZmDecision[] }
  >();
  for (const section of others.values()) {
    const same = named.get(section.name);
    if (same) {
      same.entries.push(...section.entries);
      same.github ??= section.github;
    } else named.set(section.name, { ...section, entries: [...section.entries] });
  }
  const ours = (entry: ZmDecision) =>
    machine !== undefined && entry.ask !== undefined && askedOnMachine(entry.ask) === machine
      ? 0
      : 1;
  return {
    mine,
    everyone,
    others: [...named.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(({ name, github, entries: list }) => ({
        name,
        ...(github ? { github } : {}),
        entries: [...list].sort((a, b) => ours(a) - ours(b)),
      })),
    held: heldBoxes(entries),
  };
}

/**
 * Who this Z3 answers as, for the Decisions page header: the reader's alias (else the identity's
 * own name), their GitHub login when linked, and the machine zm runs on. A missing piece is left out.
 */
export function readerHeader(input: {
  readonly reader: ReadonlyArray<string>;
  readonly github?: string | null | undefined;
  readonly machine?: string | undefined;
}): { readonly name: string; readonly github?: string; readonly machine?: string } | undefined {
  const [identity, alias] = input.reader;
  const name = alias ?? identity;
  if (name === undefined) return undefined;
  return {
    name,
    ...(input.github ? { github: input.github } : {}),
    ...(input.machine ? { machine: input.machine } : {}),
  };
}

export type AskGroup = ReturnType<typeof groupAsks<ZmDecision>>[number];

/**
 * Which of the reader's asks are new since `seen` (the open ask ids at the last look). A group
 * any of whose asks was already seen is not new, so a re-asked card never notifies twice. With
 * no earlier look nothing is new: turning push on does not replay the whole inbox.
 */
export function newAskGroups(input: {
  readonly decisions: ReadonlyArray<ZmDecision>;
  readonly reader: ReadonlyArray<string>;
  readonly readerPerson?: ReadonlyArray<string> | undefined;
  readonly seen: ReadonlyArray<string> | null;
}): { readonly fresh: ReadonlyArray<AskGroup>; readonly seen: ReadonlyArray<string> } {
  const open = input.decisions.filter((entry) => entry.ask?.status === "open");
  const seen = open.map((entry) => entry.ask!.id);
  if (input.seen === null) return { fresh: [], seen };
  const before = new Set(input.seen);
  const fresh = groupAsks(asksForReader(open, input.reader, input.readerPerson)).filter(
    (group) => ![group.primary, ...group.duplicates].some((entry) => before.has(entry.ask!.id)),
  );
  return { fresh, seen };
}

/** The headline a person reads first: the card's title, else its question, else the body. */
export function askHeadline(ask: ZmAsk): string {
  return ask.card?.title ?? ask.card?.question ?? ask.body?.split("\n")[0] ?? "A decision";
}

/**
 * What a card says it is about, for the About line and its links: the work item's title (else the
 * asking thread's), and the pull request, only when it is an https link a client may open.
 */
export function askAbout(ask: ZmAsk): { readonly about?: string; readonly prUrl?: string } {
  const about = ask.work_title?.trim() || ask.thread_title?.trim();
  const prUrl = ask.pr_url?.trim();
  return {
    ...(about ? { about } : {}),
    ...(prUrl && URL.canParse(prUrl) && new URL(prUrl).protocol === "https:" ? { prUrl } : {}),
  };
}

/** zm's reserved decision for "Need more context": nothing is decided, the note goes to the asker. */
export const NEEDS_CONTEXT = "needs_context";

/** What a sent-back answer reads as where a choice's label would. */
export const SENT_BACK_LABEL = "Sent back for more context";

/** An ask a person sent back; its `decision.text` is their note. */
export const isSentBack = (ask: ZmAsk): boolean => ask.decision?.decision === NEEDS_CONTEXT;

/** Topic of the asks Z3 mirrors from a provider's blocking question. */
export const PROVIDER_QUESTION_TOPIC_PREFIX = "t3-question-";

/**
 * Whether "Need more context" can work on this ask: its asker must be able to ask again. A mirrored
 * provider question and a lane suggestion have no one to; zm refuses it while an applied default
 * stands (undo that first).
 */
export const canSendBack = (ask: ZmAsk): boolean =>
  ask.topic?.startsWith(PROVIDER_QUESTION_TOPIC_PREFIX) !== true &&
  !isLaneAsk(ask) &&
  askDefault(ask)?.kind !== "applied";

const deadlineFormats = new Map<string, Intl.DateTimeFormat>();

/** `Fri 3:04 PM PST` in `timeZone` (the reader's own when absent). */
function deadlineTime(at: string, timeZone: string | undefined): string {
  const time = Date.parse(at);
  if (Number.isNaN(time)) return at;
  const key = timeZone ?? "";
  let format = deadlineFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
      ...(timeZone ? { timeZone } : {}),
    });
    deadlineFormats.set(key, format);
  }
  return format.format(time).replace(",", "");
}

/**
 * What a card that applies its recommendation at its deadline says (zm SPEC 16 "Defaults with
 * deadlines"): before, what happens when; after, that it happened, which an owner can undo or
 * keep (keeping is answering with `recommend`); once undone, that it waits for a real answer.
 * Nothing for an answered ask or one without a default.
 */
export function askDefault(
  ask: ZmAsk,
  timeZone?: string,
):
  | { readonly kind: "pending"; readonly line: string }
  | { readonly kind: "applied"; readonly line: string; readonly recommend: string }
  | { readonly kind: "undone"; readonly line: string }
  | undefined {
  const recommend = ask.card?.recommend;
  const label = ask.card?.choices.find((choice) => choice.key === recommend)?.label;
  if (!ask.apply_default || !ask.by || !recommend || !label) return undefined;
  // A card released without its check never applies its default by itself.
  if (ask.status !== "open" || ask.decision || ask.released_unchecked) return undefined;
  if (ask.default_undone) {
    return { kind: "undone", line: "Default undone; waiting for your answer." };
  }
  if (ask.default_applied) {
    return {
      kind: "applied",
      line: `Done by default at ${deadlineTime(ask.default_applied, timeZone)}: ${label}. Nobody answered in time.`,
      recommend,
    };
  }
  return {
    kind: "pending",
    line: `I will do ${label} at ${deadlineTime(ask.by, timeZone)} unless you say no.`,
  };
}

/** The app path a notification opens: the one card, or the Decisions list for a summary. */
export const askDeepLink = (environmentId: string, askId: string) =>
  `/decisions/${encodeURIComponent(environmentId)}/${encodeURIComponent(askId)}`;

const ABBREVIATION = /\b(?:e\.g|i\.e|etc|vs|approx|Dr|Mr|Ms|Mrs|St)\.\)?$/i;

/**
 * An agent's `AGENT DECISION: <what it chose and why>` as a card reads it: the first sentence is
 * the choice, the rest is why.
 */
export function agentDecisionParts(text: string): {
  readonly choice: string;
  readonly why: string | undefined;
} {
  const body = text.replace(/^AGENT DECISION:?\s*/i, "").trim();
  for (const end of body.matchAll(/[.!?]\)?\s+(?=[A-Z0-9"'(])/g)) {
    const before = body.slice(0, end.index + end[0].trimEnd().length);
    if (ABBREVIATION.test(before)) continue;
    return { choice: before, why: body.slice(end.index + end[0].length).trim() || undefined };
  }
  return { choice: body, why: undefined };
}

// zm's labels that put a work item in a person's inbox (zm internal/approvals/inbox.go).
const STEP_LABELS = ["owner-run", "human"];
const DECISION_LABELS = ["owner-decision", "decision", "questions", "needs-night-ruling"];

/**
 * What a person does with a work item waiting on them, which has no ask: a step only they can
 * run (done closes it), or a decision nobody wrote options for (they write it). `handBack` is
 * every label that put it in their inbox: removing them gives it back to agents.
 */
export function workAction(
  work: { readonly labels?: ReadonlyArray<string> | undefined },
  reader: ReadonlyArray<string>,
): { readonly kind: "step" | "decide"; readonly handBack: ReadonlyArray<string> } {
  const labels = work.labels ?? [];
  const named = (label: string) =>
    reader.some((name) => [`owner:${name}`, `ask:${name}`, `needs-${name}`].includes(label)) ||
    label === "ask:owner";
  const handBack = labels.filter(
    (label) => STEP_LABELS.includes(label) || DECISION_LABELS.includes(label) || named(label),
  );
  const decision =
    !labels.some((label) => STEP_LABELS.includes(label)) &&
    labels.some((label) => DECISION_LABELS.includes(label));
  return { kind: decision ? "decide" : "step", handBack };
}

const failureMessage = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : "The environment request failed.";
};

/**
 * The last list zm gave us, and why the latest refresh failed if it did. `useEnvironmentQuery`
 * drops the value on any failure, so one failed poll would blank a loaded list.
 */
export function lastGood<A, E>(
  result: AsyncResult.AsyncResult<A, E>,
): { readonly value: A; readonly error: string | null } | null {
  if (result._tag === "Success") return { value: result.value, error: null };
  if (result._tag !== "Failure") return null;
  const previous = Option.getOrNull(result.previousSuccess);
  return previous ? { value: previous.value, error: failureMessage(result.cause) } : null;
}

/**
 * What Decisions says about failed refreshes once a list is on screen. An inbox that never loaded
 * is unknown, not empty, so "nothing waiting" is not claimed for it.
 */
export function refreshNotices(input: {
  readonly decisionsFailed: boolean;
  readonly inboxFailed: boolean;
  readonly inboxLoaded: boolean;
}): { readonly stale: string | null; readonly inboxMissing: boolean } {
  const stale = input.decisionsFailed
    ? "Can't reach zm. Showing the last list."
    : input.inboxFailed && input.inboxLoaded
      ? "Messages may be out of date."
      : null;
  return { stale, inboxMissing: input.inboxFailed && !input.inboxLoaded };
}

/** The code warning every sign-in sheet carries: a code shown anywhere else is phishing. */
export const SIGN_IN_CODE_WARNING =
  "Only enter a code shown in this sheet. A code sent to you any other way is not from Mezze.";

/**
 * What the account chip says: `label` on the chip, `line` in its sheet, `alarm` when the person
 * should look (a key replaced behind Z3's back, more than one key answering as them).
 */
export function accountLines(
  chip: AccountChip,
  /** How the sheet writes a time, e.g. "3 minutes ago". */
  formatAt: (iso: string) => string,
  options: {
    /** Set when the authority's zm is too old to take Z3's key: the machine it runs on. */
    readonly needsNewer?: string | undefined;
    /** False when no project's card is listed, so the sheet has no sign-in to offer. */
    readonly canSignIn: boolean;
    /** `keySet`s the person said are all theirs: no alarm until another key joins one. */
    readonly knownKeys?: ReadonlyArray<string> | undefined;
  },
): { readonly label: string; readonly line: string; readonly alarm: boolean } {
  const at = (login: string | undefined) => (login ? `@${login}` : "you");
  const { needsNewer } = options;
  const later = "The sign-in shows here once zm lists a card from one of your projects.";
  if (needsNewer && (chip.kind === "signed-out" || chip.kind === "linked")) {
    return {
      label: "Needs newer zm",
      line: `zm on ${needsNewer} is too old to take Mezze's key. Update zm there; until then, answer cards that run something on your phone.`,
      alarm: false,
    };
  }
  switch (chip.kind) {
    case "reading":
      return { label: "Checking sign-in…", line: "Reading Mezze's key.", alarm: false };
    case "unread":
      return {
        label: "Can't read sign-in",
        line: "Mezze can't read its key right now, so cards that run something wait.",
        alarm: false,
      };
    case "replaced":
      return {
        label: "Signed out",
        line: `Signed out: another sign-in${chip.machine ? ` on ${chip.machine}` : ""}${chip.at ? ` ${formatAt(chip.at)}` : ""} replaced this key. If that wasn't you in Mezze, something else signed in as ${at(chip.login)}. Sign in again here to take it back.`,
        alarm: true,
      };
    case "ended":
      return {
        label: "Signed out",
        line: `${
          chip.missing
            ? "Signed out: this project's zm no longer knows Mezze's key."
            : "Signed out: Mezze's key was ended at the project's zm."
        } ${options.canSignIn ? "Sign in again to answer here." : later}`,
        alarm: false,
      };
    case "signed-in": {
      const many = chip.keys.length > 1;
      const known = many && (options.knownKeys ?? []).includes(chip.keySet);
      return {
        label: chip.login ? `@${chip.login}` : "Signed in",
        line: !many
          ? `Mezze answers your cards as ${at(chip.login)}${chip.machine ? ` from ${chip.machine}` : ""}. One click answers.`
          : known
            ? `${chip.keys.length} keys answer as ${at(chip.login)}, from ${chip.keys.join(", ")}. You said they're all yours; a new one shows here again.`
            : `${chip.keys.length} keys answer as ${at(chip.login)}, from ${chip.keys.join(", ")}. If one of them isn't a Mezze you signed in to, remove it at the project's zm.`,
        alarm: many && !known,
      };
    }
    case "linked":
      return {
        label: `@${chip.login}`,
        line: `GitHub @${chip.login} is linked, but Mezze isn't signed in yet, so cards that run something wait. ${options.canSignIn ? "Sign in to answer them here." : later}`,
        alarm: false,
      };
    case "signed-out":
      return options.canSignIn
        ? {
            label: "Sign in with GitHub",
            line: "Sign in with GitHub so Mezze answers your cards as you, with one click.",
            alarm: false,
          }
        : { label: "Not signed in", line: `Mezze isn't signed in. ${later}`, alarm: false };
  }
}
