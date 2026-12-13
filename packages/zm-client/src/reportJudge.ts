import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { DECISION_RUBRIC } from "./rubrics/decisionLine.ts";

// The "Decision?" badge on a report is a model's reading of its meaning, never a pattern match.
// The server judges each report once and the clients only read the
// answer: a render never waits on, or starts, a judgement. Answers go to a store the server provides
// (a file under the Z3 home), so a restart does not pay for the same reports again.

/** `held`: no model answered, so the report is neither flagged nor cleared; it is looked at again later. */
export const ReportJudgement = Schema.Literals(["decision", "news", "held"]);
export type ReportJudgement = typeof ReportJudgement.Type;

export const DecisionVerdict = Schema.Struct({
  needsDecision: Schema.Boolean,
  reason: Schema.String,
});
export type DecisionVerdict = typeof DecisionVerdict.Type;

export const DECISION_JSON_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    needsDecision: { type: "boolean" },
    reason: { type: "string" },
  },
  required: ["needsDecision", "reason"],
  additionalProperties: false,
});

const REPORT_CHARS = 4000;
const REPORT_OPEN = "<report>";
const REPORT_CLOSE = "</report>";

/** The report goes in a data block; a closing tag inside it cannot end the block early. */
export const decisionPrompt = (body: string) =>
  [
    DECISION_RUBRIC,
    "",
    REPORT_OPEN,
    body
      .trim()
      .slice(0, REPORT_CHARS)
      .replace(/<(\/?)report>/gi, "<$1 report>"),
    REPORT_CLOSE,
  ].join("\n");

/** What the judge answered for one report; `undefined` is `held`. */
export type ReportVerdict = DecisionVerdict | undefined;

/** A held judgement is tried again after this long; an answer is kept. */
export const HELD_RETRY_MS = 10 * 60_000;
/** This many held answers in a row mean the model is not there (claude missing or signed out). */
export const HELD_STREAK_LIMIT = 3;
/** Then judging stops for this long, doubling each time it is held again, up to the cap. */
export const BACKOFF_MS = 30 * 60_000;
export const BACKOFF_CAP_MS = 4 * 60 * 60_000;
// Above the reports of every project one read can show, or each look would evict the next one's.
const CACHE_LIMIT = 5_000;
const PARALLEL = 2;

/** A kept answer; a held look is never stored. */
export const StoredJudgement = Schema.Literals(["decision", "news"]);
export type StoredJudgement = typeof StoredJudgement.Type;

/** Answers by report id, oldest first. */
export type StoredJudgements = ReadonlyArray<readonly [string, StoredJudgement]>;

/** Where answers outlive the process; the server's implementation is a file under the Z3 home. */
export interface JudgementStore {
  /** Never fails: a store it cannot read starts empty. */
  readonly load: Effect.Effect<StoredJudgements>;
  /** Never fails: a failed write is the store's to log. */
  readonly save: (judged: StoredJudgements) => Effect.Effect<void>;
}

/**
 * Judgements by item id, judged once. `read` is synchronous and cheap: it returns what is known
 * (`undefined` for an item not judged yet, `held` when no model answered) and starts a background
 * look for the items it does not know (or whose held look is old). When looks keep coming back
 * held the model is not there, so judging pauses (see BACKOFF_MS) instead of one call per item.
 */
export const makeJudgements = <V, J>(options: {
  readonly judge: (body: string) => Effect.Effect<V | undefined>;
  /** What is kept of a model's answer. */
  readonly keep: (verdict: V) => J;
  /** Names the judge in its log line. */
  readonly name: string;
  /** Answers from an earlier run, oldest first. */
  readonly initial?: ReadonlyArray<readonly [string, J]>;
  /** Called with every answer kept, after a batch of looks. */
  readonly save?: (judged: ReadonlyArray<readonly [string, J]>) => Effect.Effect<void>;
  readonly now?: () => number;
}) => {
  type Entry = { readonly judgement: J | "held"; readonly at: number };
  const now = options.now ?? Date.now;
  const known = new Map<string, Entry>(
    (options.initial ?? []).map(([id, judgement]) => [id, { judgement, at: 0 }]),
  );
  const pending = new Set<string>();
  const gate = Semaphore.makeUnsafe(PARALLEL);
  const saving = Semaphore.makeUnsafe(1);
  let visible = 0;
  let dirty = false;
  let heldStreak = 0;
  let pauses = 0;
  let pausedUntil = 0;

  const paused = () => now() < pausedUntil;
  const stale = (entry: Entry | undefined) =>
    entry === undefined || (entry.judgement === "held" && now() - entry.at >= HELD_RETRY_MS);

  const remember = (id: string, judgement: J | "held") => {
    known.delete(id);
    known.set(id, { judgement, at: now() });
    if (judgement !== "held") dirty = true;
    for (const key of known.keys()) {
      if (known.size <= Math.max(CACHE_LIMIT, visible)) break;
      known.delete(key);
    }
  };

  // Untraced: it runs once per look, and the model call it follows has its own span.
  const noteVerdict = Effect.fnUntraced(function* (verdict: V | undefined) {
    if (verdict !== undefined) {
      heldStreak = 0;
      pauses = 0;
      return;
    }
    heldStreak += 1;
    if (heldStreak < HELD_STREAK_LIMIT || paused()) return;
    heldStreak = 0;
    pauses += 1;
    const wait = Math.min(BACKOFF_MS * 2 ** (pauses - 1), BACKOFF_CAP_MS);
    pausedUntil = now() + wait;
    yield* Effect.logWarning(`zm ${options.name}: no model answers, pausing judging`, {
      retryInMinutes: Math.round(wait / 60_000),
    });
  });

  const look = (id: string, body: string) =>
    gate
      .withPermits(1)(
        Effect.suspend(() =>
          // Looks queued behind a failing one do not call the model.
          paused()
            ? Effect.succeed<V | undefined>(undefined)
            : options.judge(body).pipe(Effect.tap(noteVerdict)),
        ),
      )
      .pipe(
        Effect.map((verdict): J | "held" =>
          verdict === undefined ? "held" : options.keep(verdict),
        ),
        Effect.tap((judgement) => Effect.sync(() => remember(id, judgement))),
        Effect.ensuring(Effect.sync(() => pending.delete(id))),
        Effect.ignoreCause({ log: true }),
      );

  const flush = saving.withPermits(1)(
    Effect.suspend(() => {
      const save = options.save;
      if (!dirty || save === undefined) return Effect.void;
      dirty = false;
      const judged: Array<readonly [string, J]> = [];
      for (const [id, entry] of known) {
        if (entry.judgement !== "held") judged.push([id, entry.judgement]);
      }
      return save(judged);
    }),
  );

  /** What is known for each item, in order; starts the looks the rest need. */
  const read = (items: ReadonlyArray<{ readonly id: string; readonly body: string }>) => {
    visible = items.length;
    const unknown = paused()
      ? []
      : items.filter((item) => stale(known.get(item.id)) && !pending.has(item.id));
    for (const item of unknown) pending.add(item.id);
    const judgements = items.map((item) => {
      const entry = known.get(item.id);
      if (entry !== undefined) {
        // Most recently seen last, so eviction takes what no read shows.
        known.delete(item.id);
        known.set(item.id, entry);
      }
      return entry?.judgement;
    });
    return {
      judgements,
      start: Effect.forEach(unknown, (item) => look(item.id, item.body), {
        concurrency: "unbounded",
        discard: true,
      }).pipe(Effect.andThen(flush)),
    };
  };
  return { read };
};

/** Reports' "Decision?" readings, kept in the store `save` writes. */
export const makeReportJudgements = (options: {
  readonly judge: (body: string) => Effect.Effect<ReportVerdict>;
  readonly initial?: StoredJudgements;
  readonly save?: (judged: StoredJudgements) => Effect.Effect<void>;
  readonly now?: () => number;
}) =>
  makeJudgements({
    ...options,
    name: "report judge",
    keep: (verdict): StoredJudgement => (verdict.needsDecision ? "decision" : "news"),
  });

export { TURN_JSON_SCHEMA, TurnVerdict, turnInput, turnPrompt } from "./turnJudge.ts";
