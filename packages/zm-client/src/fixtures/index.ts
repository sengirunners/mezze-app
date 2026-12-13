// Fake zm answers for screenshots and browser tests (apps/web/src/zm/harness/README.md).
// Add a scenario: write scenarios/<name>.ts and export it from scenarios/index.ts.
import type { ZmFixtureScenario } from "./scenario.ts";
import * as scenarios from "./scenarios/index.ts";

export const ZM_FIXTURE_SCENARIOS: ReadonlyArray<ZmFixtureScenario> = Object.values(scenarios);

export const zmFixtureScenario = (name: string) =>
  ZM_FIXTURE_SCENARIOS.find((scenario) => scenario.name === name);

export {
  FIXTURE_NOW,
  isZmFixtureFailure,
  type ZmFixtureAnswers,
  type ZmFixtureFailure,
  type ZmFixtureScenario,
  type ZmMethod,
} from "./scenario.ts";
