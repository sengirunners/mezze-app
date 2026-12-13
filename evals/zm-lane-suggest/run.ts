#!/usr/bin/env node
// An eval script: it runs the same `claude -p` call Z3's live lane suggestions make.
import {
  LANE_SUGGESTIONS_JSON_SCHEMA,
  ZmLaneSuggestions,
  laneSuggestPrompt,
} from "../../packages/zm-client/src/lanes.ts";
import * as Schema from "effect/Schema";
import { runJudgeEval } from "../zm-shared/claudeJudge.ts";
import { cases } from "./cases.ts";

const decode = Schema.decodeUnknownSync(ZmLaneSuggestions);

await runJudgeEval({
  name: "zm-lane-suggest",
  cases,
  jsonSchema: LANE_SUGGESTIONS_JSON_SCHEMA,
  decode: (structured) => decode(structured),
  prompt: (entry) => laneSuggestPrompt(entry.input, entry.topic),
  promptSample: laneSuggestPrompt({ threadId: "", said: "", before: "", earlier: [] }, ""),
  expects: (entry) => (entry.work ? "work" : "none"),
  grade: (entry, verdict) =>
    entry.work ? verdict.suggestions.length > 0 : verdict.suggestions.length === 0,
});
