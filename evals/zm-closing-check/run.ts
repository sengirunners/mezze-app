#!/usr/bin/env node
// An eval script: it runs the same `claude -p` call Z3's closing-question check makes.
import * as Schema from "effect/Schema";
import {
  CLOSING_VERDICT_JSON_SCHEMA,
  ClosingVerdict,
  closingPrompt,
} from "../../packages/zm-client/src/closingQuestions.ts";
import { runJudgeEval } from "../zm-shared/claudeJudge.ts";
import { cases } from "./cases.ts";
import { grade } from "./grade.ts";

const decode = Schema.decodeUnknownSync(ClosingVerdict);

// `--draft` runs the other closing judge, the card drafter (zm-closing-draft), from this entry.
const draftAt = process.argv.indexOf("--draft");
if (draftAt !== -1) {
  process.argv.splice(draftAt, 1);
  await import("../zm-closing-draft/run.ts");
} else {
  await runCheck();
}

async function runCheck() {
  await runJudgeEval({
    name: "zm-closing-check",
    cases,
    jsonSchema: CLOSING_VERDICT_JSON_SCHEMA,
    decode: (structured) => decode(structured),
    prompt: (entry) => closingPrompt(entry.input),
    promptSample: closingPrompt({ title: "", userText: "", agentText: "" }),
    expects: (entry) =>
      `${entry.asks ? "asks" : "no ask"}, ${entry.waits ? "wait" : "no wait"}${entry.same ? ", same need" : ""}`,
    grade: (entry, verdict) => grade(entry, verdict).pass,
    defaultSamples: 5,
  });
}
