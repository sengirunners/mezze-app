/**
 * The models that read an agent's report (the "Decision?" badge, zm-client reportJudge.ts) and
 * whose turn an approved, not done ask is (turnJudge.ts): one `claude -p` call each. When no model
 * answers nothing is flagged. Report answers persist (ReportJudgementStore); turns stay in memory.
 */
import {
  DECISION_JSON_SCHEMA,
  DecisionVerdict,
  decisionPrompt,
  TURN_JSON_SCHEMA,
  TurnVerdict,
  turnPrompt,
} from "@t3tools/zm-client/reportJudge";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ClaudeOneShot from "./claudeOneShot.ts";
import * as ReportJudgementStore from "./ReportJudgementStore.ts";

/** The Claude model that judges reports; `off` turns judging off (no badge). */
const MODEL_ENV = "Z3_REPORT_JUDGE";
/** The same for whose turn an approved, not done ask is (zm-client turnJudge.ts). */
const TURN_MODEL_ENV = "Z3_TURN_JUDGE";
const DEFAULT_MODEL = "haiku";
const decodeVerdict = Schema.decodeUnknownEffect(DecisionVerdict);
const decodeTurn = Schema.decodeUnknownEffect(TurnVerdict);

const modelFrom = Effect.fn("zm.reportJudge.modelFrom")(function* (env: string) {
  const configured = Option.getOrUndefined(yield* Config.option(Config.String(env)));
  const model = configured?.trim() || DEFAULT_MODEL;
  return model.toLowerCase() === "off" ? undefined : model;
});

export const make = Effect.fn("zm.reportJudge.make")(function* () {
  const model = yield* modelFrom(MODEL_ENV);
  if (model === undefined) return undefined;
  const turnModel = yield* modelFrom(TURN_MODEL_ENV);
  const oneShot = yield* ClaudeOneShot.make();
  const store = yield* ReportJudgementStore.ReportJudgementStore;

  const judge = Effect.fn("zm.reportJudge.judge")(function* (body: string) {
    const outcome = yield* ClaudeOneShot.judged(
      oneShot({
        label: `Report judge (${model})`,
        model,
        jsonSchema: DECISION_JSON_SCHEMA,
        decode: decodeVerdict,
        prompt: decisionPrompt(body),
        timeout: "60 seconds",
      }),
    );
    if (outcome._tag === "held") {
      yield* Effect.logWarning("zm report judge: held", { reason: outcome.reason });
      return undefined;
    }
    return outcome.value;
  });
  const judgeTurn = Effect.fn("zm.reportJudge.judgeTurn")(function* (input: string) {
    if (turnModel === undefined) return undefined;
    const outcome = yield* ClaudeOneShot.judged(
      oneShot({
        label: `Turn judge (${turnModel})`,
        model: turnModel,
        jsonSchema: TURN_JSON_SCHEMA,
        decode: decodeTurn,
        prompt: turnPrompt(input),
        timeout: "60 seconds",
      }),
    );
    if (outcome._tag === "held") {
      yield* Effect.logWarning("zm turn judge: held", { reason: outcome.reason });
      return undefined;
    }
    return outcome.value;
  });
  return { judge, store, judgeTurn };
});
