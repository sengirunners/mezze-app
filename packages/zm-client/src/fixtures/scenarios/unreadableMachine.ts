import {
  askRow,
  baseAnswers,
  decisionList,
  MACHINES,
  zmFails,
  type ZmFixtureScenario,
} from "../scenario.ts";

export const unreadableMachine: ZmFixtureScenario = {
  name: "unreadable-machine",
  about: "The Mac reads fine; the studio box cannot be read at all.",
  machines: [
    {
      machine: MACHINES.mac,
      person: "ivo",
      answers: {
        ...baseAnswers(),
        "zm.decisions": decisionList([askRow({ question: "Archive last year's receipts?" })]),
      },
    },
    {
      machine: MACHINES.studio,
      person: "ivo",
      answers: {
        ...baseAnswers(MACHINES.studio),
        "zm.decisions": zmFails("timed_out", "zm did not answer within 10s"),
        "zm.projects": zmFails("timed_out", "zm did not answer within 10s"),
      },
    },
  ],
};
