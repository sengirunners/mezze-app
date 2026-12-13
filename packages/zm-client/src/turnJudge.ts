import * as Schema from "effect/Schema";

import { TURN_RUBRIC } from "./rubrics/turnLine.ts";
import type { ZmAsk } from "./schema.ts";

// Whose turn an approved, not done ask is, as a model reads its card (no
// pattern matching for meaning). The server judges each such ask once (zm-client server.ts) and
// clients read the answer off its Decisions entry; when no model answers, the card says neither.

export const TurnVerdict = Schema.Struct({
  yourTurn: Schema.Boolean,
  step: Schema.String,
});
export type TurnVerdict = typeof TurnVerdict.Type;

export const TURN_JSON_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    yourTurn: { type: "boolean" },
    step: { type: "string" },
  },
  required: ["yourTurn", "step"],
  additionalProperties: false,
});

const ASK_CHARS = 6000;
// The answer chosen and zm's words come after the context, so a long context is cut first.
const CONTEXT_CHARS = 3000;

/** What the judge reads of an ask: its card or body, the chosen answer and zm's words on it. */
export function turnInput(ask: ZmAsk): string {
  const card = ask.card;
  const chosen = ask.decision;
  const label = card?.choices.find((choice) => choice.key === chosen?.decision)?.label;
  const answer =
    chosen?.answer ?? (label ? `${chosen?.decision.toUpperCase()}) ${label}` : undefined);
  return [
    card ? `Question: ${card.question}` : ask.body,
    card?.context && `Context: ${card.context.slice(0, CONTEXT_CHARS)}`,
    card?.choices.length
      ? `Choices:\n${card.choices.map((choice) => `${choice.key.toUpperCase()}) ${choice.label}`).join("\n")}`
      : undefined,
    answer && `The person chose: ${answer}${chosen?.text ? ` (note: ${chosen.text})` : ""}`,
    ask.action_text && `zm: ${ask.action_text}`,
    ask.action_state_text && `zm now: ${ask.action_state_text}`,
  ]
    .filter((part): part is string => Boolean(part))
    .join("\n\n");
}

/** The ask goes in a data block; a closing tag inside it cannot end the block early. */
export const turnPrompt = (input: string) =>
  [
    TURN_RUBRIC,
    "",
    "<ask>",
    input
      .trim()
      .slice(0, ASK_CHARS)
      .replace(/<(\/?)ask>/gi, "<$1 ask>"),
    "</ask>",
  ].join("\n");
