#!/usr/bin/env node
// An eval script: it runs the same `claude -p` call Z3's report judge makes.
import * as Schema from "effect/Schema";
import {
  DECISION_JSON_SCHEMA,
  DecisionVerdict,
  decisionPrompt,
} from "../../packages/zm-client/src/reportJudge.ts";
import { runJudgeEval } from "../zm-shared/claudeJudge.ts";
import { cases } from "./cases.ts";

const decode = Schema.decodeUnknownSync(DecisionVerdict);

await runJudgeEval({
  name: "zm-decision-line",
  cases,
  jsonSchema: DECISION_JSON_SCHEMA,
  decode: (structured) => decode(structured),
  prompt: (entry) => decisionPrompt(entry.body),
  promptSample: decisionPrompt(""),
  expects: (entry) => (entry.needsDecision ? "decision" : "news"),
  grade: (entry, verdict) => verdict.needsDecision === entry.needsDecision,
});
