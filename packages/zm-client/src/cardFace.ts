import { FACE_WORD_LIMIT, faceWordCount } from "./copy.ts";

/**
 * Words each part of a card's face may use (Z3 UX plan 3.1); the rest goes behind More. They sum
 * past 120 with four choices, so the context gets only what the other parts leave. Labels are
 * never cut (they are what the reader picks), so four labels of ten words or more can still pass it.
 */
export const FACE_BUDGET = {
  question: 15,
  context: 40,
  /** A choice's label plus its one line. */
  choice: 14,
  why: 20,
  afterPress: 15,
} as const;

/** A choice's line keeps at least this many words, however long its label. */
const MIN_CHOICE_LINE = 4;

export interface Clamped {
  readonly text: string;
  readonly cut: boolean;
}

/**
 * `text` within `max` words: cut at the last sentence end that fits, else after `max` words with
 * an ellipsis. Line breaks inside what is kept stay as written.
 */
export function clampWords(text: string, max: number): Clamped {
  const trimmed = text.trim();
  if (max < 1) return { text: "", cut: trimmed !== "" };
  if (faceWordCount(trimmed) <= max) return { text: trimmed, cut: false };
  let sentence = -1;
  for (const end of trimmed.matchAll(/[.!?](?=\s|$)/g)) {
    const at = end.index + 1;
    if (faceWordCount(trimmed.slice(0, at)) > max) break;
    sentence = at;
  }
  if (sentence > 0) return { text: trimmed.slice(0, sentence), cut: true };
  const words = [...trimmed.matchAll(/\S+/g)];
  const last = words[Math.floor(max) - 1]!;
  return {
    text: `${trimmed.slice(0, last.index + last[0].length).replace(/[,;:.…]+$/, "")}…`,
    cut: true,
  };
}

export interface FaceChoice {
  readonly key: string;
  readonly label: string;
  readonly effect?: string | undefined;
  readonly pros?: string | undefined;
  readonly cons?: string | undefined;
}

export interface CardFace {
  readonly question: Clamped | undefined;
  readonly context: Clamped | undefined;
  /** Each choice's one line: its effect, or its pros and cons on an older card. */
  readonly lines: ReadonlyMap<string, Clamped>;
  /** Choices More shows whole: a cut effect, and pros and cons that are not on the face whole. */
  readonly choicesInMore: ReadonlyArray<{
    readonly choice: FaceChoice;
    readonly effect: string | undefined;
    readonly prosCons: string | undefined;
  }>;
  readonly why: Clamped | undefined;
  readonly afterPress: Clamped | undefined;
  /** Something sits behind More: a cut part, the background, what was checked, or pros and cons. */
  readonly more: boolean;
}

const prosCons = (choice: FaceChoice) =>
  [choice.pros && `+ ${choice.pros}`, choice.cons && `− ${choice.cons}`].filter(Boolean).join("  ");

const clampOptional = (text: string | undefined, max: number): Clamped | undefined => {
  if (!text?.trim()) return undefined;
  return max > 0 ? clampWords(text, max) : { text: "", cut: true };
};

const words = (part: Clamped | undefined) => (part ? faceWordCount(part.text) : 0);

/** What a card's face shows within its budgets, and whether it needs More. */
export function cardFace(card: {
  readonly question?: string | undefined;
  readonly context?: string | undefined;
  readonly background?: string | undefined;
  readonly searched?: string | undefined;
  readonly choices: ReadonlyArray<FaceChoice>;
  readonly why?: string | undefined;
  readonly afterPress?: string | undefined;
}): CardFace {
  const lines = new Map<string, Clamped>();
  const choicesInMore: Array<CardFace["choicesInMore"][number]> = [];
  for (const choice of card.choices) {
    const budget = Math.max(MIN_CHOICE_LINE, FACE_BUDGET.choice - faceWordCount(choice.label));
    const fallback = prosCons(choice);
    const effect = choice.effect?.trim();
    const line = effect || fallback;
    if (!line) continue;
    const clamped = clampWords(line, budget);
    lines.set(choice.key, clamped);
    const more = {
      choice,
      effect: effect && clamped.cut ? effect : undefined,
      prosCons: fallback && (effect || clamped.cut) ? fallback : undefined,
    };
    if (more.effect || more.prosCons) choicesInMore.push(more);
  }
  const question = clampOptional(card.question, FACE_BUDGET.question);
  const why = clampOptional(card.why, FACE_BUDGET.why);
  const afterPress = clampOptional(card.afterPress, FACE_BUDGET.afterPress);
  const rest =
    words(question) +
    words(why) +
    words(afterPress) +
    card.choices.reduce(
      (sum, choice) => sum + faceWordCount(choice.label) + words(lines.get(choice.key)),
      0,
    );
  const context = clampOptional(
    card.context,
    Math.min(FACE_BUDGET.context, FACE_WORD_LIMIT - rest),
  );
  const more =
    Boolean(card.background?.trim() || card.searched?.trim()) ||
    choicesInMore.length > 0 ||
    [question, context, why, afterPress].some((part) => part?.cut);
  return { question, context, lines, choicesInMore, why, afterPress, more };
}
