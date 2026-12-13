#!/usr/bin/env node
// An eval script: it runs the same `claude -p` call Z3 makes to draft a closing question's card.
import * as Schema from "effect/Schema";
import {
  CLOSING_DRAFT_JSON_SCHEMA,
  ClosingDraft,
  closingDraftPrompt,
} from "../../packages/zm-client/src/closingDraft.ts";
import { runJudgeEval } from "../zm-shared/claudeJudge.ts";
import { cases } from "./cases.ts";
import { grade } from "./grade.ts";

const decode = Schema.decodeUnknownSync(ClosingDraft);

await runJudgeEval({
  name: "zm-closing-draft",
  cases,
  jsonSchema: CLOSING_DRAFT_JSON_SCHEMA,
  decode: (structured) => decode(structured),
  prompt: (entry) => closingDraftPrompt(entry.input),
  promptSample: closingDraftPrompt({ title: "", question: "", agentText: "", later: "" }),
  expects: (entry) => (entry.answered ? "answered" : "card"),
  grade: (entry, verdict) => grade(entry, verdict),
  defaultSamples: 5,
});
