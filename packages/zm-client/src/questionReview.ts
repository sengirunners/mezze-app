import * as Schema from "effect/Schema";

import type { QuestionReviewInput } from "./providerQuestions.ts";
import { QUESTION_REVIEW_RUBRIC } from "./rubrics/questionReview.ts";

export const QuestionReviewVerdict = Schema.Struct({
  verdict: Schema.Literals(["agree", "disagree"]),
  reason: Schema.String,
});
export type QuestionReviewVerdict = typeof QuestionReviewVerdict.Type;

export const QUESTION_REVIEW_JSON_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["agree", "disagree"] },
    reason: { type: "string" },
  },
  required: ["verdict", "reason"],
  additionalProperties: false,
});

export const questionReviewPrompt = ({ question, recommended, context }: QuestionReviewInput) =>
  [
    QUESTION_REVIEW_RUBRIC,
    "",
    context.trim() ? `The thread so far (trimmed):\n${context.trim()}\n` : "",
    `Question: ${question.header ? `${question.header}: ` : ""}${question.question}`,
    "Options:",
    ...question.options.map(
      (option) => `- ${option.label}${option.description ? `: ${option.description}` : ""}`,
    ),
    ...(question.multiSelect ? ["(Several options may be chosen.)"] : []),
    `The agent recommends: ${recommended}`,
    "",
    'Reply with your verdict ("agree" or "disagree") and one plain sentence of reason.',
  ].join("\n");
