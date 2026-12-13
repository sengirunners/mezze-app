/**
 * The model that turns a failed run's error, or a reporting job's own summary, into the one plain
 * sentence a shared run row carries (packages/zm-client/src/automationReason.ts). One `claude -p`
 * call; when no model answers, or its sentence does not fit a row, the row goes without it and
 * never with the raw text.
 */
import {
  REASON_JSON_SCHEMA,
  ReasonVerdict,
  readReason,
  reasonPrompt,
  resultPrompt,
} from "@t3tools/zm-client/automationReason";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ClaudeOneShot from "../claudeOneShot.ts";

/** The Claude model that writes reasons; `off` turns it off (rows go with no reason). */
const MODEL_ENV = "Z3_REASON_JUDGE";
const DEFAULT_MODEL = "haiku";
const decodeVerdict = Schema.decodeUnknownEffect(ReasonVerdict);

export interface ZmReasonJudgeShape {
  /** One sentence, or null when no model answered or its answer does not fit a row. */
  readonly judge: (input: {
    readonly title: string;
    readonly error: string;
  }) => Effect.Effect<string | null>;
  /** The same for a reporting job's own summary of a run that finished or was skipped. */
  readonly describe: (input: {
    readonly title: string;
    readonly status: "succeeded" | "skipped";
    readonly summary: string;
  }) => Effect.Effect<string | null>;
}

/** Absent where judging is off; shared rows then carry no reason and no report result. */
export class ZmReasonJudge extends Context.Service<ZmReasonJudge, ZmReasonJudgeShape>()(
  "t3/zm/automations/reasonJudge/ZmReasonJudge",
) {}

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const configured = Option.getOrUndefined(yield* Config.option(Config.String(MODEL_ENV)));
    const model = configured?.trim() || DEFAULT_MODEL;
    if (model.toLowerCase() === "off") return Layer.empty;
    const oneShot = yield* ClaudeOneShot.make();
    // Untraced: judge and describe are its spans.
    const ask = Effect.fnUntraced(function* (label: string, prompt: string) {
      const answer = yield* ClaudeOneShot.judged(
        oneShot({
          label: `${label} (${model})`,
          model,
          jsonSchema: REASON_JSON_SCHEMA,
          decode: decodeVerdict,
          prompt,
          timeout: "60 seconds",
        }),
      );
      if (answer._tag === "held") {
        yield* Effect.logWarning("zm automation reason judge: held", { reason: answer.reason });
        return null;
      }
      return readReason(answer.value.reason);
    });
    return Layer.succeed(
      ZmReasonJudge,
      ZmReasonJudge.of({
        judge: Effect.fn("ZmReasonJudge.judge")((input) =>
          ask("Automation failure reason", reasonPrompt(input)),
        ),
        describe: Effect.fn("ZmReasonJudge.describe")((input) =>
          ask("Automation report result", resultPrompt(input)),
        ),
      }),
    );
  }),
);
