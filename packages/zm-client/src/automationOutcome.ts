import * as Schema from "effect/Schema";

import { OUTCOME_RUBRIC } from "./rubrics/automationOutcome.ts";

// Whether an automation run did anything is a model's reading of its final reply, never a pattern
// match. The server judges each agent run once; a failed call is `held`.

export const OutcomeVerdict = Schema.Struct({
  outcome: Schema.Literals(["acted", "noop"]),
  reason: Schema.String,
});
export type OutcomeVerdict = typeof OutcomeVerdict.Type;

export const OUTCOME_JSON_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    outcome: { type: "string", enum: ["acted", "noop"] },
    reason: { type: "string" },
  },
  required: ["outcome", "reason"],
  additionalProperties: false,
});

const REPLY_CHARS = 2000;

/** The reply goes in a data block; a closing tag inside it cannot end the block early. */
export const outcomePrompt = (input: { readonly title: string; readonly reply: string }) =>
  [
    OUTCOME_RUBRIC,
    "",
    `The job: ${input.title.replace(/\s+/g, " ").trim().slice(0, 200)}`,
    "<reply>",
    input.reply
      .trim()
      .slice(0, REPLY_CHARS)
      .replace(/<(\/?)reply>/gi, "<$1 reply>"),
    "</reply>",
  ].join("\n");
