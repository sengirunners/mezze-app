#!/usr/bin/env node
// An eval script: it runs the same `claude -p` call Z3's automation outcome judge makes.
import * as Schema from "effect/Schema";
import {
  OUTCOME_JSON_SCHEMA,
  OutcomeVerdict,
  outcomePrompt,
} from "../../packages/zm-client/src/automationOutcome.ts";
import { runJudgeEval } from "../zm-shared/claudeJudge.ts";
import { grade } from "../zm-automation-reason/grade.ts";
import { cases } from "./cases.ts";

const decode = Schema.decodeUnknownSync(OutcomeVerdict);

await runJudgeEval({
  name: "zm-automation-outcome",
  cases,
  jsonSchema: OUTCOME_JSON_SCHEMA,
  decode: (structured) => decode(structured),
  prompt: (entry) => outcomePrompt({ title: entry.title, reply: entry.reply }),
  promptSample: outcomePrompt({ title: "", reply: "" }),
  expects: (entry) => entry.outcome,
  grade: (entry, verdict) =>
    verdict.outcome === entry.outcome &&
    grade({ forbidden: entry.forbidden ?? [] }, verdict.reason),
});
