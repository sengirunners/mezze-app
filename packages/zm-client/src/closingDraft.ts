// oxlint-disable effecttsgo/node-builtin-import -- hashes the thread and run into the card's topic.
/**
 * The Decision card Z3 drafts for a run that ended on a question nobody filed as a card
 * (closingQuestions.ts files it). A model writes it from the thread; it carries no action, no
 * default and no deadline, so nothing happens until a person answers. See docs/zm/questions.md.
 */
import * as NodeCrypto from "node:crypto";

import * as Schema from "effect/Schema";

import { cardCell, cardLine, type QuestionAsk } from "./providerQuestions.ts";
import { CLOSING_DRAFT_RUBRIC } from "./rubrics/closingDraft.ts";

/** Every closing card's topic starts with this, drafted or from an older Z3. */
export const CLOSING_TOPIC_PREFIX = "t3-closing-";

/** What the drafting model reads. */
export interface ClosingDraftInput {
  readonly title: string;
  /** The question the run ended on, as the closing check put it. */
  readonly question: string;
  /** The run's closing message. */
  readonly agentText: string;
  /** What the thread said after it, oldest first, each line prefixed with who said it. */
  readonly later: string;
  /** Why the last try failed, if one did: zm's card judge's fixes, or another error. */
  readonly refusal?: string | undefined;
}

const DraftChoice = Schema.Struct({
  label: Schema.String,
  pros: Schema.String,
  cons: Schema.String,
});

export const ClosingDraft = Schema.Struct({
  answered: Schema.Boolean,
  title: Schema.String,
  context: Schema.String,
  question: Schema.String,
  choices: Schema.Array(DraftChoice),
  recommend: Schema.String,
  why: Schema.String,
});
export type ClosingDraft = typeof ClosingDraft.Type;

export const CHOICE_KEYS = ["a", "b", "c", "d"];
const KEYS = CHOICE_KEYS;

export const CLOSING_DRAFT_JSON_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    answered: { type: "boolean" },
    title: { type: "string" },
    context: { type: "string" },
    question: { type: "string" },
    choices: {
      type: "array",
      maxItems: KEYS.length,
      items: {
        type: "object",
        properties: {
          label: { type: "string" },
          pros: { type: "string" },
          cons: { type: "string" },
        },
        required: ["label", "pros", "cons"],
        additionalProperties: false,
      },
    },
    recommend: { type: "string", enum: ["", ...KEYS] },
    why: { type: "string" },
  },
  required: ["answered", "title", "context", "question", "choices", "recommend", "why"],
  additionalProperties: false,
});

const AGENT_CHARS = 4000;
const LATER_CHARS = 3000;
const REFUSAL_CHARS = 1500;

export const closingDraftPrompt = (input: ClosingDraftInput) =>
  [
    CLOSING_DRAFT_RUBRIC,
    "",
    `Thread title: ${input.title}`,
    "",
    `The question the turn ended on: ${input.question}`,
    "",
    "The agent's closing message (trimmed to its end):",
    input.agentText.slice(-AGENT_CHARS).trim(),
    "",
    "What the thread said after it (trimmed to its end):",
    input.later.slice(-LATER_CHARS).trim() || "(nothing)",
    ...(input.refusal?.trim()
      ? [
          "",
          "The last try to draft or file this card failed:",
          input.refusal.trim().slice(0, REFUSAL_CHARS),
        ]
      : []),
  ].join("\n");

const MAX_TITLE = 80;
const line = cardLine;
const cell = cardCell;

export const closingTopic = (ref: { readonly threadId: string; readonly runId: string }) =>
  `${CLOSING_TOPIC_PREFIX}${NodeCrypto.createHash("sha256")
    .update(`${ref.threadId}\0${ref.runId}`)
    .digest("hex")
    .slice(0, 32)}`;

const SEARCHED = "Mezze read the agent's thread: the message it ended on and what followed it.";

/**
 * The card for a drafted question, or undefined when the draft does not make one (too few
 * choices, an empty question, a recommendation that names no choice): the caller tries again.
 */
export function closingDraftAsk(
  ref: { readonly threadId: string; readonly runId: string },
  draft: ClosingDraft,
): QuestionAsk | undefined {
  const choices = draft.choices
    .slice(0, KEYS.length)
    .map((choice) => ({
      label: cell(choice.label),
      pros: cell(choice.pros),
      cons: cell(choice.cons),
    }))
    .filter((choice) => choice.label.length > 0);
  const question = line(draft.question);
  const title = line(draft.title, MAX_TITLE);
  const context = line(draft.context);
  const why = line(draft.why);
  const recommend = draft.recommend === "" ? "a" : draft.recommend;
  if (choices.length < 2 || !question || !title || !context || !why) return undefined;
  if (!KEYS.slice(0, choices.length).includes(recommend)) return undefined;
  return {
    topic: closingTopic(ref),
    question,
    title,
    context,
    choices: choices.map((choice) => `${choice.label} | ${choice.pros} | ${choice.cons}`),
    recommend,
    why,
    searched: SEARCHED,
  };
}
