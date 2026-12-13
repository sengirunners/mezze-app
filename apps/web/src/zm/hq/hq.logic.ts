import type {
  HqCandidates,
  HqIneligible,
  HqMove,
  HqSetupStep,
  HqStandby,
  HqStandbyPreview,
  HqStatus,
  HqSwapPlan,
} from "./hqModel";

/** The plain words and the button rules of the HQ screen, from the numbers HQ sent. */

export type FormatAt = (iso: string) => string;

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
export const formatClock: FormatAt = (iso) => clock.format(new Date(iso));
export const formatClockMs = (ms: number) => clock.format(new Date(ms));

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** "40 seconds", "3 minutes": how long, rounded the way a person would say it. */
export function duration(seconds: number): string {
  if (seconds < 90) return plural(Math.max(1, Math.round(seconds)), "second");
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return plural(minutes, "minute");
  const hours = Math.round(minutes / 60);
  return hours < 48 ? plural(hours, "hour") : plural(Math.round(hours / 24), "day");
}

/** "Alive" and "not answering" never share a screen: the standby's probe decides which one HQ is. */
export function hqHeadline(hq: HqStatus["hq"], takeover: HqStatus["takeover"] = null): string {
  if (!hq.reachable) {
    return takeover?.hqAlive ? "cut off from this machine, but still running" : "not answering";
  }
  switch (hq.state) {
    case "serving":
      return hq.counts === null
        ? "serving"
        : `serving, ${plural(hq.counts.projects, "project")}, ${plural(hq.counts.connected, "machine")} connected`;
    case "frozen":
      return "paused for a move";
    case "fenced":
      return "stopped, another machine is HQ";
    case "standby":
      return "waiting as the standby";
    default:
      return hq.state;
  }
}

/** The "Last move" row: a move that is running or failed is said, never "none". */
export function lastMoveLine(status: HqStatus, formatAt: FormatAt): string {
  const { move, lastMove } = status;
  if (move !== null && move.state !== "done") {
    const route = `${move.from} to ${move.to}`;
    if (move.state === "failed") {
      return move.aborted
        ? `${route}: did not happen, nothing was lost`
        : `${route}: stopped at "${stepLabel(move.failure?.step ?? move.step)}"`;
    }
    return `${route}: in progress`;
  }
  if (lastMove !== null) {
    return lastMove.outcome === "done"
      ? `${lastMove.from} to ${lastMove.to} at ${formatAt(lastMove.at)}`
      : `${lastMove.from} to ${lastMove.to}: did not happen, nothing was lost`;
  }
  return move === null ? "none" : `${move.from} to ${move.to}: done`;
}

export function standbyLine(standby: HqStandby): string {
  if (standby.state === "unreachable") return "not reachable";
  if (standby.state === "unknown") return "could not be asked just now";
  if (standby.state === "copying" || standby.behindSeconds === null) {
    return "making its first copy";
  }
  return `ready, ${duration(standby.behindSeconds)} behind`;
}

export const SETUP_LABELS: Record<HqSetupStep, string> = {
  asking: "Asking the machine",
  copying: "Copying everything over",
  checking: "Checking the copy",
  ready: "Ready",
};

export const SETUP_STEPS: readonly HqSetupStep[] = ["asking", "copying", "checking", "ready"];

export function ineligibleReason(reason: HqIneligible, formatAt: FormatAt): string {
  switch (reason.kind) {
    case "not_trusted":
      return "not trusted with secrets";
    case "needs_update":
      return "needs an update";
    case "offline":
      return reason.since === null ? "offline" : `offline since ${formatAt(reason.since)}`;
    case "no_disk":
      return "not enough disk";
    case "public_address":
      return "connects through the public address, HQ cannot reach it";
    case "is_hq":
      return "is HQ";
    case "is_standby":
      return "is already the standby";
    case "behind":
      return "more than two minutes behind HQ";
    case "other":
      return reason.text;
  }
}

/** The numbers behind one candidate's confirm: HQ's shared ones and that machine's own. */
export function standbyPreviewFor(list: HqCandidates, machine: string): HqStandbyPreview | null {
  const candidate = list.candidates.find((entry) => entry.machine === machine);
  return candidate === undefined
    ? null
    : { ...list.preview, sessionsRunning: candidate.sessionsRunning };
}

export function standbyConfirm(machine: string, preview: HqStandbyPreview) {
  return {
    title: `Make ${machine} the standby for HQ?`,
    lines: [
      `${machine} stops running agents and jobs while it is the standby.${
        preview.sessionsRunning > 0
          ? ` ${plural(preview.sessionsRunning, "session")} running there now will be stopped.`
          : ""
      } Its own local projects are kept and come back when it stops being the standby.`,
      `${machine} will hold a full copy of all ${plural(preview.projects, "project")} and HQ's keys and passwords${
        preview.secrets.length > 0 ? ` (${preview.secrets.join(", ")})` : ""
      }.`,
      copyTiming(preview),
      `To undo: "Stop using ${machine} as standby". Its copy and the secrets are deleted and it goes back to work.`,
    ],
  };
}

function copyTiming(preview: HqStandbyPreview): string {
  const first =
    preview.firstCopySeconds === null
      ? "HQ cannot say yet how long the first copy takes."
      : `First copy: about ${duration(preview.firstCopySeconds)}.`;
  return preview.behindSeconds === null
    ? first
    : `${first} After that it stays about ${duration(preview.behindSeconds)} behind.`;
}

export const failedChecks = (plan: HqSwapPlan) =>
  plan.checks.filter((check) => check.problem !== null);

/** No override: the button is on only when every check passed. */
export const swapAllowed = (plan: HqSwapPlan) => failedChecks(plan).length === 0;

function downTime(plan: HqSwapPlan): string {
  if (plan.downSeconds === null) return "HQ cannot say yet how long there will be no HQ.";
  const parts =
    plan.copySeconds !== null && plan.restoreSeconds !== null
      ? ` (measured from the last backup: ${duration(plan.copySeconds)} to copy, ${duration(plan.restoreSeconds)} to restore, plus checks)`
      : "";
  return `About ${duration(plan.downSeconds)} with no HQ${parts}.`;
}

export function swapConfirm(plan: HqSwapPlan, servedByHq: boolean, back = false) {
  const lines = [
    `Everything moves together: all ${plural(plan.projects.length, "project")} (${plan.projects.join(", ")}), members, invites, secrets.`,
    `${downTime(plan)} During that time work items and mail on every machine still read, and new changes wait and are sent after. Builds and checks that GitHub starts wait in the queue. Agents cannot read or change issues from the command line.`,
    plan.sessionsStopped === 0
      ? `No agent sessions are running on ${plan.from}. Sessions on other machines keep running.`
      : `${plural(plan.sessionsStopped, "agent session")} running on ${plan.from} will be stopped. Sessions on other machines keep running.`,
    "Members do nothing. Their machines find " + plan.to + " by themselves.",
    `Does not move: sessions and terminals on ${plan.from}; the public address.`,
    `Afterwards ${plan.from} becomes the standby, so you can swap back the same way.`,
    "You can cancel until the switch itself; cancelling returns to " +
      plan.from +
      " with nothing lost.",
  ];
  const extras: string[] = [];
  if (servedByHq) {
    extras.push(
      `This page is served by ${plan.from}. It will show the move's progress, then a link to ${plan.to}.`,
    );
  }
  if (plan.publicAddress !== null) {
    extras.push(
      `${plural(plan.publicAddress.members, "member")} connect${plan.publicAddress.members === 1 ? "s" : ""} through the public address ${plan.publicAddress.address}. They are cut off after the move until that address points at ${plan.to}. This is not automatic.`,
    );
  }
  for (const absent of plan.absentMembers) {
    extras.push(
      `1 member machine (${absent.machine}) has ${
        absent.unseenSeconds === null
          ? "never been seen"
          : `not been seen for ${duration(absent.unseenSeconds)}`
      }. It will follow when it comes back.`,
    );
  }
  return {
    title: back
      ? `Swap back: move HQ from ${plan.from} to ${plan.to}?`
      : `Move HQ from ${plan.from} to ${plan.to}?`,
    lines,
    extras,
  };
}

const MOVE_LABELS: Record<string, string> = {
  preflight: "Checking both machines",
  freeze: "Pausing HQ",
  final_set: "Taking the last copy",
  restore: "Loading it on the new HQ",
  verify: "Comparing the two",
  flip: "Switching",
  follow: "Machines reconnecting",
  fence_old: "Stopping the old HQ",
  done: "Done",
};
const GENERIC_STEP = "Working on it";

const stepLabel = (step: string) => MOVE_LABELS[step] ?? GENERIC_STEP;

/** Cancel until `flip`; a step this screen does not know may be before it, so it offers Cancel. */
const cancellable = (step: string) => step !== "flip" && step !== "follow" && step !== "done";

export type MoveRowState = "done" | "current" | "failed" | "pending";

export interface MoveRow {
  readonly id: string;
  readonly label: string;
  readonly state: MoveRowState;
}

const ROW_STATES: Record<string, MoveRowState> = {
  done: "done",
  running: "current",
  failed: "failed",
  pending: "pending",
};

function rowLabel(move: HqMove, id: string): string {
  if (id === "restore") return `Loading it on ${move.to}`;
  if (id === "follow" && move.state !== "done" && move.following !== null) {
    return `Machines reconnecting (${move.following.reconnected} of ${move.following.total})`;
  }
  return stepLabel(id);
}

/** The log's own steps, in its order; once done, the count is history and no last row repeats the outcome. */
export function moveRows(move: HqMove): readonly MoveRow[] {
  const finished = move.state === "done";
  const logged = move.steps.filter((step) => step.state !== "skipped");
  const rows = logged.map((step): MoveRow => ({
    id: step.id,
    label: rowLabel(move, step.id),
    state: finished ? "done" : (ROW_STATES[step.state] ?? "pending"),
  }));
  // A log with no steps yet still shows the step it is on, as the one running (or that stopped).
  if (rows.length === 0) {
    rows.push({
      id: move.step,
      label: stepLabel(move.step),
      state: move.state === "failed" ? "failed" : "current",
    });
  }
  if (finished || move.kind !== "swap") return rows;
  return [
    ...rows,
    {
      id: "done",
      label: `HQ is ${move.to}. ${move.from} is the standby (catching up).`,
      state: "pending",
    },
  ];
}

export interface MoveOutcome {
  readonly tone: "info" | "warn" | "ok";
  readonly text: string;
  readonly actions: ReadonlyArray<"cancel" | "retry" | "resume" | "swap_back">;
}

/** What the progress screen says now and which buttons it offers. */
export function moveOutcome(move: HqMove): MoveOutcome {
  // Only a planned move can be called off; a takeover or a retire can only be resumed.
  const swap = move.kind === "swap";
  if (move.state === "half_flipped") {
    return {
      tone: "warn",
      text: "No machine is running HQ right now. Resuming...",
      actions: ["resume"],
    };
  }
  if (move.state === "failed") {
    if (move.aborted) {
      return {
        tone: "warn",
        text: `HQ is back on ${move.from}, nothing was lost.${reasonSuffix(move)}`,
        actions: [],
      };
    }
    return {
      tone: "warn",
      text: `${swap ? "The move" : "It"} stopped at "${stepLabel(move.failure?.step ?? move.step)}".${reasonSuffix(move)}`,
      actions: swap ? ["retry", "cancel"] : ["retry"],
    };
  }
  if (move.state === "done") {
    return {
      tone: "ok",
      text:
        move.kind === "swap"
          ? `HQ is ${move.to}. ${move.from} is the standby.`
          : move.kind === "promote"
            ? `HQ is ${move.to}. No standby.`
            : `${move.from}'s old copy is removed.`,
      actions: [],
    };
  }
  const swapBack = swap && move.step === "follow" ? (["swap_back"] as const) : ([] as const);
  return {
    tone: "info",
    text:
      move.kind === "retire"
        ? `Removing ${move.from}'s old copy.`
        : move.step === "follow"
          ? `HQ is ${move.to}. Machines are reconnecting.`
          : move.kind === "promote"
            ? `Taking over on ${move.to}.`
            : `Moving HQ to ${move.to}.`,
    actions: [...(swap && cancellable(move.step) ? (["cancel"] as const) : []), ...swapBack],
  };
}

const reasonSuffix = (move: HqMove) => (move.failure ? ` ${move.failure.reason}` : "");

export function stragglerLine(move: HqMove): string | null {
  const stragglers = move.following?.stragglers ?? [];
  if (stragglers.length === 0) return null;
  const names = stragglers.map((straggler) => `${straggler.machine} (${straggler.why})`);
  return `Not following yet: ${names.join(", ")}.`;
}

export interface TakeoverView {
  /** Both buttons exist, but only one is right: HQ answering the standby means Swap. */
  readonly mode: "take_over" | "use_swap";
  readonly headline: string;
  readonly lines: readonly string[];
  readonly confirmLabel: string;
  /** Why the button is off even with every tick, in plain words; null when it may be pressed. */
  readonly blockedReason: string | null;
  readonly secretsLine: string | null;
  readonly residual: string;
}

/** A move still going or stopped and waiting: not one that ended, was called off or rolled back. */
export const moveActive = (move: HqMove | null): move is HqMove =>
  move !== null && move.state !== "done" && !move.aborted;

/** The time HQ last answered, said as a sentence tail: " since 2:02 PM (6 minutes)", or "". */
const sinceText = (takeover: NonNullable<HqStatus["takeover"]>, formatAt: FormatAt, now: number) =>
  takeover.hqLastAnsweredAt === null
    ? ""
    : ` since ${formatAt(takeover.hqLastAnsweredAt)} (${duration(
        Math.max(0, Math.round((now - Date.parse(takeover.hqLastAnsweredAt)) / 1000)),
      )})`;

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What a takeover loses, by the standby's newest set (both ends may be unknown): "anything ... lost". */
function lossClause(
  takeover: NonNullable<HqStatus["takeover"]>,
  hq: HqStatus["hq"],
  formatAt: FormatAt,
): string {
  if (takeover.standbyHasUntil === null) {
    return `anything saved on ${hq.machine} since its newest copy`;
  }
  const about = takeover.lossSeconds === null ? "" : ` (about ${duration(takeover.lossSeconds)})`;
  return `anything saved on ${hq.machine} after ${formatAt(takeover.standbyHasUntil)}${about}`;
}

const invitedAgain = (takeover: NonNullable<HqStatus["takeover"]>, formatAt: FormatAt) =>
  takeover.standbyHasUntil === null
    ? "A machine that joined since then must be invited again."
    : `A machine that joined after ${formatAt(takeover.standbyHasUntil)} must be invited again.`;

const secretsWarning = (standby: HqStandby) =>
  standby.secrets === "unknown"
    ? `Builds and receipts may not work on ${standby.machine} until you enter its keys and passwords again.`
    : `Builds and receipts will not work on ${standby.machine} until you enter its keys and passwords again.`;

export function takeoverView(
  status: HqStatus,
  formatAt: FormatAt,
  now: number,
): TakeoverView | null {
  const { takeover, standby, hq, move } = status;
  // A planned move has its own Resume and Cancel; Take over would race it.
  if (takeover === null || standby === null || moveActive(move)) return null;
  const residual = `If ${hq.machine} is alive but cut off, members that can still reach it keep saving changes there, and those changes are lost when it comes back.`;
  if (takeover.hqAlive) {
    return {
      mode: "use_swap",
      headline: `${hq.machine} (HQ) is running, but this machine cannot reach it.`,
      lines: ["Use Swap instead: it loses nothing."],
      confirmLabel: "",
      blockedReason: null,
      secretsLine: null,
      residual,
    };
  }
  const blockedReason =
    standby.state === "unreachable"
      ? `${standby.machine} cannot be reached, so it cannot take over yet.`
      : standby.state === "unknown" || takeover.standbyUnasked
        ? `${standby.machine} could not be asked just now, so it cannot take over yet.`
        : standby.state === "copying" || standby.stamp === null
          ? `${standby.machine} has not finished its first copy, so it has nothing to take over with.`
          : standby.blockers.length > 0
            ? `${standby.machine} cannot take over yet: ${standby.blockers.join(" ")}`
            : null;
  return {
    mode: "take_over",
    headline: `${hq.machine} (HQ) ${
      takeover.hqLastAnsweredAt === null ? "is not answering" : "has not answered"
    }${sinceText(takeover, formatAt, now)}.`,
    lines: [
      standby.state === "unreachable"
        ? `Standby ${standby.machine} cannot be reached right now.`
        : standby.state === "unknown"
          ? `Standby ${standby.machine} could not be asked just now.`
          : takeover.standbyHasUntil === null
            ? `Standby ${standby.machine} is reachable.`
            : `Standby ${standby.machine} is reachable and has everything up to ${formatAt(takeover.standbyHasUntil)}.`,
      `If you take over: ${standby.machine} becomes HQ. ${capitalized(lossClause(takeover, hq, formatAt))} is lost. Changes waiting on members' machines are kept and sent to ${standby.machine}. ${invitedAgain(takeover, formatAt)}`,
    ],
    confirmLabel: `Take over on ${standby.machine}`,
    blockedReason,
    secretsLine:
      standby.secrets === "held"
        ? null
        : standby.secrets === "missing"
          ? secretsWarning(standby)
          : `HQ could not check whether ${standby.machine} holds its keys and passwords. ${secretsWarning(standby)}`,
    residual,
  };
}

/** The checkboxes the Take over button needs: both are the plan's flags, never a default. */
export const takeoverReady = (view: TakeoverView, checked: boolean, withoutSecrets: boolean) =>
  view.mode === "take_over" &&
  view.blockedReason === null &&
  checked &&
  (view.secretsLine === null || withoutSecrets);

/** Why Take over is still off when the standby is fine: the ticks left to do; null when none. */
export function takeoverHint(
  view: TakeoverView,
  checked: boolean,
  withoutSecrets: boolean,
): string | null {
  if (view.mode !== "take_over" || view.blockedReason !== null) return null;
  const needsSecretsTick = view.secretsLine !== null;
  const left = (checked ? 0 : 1) + (needsSecretsTick && !withoutSecrets ? 1 : 0);
  if (left === 0) return null;
  if (!needsSecretsTick) return "Tick the box to continue.";
  return left === 2 ? "Tick both boxes to continue." : "Tick the other box to continue.";
}

/** The one question before Take over acts: what is lost and who finds out (plan 1.4). */
export function takeoverConfirm(status: HqStatus, formatAt: FormatAt, withoutSecrets: boolean) {
  const { takeover, standby, hq } = status;
  if (takeover === null || standby === null) return null;
  const lines = [
    `${standby.machine} becomes HQ and there is no standby afterwards.`,
    `Lost: ${lossClause(takeover, hq, formatAt)}. ${invitedAgain(takeover, formatAt)}`,
    `Kept: changes waiting on members' machines are sent to ${standby.machine}.`,
    `Told: members' machines find ${standby.machine} by themselves, and everyone sees a notice that HQ moved. Nobody has to do anything.`,
    `If ${hq.machine} comes back, it stops itself. You then choose to use it as the standby or remove its old copy.`,
    "This cannot be undone.",
  ];
  if (withoutSecrets) lines.splice(3, 0, secretsWarning(standby));
  return {
    title: `Take over on ${standby.machine}?`,
    lines,
    action: `Take over on ${standby.machine}`,
  };
}

export interface HqBannerSpec {
  readonly id: string;
  readonly tone: "warn" | "info";
  readonly text: string;
  /** Once-only banners may be dismissed. */
  readonly dismissible: boolean;
  readonly href?: string;
}

/** Outside the HQ view the owner sees a banner only when something is wrong (1.5). */
export function hqBanners(status: HqStatus, formatAt: FormatAt): readonly HqBannerSpec[] {
  const banners: HqBannerSpec[] = [];
  const { move, standby, hq, servedBy } = status;
  if (status.canManage && status.takeover !== null && !status.takeover.hqAlive) {
    banners.push({
      id: "hq-silent",
      tone: "warn",
      text: `${hq.machine} (HQ) ${
        status.takeover.hqLastAnsweredAt === null
          ? "is not answering"
          : `has not answered since ${formatAt(status.takeover.hqLastAnsweredAt)}`
      }. Open HQ to take over.`,
      dismissible: false,
    });
  }
  if (status.canManage && standby !== null) {
    if (standby.state === "unreachable" || standby.state === "unknown") {
      banners.push({
        id: "standby-behind",
        tone: "warn",
        text: `Standby ${standby.machine} cannot be reached.`,
        dismissible: false,
      });
    } else if (standby.behindSeconds !== null && standby.behindSeconds > 120) {
      banners.push({
        id: "standby-behind",
        tone: "warn",
        text: `Standby ${standby.machine} is ${duration(standby.behindSeconds)} behind.`,
        dismissible: false,
      });
    }
  }
  if (move !== null) {
    const banner = moveBanner(move);
    if (banner !== null) banners.push(banner);
  }
  if (move !== null && move.state === "done" && move.kind !== "retire") {
    banners.push({
      id: `move-done:${move.id}`,
      tone: "info",
      text: `HQ moved to ${move.to}.`,
      dismissible: true,
    });
  }
  const hqHref = servedBy.hqUrl === null ? null : safeHttpUrl(servedBy.hqUrl);
  if (servedBy.parked) {
    banners.push({
      id: "parked",
      tone: "warn",
      text: parkedText(servedBy.state, hq.machine),
      dismissible: false,
      ...(hqHref === null ? {} : { href: hqHref }),
    });
  }
  return banners;
}

/** Only a fenced machine is no longer HQ; a frozen one may serve again, a standby never did. */
function parkedText(state: string, hqMachine: string): string {
  switch (state) {
    case "fenced":
      return `This machine is no longer HQ. HQ is ${hqMachine}.`;
    case "frozen":
      return "HQ on this machine is paused for a move.";
    case "standby":
      return `This machine is the standby. HQ is ${hqMachine}.`;
    default:
      return `This machine is not running HQ. HQ is ${hqMachine}.`;
  }
}

/** One banner per move state: writes wait only between the pause and the switch. */
function moveBanner(move: HqMove): HqBannerSpec | null {
  if (move.state === "half_flipped") {
    return {
      id: "move-half",
      tone: "warn",
      text: "No machine is running HQ right now. HQ is resuming the move.",
      dismissible: false,
    };
  }
  if (move.state === "failed") {
    return {
      id: "move-failed",
      tone: "warn",
      text: move.aborted
        ? `The move to ${move.to} did not happen. HQ is still ${move.from}, nothing was lost.`
        : `The move to ${move.to} stopped. Changes may be waiting.`,
      dismissible: false,
    };
  }
  if (move.state === "running" && move.step !== "preflight" && move.step !== "follow") {
    const wait = move.remainingSeconds === null ? "" : ` About ${duration(move.remainingSeconds)}.`;
    return {
      id: "move-running",
      tone: "info",
      text: `HQ is moving to ${move.to}. New changes are waiting.${wait}`,
      dismissible: false,
    };
  }
  return null;
}

/** A link is shown only when it is a web address. */
export function safeHttpUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** The swap dialog's plan is what the owner read: HQ and the standby must still be those two. */
export const swapPlanStale = (plan: HqSwapPlan, status: HqStatus) =>
  status.hq.machine !== plan.from || status.standby?.machine !== plan.to;

export function confirmCopy(pick: {
  readonly kind: "clear_standby" | "use_as_standby" | "remove_copy";
  readonly machine: string;
}) {
  const { machine } = pick;
  switch (pick.kind) {
    case "clear_standby":
      return {
        title: `Stop using ${machine} as standby?`,
        lines: [
          `${machine}'s copy of HQ and the secrets it holds are deleted, and it goes back to work.`,
          "Until you choose another standby, HQ comes back only from the last backup if it dies.",
        ],
        action: `Stop using ${machine} as standby`,
      };
    case "use_as_standby":
      return {
        title: `Use ${machine} as the standby?`,
        lines: [
          `${machine}'s old copy is dropped and it starts following the new HQ.`,
          `${machine} stops running agents and jobs while it is the standby.`,
        ],
        action: `Use ${machine} as the standby`,
      };
    case "remove_copy":
      return {
        title: `Remove ${machine}'s old copy?`,
        lines: [
          `The old copy of HQ on ${machine} is deleted. This cannot be undone.`,
          `${machine} goes back to its own work and is not a standby.`,
        ],
        action: `Remove ${machine}'s old copy`,
      };
  }
}

export function formerHqLine(status: HqStatus): string | null {
  const former = status.formerHq;
  if (former === null) return null;
  return former.fence === "unconfirmed"
    ? `${former.machine} has not confirmed it stopped.`
    : `${former.machine} is back and stopped itself.`;
}
