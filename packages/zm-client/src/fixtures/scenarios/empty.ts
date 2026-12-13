import { baseAnswers, type ZmFixtureScenario } from "../scenario.ts";

export const empty: ZmFixtureScenario = {
  name: "empty",
  about: "Signed in, nothing waiting anywhere.",
  machines: [{ machine: "ivos-mac", person: "ivo", answers: baseAnswers() }],
};
