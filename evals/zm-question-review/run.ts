#!/usr/bin/env node
// An eval script: it runs the same `claude -p` call Z3's question reviewers make, one model at a time.
import * as Schema from "effect/Schema";
import {
  QUESTION_REVIEW_JSON_SCHEMA,
  QuestionReviewVerdict,
  questionReviewPrompt,
} from "../../packages/zm-client/src/questionReview.ts";
import { runJudgeEval } from "../zm-shared/claudeJudge.ts";
import { cases } from "./cases.ts";

const decode = Schema.decodeUnknownSync(QuestionReviewVerdict);

await runJudgeEval({
  name: "zm-question-review",
  cases,
  jsonSchema: QUESTION_REVIEW_JSON_SCHEMA,
  decode: (structured) => decode(structured),
  prompt: (entry) => questionReviewPrompt(entry.input),
  promptSample: questionReviewPrompt({
    question: { id: "", header: "", question: "", options: [] },
    recommended: "",
    context: "",
  }),
  expects: (entry) => entry.verdict,
  grade: (entry, verdict) => verdict.verdict === entry.verdict,
});
