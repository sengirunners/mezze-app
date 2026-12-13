#!/usr/bin/env node
// An eval script: it runs the same `claude -p` call Z3's turn judge makes.
import * as Schema from "effect/Schema";
import {
  TURN_JSON_SCHEMA,
  TurnVerdict,
  turnInput,
  turnPrompt,
} from "../../packages/zm-client/src/turnJudge.ts";
import { runJudgeEval } from "../zm-shared/claudeJudge.ts";
import { cases } from "./cases.ts";

const decode = Schema.decodeUnknownSync(TurnVerdict);

await runJudgeEval({
  name: "zm-turn-line",
  cases,
  jsonSchema: TURN_JSON_SCHEMA,
  decode: (structured) => decode(structured),
  prompt: (entry) => turnPrompt(turnInput(entry.ask)),
  promptSample: turnPrompt(""),
  expects: (entry) => (entry.yourTurn ? "your turn" : "nothing for you"),
  grade: (entry, verdict) => verdict.yourTurn === entry.yourTurn,
});
