import { baseAnswers, zmFails, type ZmFixtureScenario } from "../scenario.ts";

export const automationsUnreadable: ZmFixtureScenario = {
  name: "automations-unreadable",
  about: "zm could not answer for the automations list.",
  machines: [
    {
      machine: "ivos-mac",
      person: "ivo",
      answers: {
        ...baseAnswers(),
        "zm.automations": zmFails("timed_out", "zm did not answer within 10s"),
      },
    },
  ],
};
