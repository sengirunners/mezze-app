/**
 * The two reviewers that argue against a provider question's recommended option before Z3
 * answers it alone (docs/zm/questions.md). Each is one `claude -p` call (claudeOneShot.ts).
 */
import type { QuestionReviewer, QuestionReviewInput } from "@t3tools/zm-client/providerQuestions";
import {
  QUESTION_REVIEW_JSON_SCHEMA,
  QuestionReviewVerdict,
  questionReviewPrompt,
} from "@t3tools/zm-client/questionReview";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ClaudeOneShot from "./claudeOneShot.ts";

/** Comma-separated Claude models, one reviewer each; `off` turns reviewing off. */
const REVIEWERS_ENV = "Z3_QUESTION_REVIEWERS";
// Two models, so the reviews are not one model's opinion twice; Haiku keeps the cost low.
const DEFAULT_MODELS = ["haiku", "sonnet"];

const reviewerModels = (value: string | undefined): ReadonlyArray<string> => {
  if (value === undefined) return DEFAULT_MODELS;
  if (value.trim().toLowerCase() === "off") return [];
  return value
    .split(",")
    .map((model) => model.trim())
    .filter((model) => model.length > 0);
};

const decodeVerdict = Schema.decodeUnknownEffect(QuestionReviewVerdict);

export const make = Effect.fn("zm.questionReviewers.make")(function* () {
  const oneShot = yield* ClaudeOneShot.make();

  const review = (model: string) =>
    Effect.fn("zm.questionReviewers.review")(function* (input: QuestionReviewInput) {
      const verdict = yield* oneShot({
        label: `Question review (${model})`,
        model,
        jsonSchema: QUESTION_REVIEW_JSON_SCHEMA,
        decode: decodeVerdict,
        prompt: questionReviewPrompt(input),
      });
      return { agree: verdict.verdict === "agree", reason: verdict.reason };
    });

  const configured = yield* Config.option(Config.String(REVIEWERS_ENV));
  return reviewerModels(Option.getOrUndefined(configured)).map((model): QuestionReviewer => ({
    name: model,
    review: review(model),
  }));
});
