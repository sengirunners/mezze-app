import { ZmError } from "./schema.ts";

/** Which fixture scenario (and which of its machines) a dev client serves instead of zm. */
export interface ZmFixtureChoice {
  readonly scenario: string;
  readonly machine: string | null;
}

interface Scenario {
  readonly name: string;
  readonly machines: ReadonlyArray<{ readonly machine: string; readonly answers: object }>;
}
interface FixtureFailure {
  readonly fail: ZmError["reason"];
  readonly message: string;
}
interface RpcShape {
  readonly _tag: string;
  readonly successSchema: unknown;
}

// A write's result is the empty struct (zm-client/rpc.ts `write`); reads always have fields.
const isEmptyStruct = (schema: unknown) =>
  (typeof schema === "object" || typeof schema === "function") &&
  schema !== null &&
  "fields" in schema &&
  typeof schema.fields === "object" &&
  schema.fields !== null &&
  Object.keys(schema.fields).length === 0;

/** The fixture's answer to `tag`, or the ZmError a real zm in that state would give. */
export function fixtureAnswer(
  input: {
    readonly scenarios: ReadonlyArray<Scenario>;
    readonly rpcs: ReadonlyArray<RpcShape>;
    readonly isFailure: (answer: unknown) => answer is FixtureFailure;
  },
  choice: ZmFixtureChoice,
  tag: string,
): { readonly ok: unknown } | { readonly error: ZmError } {
  const fail = (message: string) => ({
    error: new ZmError({ reason: "command_failed", message }),
  });
  const scenario = input.scenarios.find((candidate) => candidate.name === choice.scenario);
  if (scenario === undefined) return fail(`no zm fixture named "${choice.scenario}"`);
  const machine =
    choice.machine === null
      ? scenario.machines[0]
      : scenario.machines.find((candidate) => candidate.machine === choice.machine);
  if (machine === undefined) {
    return fail(`zm fixture "${scenario.name}" has no machine "${choice.machine}"`);
  }
  const answer = (machine.answers as Readonly<Record<string, unknown>>)[tag];
  if (input.isFailure(answer)) {
    return { error: new ZmError({ reason: answer.fail, message: answer.message }) };
  }
  if (answer !== undefined) return { ok: answer };
  // A write with nothing to say succeeds; a read the scenario left out fails, so a gap shows.
  if (isEmptyStruct(input.rpcs.find((rpc) => rpc._tag === tag)?.successSchema)) return { ok: {} };
  return fail(`zm fixture "${scenario.name}" has no answer for ${tag}`);
}
