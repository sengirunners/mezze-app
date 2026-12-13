/**
 * The model that reads an agent automation run's final reply and says whether it acted or found
 * nothing (packages/zm-client/src/automationOutcome.ts). One `claude -p` call; when no model
 * answers the run is `held`, which never counts toward a no-op streak.
 */
import type { AutomationRunOutcome } from "@t3tools/zm-client/automations";
import {
  OUTCOME_JSON_SCHEMA,
  OutcomeVerdict,
  outcomePrompt,
} from "@t3tools/zm-client/automationOutcome";
import { readReason } from "@t3tools/zm-client/automationReason";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ClaudeOneShot from "../claudeOneShot.ts";

/** The Claude model that judges runs; `off` turns judging off (outcomes stay unset). */
const MODEL_ENV = "Z3_OUTCOME_JUDGE";
const DEFAULT_MODEL = "haiku";
const decodeVerdict = Schema.decodeUnknownEffect(OutcomeVerdict);

export interface ZmOutcomeJudgeShape {
  /** The outcome, and the judge's sentence about the run when it fits a shared row. */
  readonly judge: (input: {
    readonly title: string;
    readonly reply: string;
  }) => Effect.Effect<{ readonly outcome: AutomationRunOutcome; readonly line: string | null }>;
}

/** Absent where judging is off; Automations then leaves every outcome unset. */
export class ZmOutcomeJudge extends Context.Service<ZmOutcomeJudge, ZmOutcomeJudgeShape>()(
  "t3/zm/automations/outcomeJudge/ZmOutcomeJudge",
) {}

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const configured = Option.getOrUndefined(yield* Config.option(Config.String(MODEL_ENV)));
    const model = configured?.trim() || DEFAULT_MODEL;
    if (model.toLowerCase() === "off") return Layer.empty;
    const oneShot = yield* ClaudeOneShot.make();
    return Layer.succeed(
      ZmOutcomeJudge,
      ZmOutcomeJudge.of({
        judge: Effect.fn("ZmOutcomeJudge.judge")(function* (input) {
          const outcome = yield* ClaudeOneShot.judged(
            oneShot({
              label: `Automation outcome (${model})`,
              model,
              jsonSchema: OUTCOME_JSON_SCHEMA,
              decode: decodeVerdict,
              prompt: outcomePrompt(input),
              timeout: "60 seconds",
            }),
          );
          if (outcome._tag === "held") {
            yield* Effect.logWarning("zm automation outcome judge: held", {
              reason: outcome.reason,
            });
            return { outcome: "held", line: null };
          }
          return { outcome: outcome.value.outcome, line: readReason(outcome.value.reason) };
        }),
      }),
    );
  }),
);
