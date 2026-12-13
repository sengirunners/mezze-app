import { assert, describe, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { bannedTermsIn, FACE_WORD_LIMIT, faceWordCount } from "../copy.ts";
import { ZM_WS_RPCS } from "../rpc.ts";
import { ZmDecisionList, ZmErrorReason } from "../schema.ts";
import { isZmFixtureFailure, ZM_FIXTURE_SCENARIOS } from "./index.ts";

const isReason = Schema.is(ZmErrorReason);
const decodeDecisions = Schema.decodeUnknownSync(ZmDecisionList);
const decoders = new Map(
  ZM_WS_RPCS.map((rpc) => [
    rpc._tag as string,
    Schema.decodeUnknownSync(rpc.successSchema as Schema.Codec<unknown, unknown>),
  ]),
);

describe("zm fixture scenarios", () => {
  it("have unique kebab-case names", () => {
    const names = ZM_FIXTURE_SCENARIOS.map((scenario) => scenario.name);
    assert.deepStrictEqual(new Set(names).size, names.length);
    for (const name of names) assert.match(name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  // The harness hands these to the app undecoded, so each must already be what decoding yields.
  it.each(ZM_FIXTURE_SCENARIOS)("$name: every answer is what its RPC returns", (scenario) => {
    for (const { machine, answers } of scenario.machines) {
      for (const [tag, answer] of Object.entries(answers)) {
        if (isZmFixtureFailure(answer)) {
          assert.isTrue(isReason(answer.fail), `${machine} ${tag}`);
          continue;
        }
        const decode = decoders.get(tag);
        assert.isDefined(decode, `${machine}: ${tag} is not a zm RPC`);
        decode!(answer);
      }
    }
  });

  it.each(ZM_FIXTURE_SCENARIOS)("$name: card faces are plain and fit", (scenario) => {
    for (const { answers } of scenario.machines) {
      const list = answers["zm.decisions"];
      if (list === undefined || isZmFixtureFailure(list)) continue;
      for (const row of decodeDecisions(list).decisions) {
        const card = row.ask?.card;
        if (card === undefined) continue;
        const face = [
          card.title,
          card.question,
          card.context,
          ...card.choices.flatMap((choice) => [choice.label, choice.pros, choice.cons]),
          card.why,
        ]
          .filter((part) => part !== undefined)
          .join("\n");
        assert.deepStrictEqual(bannedTermsIn(face), [], `${row.ask?.id}: ${face}`);
        assert.isAtMost(faceWordCount(face), FACE_WORD_LIMIT, row.ask?.id);
      }
    }
  });
});
