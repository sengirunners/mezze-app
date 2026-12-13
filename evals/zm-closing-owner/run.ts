#!/usr/bin/env node
// An eval script: it runs the same `claude -p` call Z3 makes to judge a drafted closing card.
import * as Schema from "effect/Schema";
import {
  CLOSING_OWNER_JSON_SCHEMA,
  ClosingOwnerVerdict,
  closingOwnerPrompt,
} from "../../packages/zm-client/src/closingOwner.ts";
import { runJudgeEval } from "../zm-shared/claudeJudge.ts";
import { cases } from "./cases.ts";
import { describeExpect, grade } from "./grade.ts";

const decode = Schema.decodeUnknownSync(ClosingOwnerVerdict);

await runJudgeEval({
  name: "zm-closing-owner",
  cases,
  jsonSchema: CLOSING_OWNER_JSON_SCHEMA,
  decode: (structured) => decode(structured),
  prompt: (entry) => closingOwnerPrompt(entry.input),
  promptSample: closingOwnerPrompt({
    title: "",
    question: "",
    agentText: "",
    later: "",
    card: { question: "", choices: [], recommend: "" },
    similar: [],
  }),
  expects: (entry) => describeExpect(entry.expect),
  grade: (entry, verdict) => grade({ expect: entry.expect, similar: entry.input.similar }, verdict),
  defaultSamples: 5,
});
