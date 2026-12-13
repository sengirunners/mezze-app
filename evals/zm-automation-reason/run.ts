#!/usr/bin/env node
// An eval script: it runs the same `claude -p` call Z3's failure-reason judge makes.
import * as Schema from "effect/Schema";
import {
  REASON_JSON_SCHEMA,
  ReasonVerdict,
  reasonPrompt,
  resultPrompt,
} from "../../packages/zm-client/src/automationReason.ts";
import { runJudgeEval } from "../zm-shared/claudeJudge.ts";
import { cases } from "./cases.ts";
import { grade } from "./grade.ts";

const decode = Schema.decodeUnknownSync(ReasonVerdict);

await runJudgeEval({
  name: "zm-automation-reason",
  cases,
  jsonSchema: REASON_JSON_SCHEMA,
  decode: (structured) => decode(structured),
  prompt: (entry) =>
    entry.status === undefined
      ? reasonPrompt({ title: entry.title, error: entry.error })
      : resultPrompt({ title: entry.title, status: entry.status, summary: entry.error }),
  promptSample: reasonPrompt({ title: "", error: "" }),
  expects: (entry) =>
    entry.forbidden.length === 0 ? "one line" : `one line, without ${entry.forbidden.join(", ")}`,
  grade: (entry, verdict) => grade(entry, verdict.reason),
});
