import type { ZmAsk, ZmDecision, ZmProblem } from "./schema.ts";

/**
 * What a held answer's send came to. `terminal`: the ask was settled some other way (answered
 * by someone else, withdrawn, gone), so its line stands like an answer. `failed`: the ask is
 * still open and `problem` says why (unreachable, not an owner, needs a signed answer).
 */
export type PendingOutcome =
  | {
      readonly kind: "done" | "terminal";
      readonly line: string;
    }
  | { readonly kind: "failed"; readonly problem: ZmProblem };

export type PendingState =
  | { readonly kind: "held" }
  | { readonly kind: "sending" }
  | { readonly kind: "done"; readonly line: string; readonly at: number }
  | { readonly kind: "failed"; readonly problem: ZmProblem };

export interface PendingAnswer<S> {
  readonly id: string;
  /** The environment whose list the asks were read from; only its reads can drop the answer. */
  readonly environmentId: string;
  readonly label: string;
  readonly text?: string;
  readonly snapshot: S;
  readonly state: PendingState;
}

interface Slot<S> {
  entry: PendingAnswer<S>;
  readonly commit: () => Promise<PendingOutcome>;
  timer: unknown;
  readonly key: string;
}

const revisionOf = (ask: ZmAsk, project: string | undefined) =>
  JSON.stringify([
    project,
    ask.project,
    ask.receipt_key,
    ask.same_as,
    ask.for,
    ask.owner_person,
    ask.owner,
    ask.to,
    ask.card_sha256,
    ask.card,
    ask.body,
    ask.action_text,
    ask.subject,
    ask.not_checked,
    ask.decision,
    ask.default_applied,
  ]);

const changedProblem = {
  message: "This decision changed or is unavailable. Refresh and choose again.",
  action: "refresh",
} as const;

/**
 * zm records an answer the moment it arrives and passes it to the agent in the same request, so
 * Undo means not sending yet: each answer waits `delayMs`, then sends. Nothing is stored; a page
 * torn down before the send leaves the ask open, which is the safe side.
 */
export function createPendingAnswers<S>(options: {
  readonly delayMs: number;
  readonly setTimer: (run: () => void, delayMs: number) => unknown;
  readonly clearTimer: (timer: unknown) => void;
  readonly now: () => number;
  /** After each send, whatever it came to: the open lists should read zm again. */
  readonly onCommitted?: () => void;
  readonly readBeforeCommit: (environmentId: string) => Promise<ReadonlyArray<ZmDecision>>;
}) {
  const byId = new Map<string, Slot<S>>();
  const keyOf = (environmentId: string, id: string) => JSON.stringify([environmentId, id]);
  const listeners = new Set<() => void>();
  let list: ReadonlyArray<PendingAnswer<S>> = [];

  const changed = () => {
    list = [...byId.values()].map((record) => record.entry);
    for (const listener of listeners) listener();
  };
  const setState = (record: Slot<S>, state: PendingState) => {
    record.entry = { ...record.entry, state };
  };
  const remove = (record: Slot<S>) => {
    byId.delete(record.key);
  };

  const send = (record: Slot<S>) => {
    if (record.timer !== undefined) options.clearTimer(record.timer);
    record.timer = undefined;
    setState(record, { kind: "sending" });
    changed();
    void record
      .commit()
      .catch((): PendingOutcome => ({
        kind: "failed",
        problem: { message: "Mezze couldn't send that answer. Try again.", action: "retry" },
      }))
      .then((outcome) => {
        if (byId.get(record.key) !== record) return;
        setState(
          record,
          outcome.kind === "failed"
            ? { kind: "failed", problem: outcome.problem }
            : { kind: "done", line: outcome.line, at: options.now() },
        );
        changed();
        options.onCommitted?.();
      });
  };

  return {
    /** Starts the wait. Refused (false) while the selected ask is held, sending or answered here. */
    hold(
      ask: ZmAsk,
      answer: {
        readonly environmentId: string;
        readonly project: string | undefined;
        readonly label: string;
        readonly text?: string | undefined;
        readonly snapshot: S;
        readonly commit: () => Promise<PendingOutcome>;
      },
    ): boolean {
      const key = keyOf(answer.environmentId, ask.id);
      const revision = revisionOf(ask, answer.project);
      const existing = byId.get(key);
      if (existing && existing.entry.state.kind !== "failed") return false;
      const record: Slot<S> = {
        entry: {
          id: ask.id,
          environmentId: answer.environmentId,
          label: answer.label,
          ...(answer.text ? { text: answer.text } : {}),
          snapshot: answer.snapshot,
          state: { kind: "held" },
        },
        commit: async () => {
          const entries = await options.readBeforeCommit(answer.environmentId);
          const current = entries.find(
            (entry) => entry.ask?.id === ask.id && entry.project_slug === answer.project,
          );
          if (
            current?.ask?.status !== "open" ||
            revisionOf(current.ask, current.project_slug) !== revision
          )
            return { kind: "failed", problem: changedProblem };
          return answer.commit();
        },
        timer: undefined,
        key,
      };
      record.timer = options.setTimer(() => {
        record.timer = undefined;
        if (record.entry.state.kind === "held") send(record);
      }, options.delayMs);
      byId.set(key, record);
      changed();
      return true;
    },
    /** Takes back a held answer, returning its note; undefined once it is sending or sent. */
    undo(environmentId: string, id: string): { readonly text?: string } | undefined {
      const record = byId.get(keyOf(environmentId, id));
      if (record?.entry.state.kind !== "held") return undefined;
      options.clearTimer(record.timer);
      remove(record);
      changed();
      return record.entry.text ? { text: record.entry.text } : {};
    },
    /** Sends a failed answer again, now. */
    retry(environmentId: string, id: string): boolean {
      const record = byId.get(keyOf(environmentId, id));
      if (record?.entry.state.kind !== "failed" || record.entry.state.problem.action !== "retry")
        return false;
      send(record);
      return true;
    },
    /** Sends every held answer now: the page is going out of sight, and Undo with it. */
    flushAll() {
      for (const record of byId.values()) {
        if (record.entry.state.kind === "held") send(record);
      }
    },
    get: (environmentId: string, id: string): PendingAnswer<S> | undefined =>
      byId.get(keyOf(environmentId, id))?.entry,
    /** Forgets a done or failed answer; a held one is taken back with `undo`. */
    dismiss(environmentId: string, id: string) {
      const record = byId.get(keyOf(environmentId, id));
      if (record?.entry.state.kind !== "done" && record?.entry.state.kind !== "failed") return;
      remove(record);
      changed();
    },
    /** A settled answer leaves the store once a newer observation drops it. */
    read(environmentId: string, at: number, decisions: ReadonlyArray<ZmDecision>) {
      let dropped = false;
      for (const record of byId.values()) {
        const { state, id } = record.entry;
        if (record.entry.environmentId !== environmentId || state.kind !== "done" || at <= state.at)
          continue;
        if (decisions.some((entry) => entry.ask?.id === id && entry.ask.status === "open"))
          continue;
        remove(record);
        dropped = true;
      }
      if (dropped) changed();
    },
    /** Every answer here, one entry each; the same array until something changes. */
    entries: (): ReadonlyArray<PendingAnswer<S>> => list,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export type PendingAnswers<S> = ReturnType<typeof createPendingAnswers<S>>;
