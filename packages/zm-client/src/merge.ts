import type { ZmDecision, ZmDecisionList } from "./schema.ts";

/** One connected machine's Decisions list, as the client last read it. */
export interface MachineDecisions {
  readonly environmentId: string;
  readonly primary: boolean;
  /** The last list read, kept when a later read fails; undefined before the first one answers. */
  readonly list: ZmDecisionList | undefined;
  /** The latest read failed. */
  readonly unreadable: boolean;
}

export interface MergedRow {
  readonly entry: ZmDecision;
  /** The machine whose copy won. */
  readonly from: string;
  /** A machine of the reader's own that has a copy, primary first: where an answer goes. None: seen only through someone else. */
  readonly answerVia: string | undefined;
}

export interface MachineProblem {
  readonly environmentId: string;
  readonly machine: string | undefined;
  /** `unreadable`: the last read failed. `behind`: zm says some of its projects are not synced. */
  readonly kind: "unreadable" | "behind";
}

export interface MergedDecisions {
  /** Every row once, in the primary's order, then each other machine's new rows. */
  readonly rows: ReadonlyArray<MergedRow>;
  /**
   * The rows the reader can answer, as one list with the reader's names and person ids from each
   * machine of theirs: what badges, counts and alerts read.
   */
  readonly mine: ZmDecisionList | undefined;
  /** Some machine's zm cut its list, so a count is "at least". */
  readonly atLeast: boolean;
  /** Went wrong: a machine that could not be read, or one whose zm is behind. */
  readonly problems: ReadonlyArray<MachineProblem>;
}

const DECIDED = new Set(["answered", "recorded"]);

/** answered beats withdrawn beats open: a row is never open again once any copy says decided. */
function statusRank(entry: ZmDecision): number {
  const status = entry.ask?.status;
  return status && DECIDED.has(status) ? 2 : status === "withdrawn" ? 1 : 0;
}

/** The latest of an action's end, verification and check, in ms; 0 when it has none. */
function actionAt(entry: ZmDecision): number {
  const state = entry.ask?.action_state;
  return Math.max(
    0,
    ...[state?.ended_at, state?.verified_at, state?.checked_at].map((at) =>
      at === undefined ? 0 : Date.parse(at) || 0,
    ),
  );
}

function rowKey(entry: ZmDecision, environmentId: string, index: number): string {
  if (entry.ask) return `ask:${entry.ask.id}`;
  if (entry.work) return `work:${entry.work.id}`;
  return `${entry.kind}:${environmentId}:${index}`;
}

const isBehind = (machine: MachineDecisions) => (machine.list?.behind?.length ?? 0) > 0;

/** Whether `copy` (from `machine`) should replace `current` (from `held`). */
function wins(
  copy: ZmDecision,
  machine: MachineDecisions,
  current: ZmDecision,
  held: MachineDecisions,
): boolean {
  const rank = statusRank(copy) - statusRank(current);
  if (rank !== 0) return rank > 0;
  const at = actionAt(copy);
  const heldAt = actionAt(current);
  if (at !== heldAt) return at > heldAt;
  // Then the primary's copy, unless it is behind and another machine is not.
  const trust = (m: MachineDecisions) => (isBehind(m) ? 0 : m.primary ? 2 : 1);
  return trust(machine) > trust(held);
}

const overlaps = (a: ReadonlyArray<string> | undefined, b: ReadonlyArray<string> | undefined) =>
  a !== undefined && b !== undefined && a.some((id) => b.includes(id));

/**
 * One Decisions view from every connected machine (Z3 UX plan 4.2). The primary's list is the
 * base. "You" are the reader identities of the primary and of machines signed in as the same
 * person (a shared directory person id); rows only another person's machine sees are kept for
 * view but never answerable here, counted, or badged.
 */
export function mergeDecisions(machines: ReadonlyArray<MachineDecisions>): MergedDecisions {
  const ordered = [...machines].sort((a, b) => Number(b.primary) - Number(a.primary));
  const primary = ordered.find((machine) => machine.primary && machine.list !== undefined);
  const yours = (machine: MachineDecisions) =>
    machine.list !== undefined &&
    (machine === primary || overlaps(machine.list.readerPerson, primary?.list?.readerPerson));
  const won = new Map<string, { entry: ZmDecision; machine: MachineDecisions }>();
  const via = new Map<string, string>();
  const order: Array<string> = [];
  for (const machine of ordered) {
    const own = yours(machine);
    machine.list?.decisions.forEach((entry, index) => {
      const key = rowKey(entry, machine.environmentId, index);
      const held = won.get(key);
      if (held === undefined) order.push(key);
      if (held === undefined || wins(entry, machine, held.entry, held.machine)) {
        won.set(key, { entry, machine });
      }
      if (own && !via.has(key)) via.set(key, machine.environmentId);
    });
  }
  const rows = order.map((key) => {
    const { entry, machine } = won.get(key)!;
    return { entry, from: machine.environmentId, answerVia: via.get(key) };
  });
  const mine = ordered.filter(yours);
  const unique = (values: ReadonlyArray<string>) => [...new Set(values)];
  const person = unique(mine.flatMap((machine) => machine.list?.readerPerson ?? []));
  let merged: ZmDecisionList | undefined;
  if (primary?.list) {
    const { readerPerson: _, ...base } = primary.list;
    merged = {
      ...base,
      decisions: rows.filter((row) => row.answerVia !== undefined).map((row) => row.entry),
      reader: unique(mine.flatMap((machine) => machine.list?.reader ?? [])),
      // Absent, not empty, when no zm gave one: an empty list would turn off matching by name.
      ...(person.length > 0 ? { readerPerson: person } : {}),
    };
  }
  return {
    rows,
    mine: merged,
    atLeast: ordered.some((machine) => (machine.list?.skipped?.length ?? 0) > 0),
    problems: ordered.flatMap((machine): ReadonlyArray<MachineProblem> => {
      const kind = machine.unreadable ? "unreadable" : isBehind(machine) ? "behind" : undefined;
      return kind
        ? [{ environmentId: machine.environmentId, machine: machine.list?.machine, kind }]
        : [];
    }),
  };
}
