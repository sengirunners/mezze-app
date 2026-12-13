import {
  askRow,
  baseAnswers,
  decisionList,
  MACHINES,
  type ZmFixtureScenario,
} from "../scenario.ts";

const forIvo = askRow({ question: "Approve the new logo for the app?", owner: "ivo" });
const forBea = askRow({
  project: "sengi",
  question: "Sign the new supplier contract?",
  owner: "bea",
});
const forAnyone = askRow({
  project: "sengi",
  question: "Move the team call to Thursday?",
  owner: "owners",
});

export const twoOwners: ZmFixtureScenario = {
  name: "two-owners",
  about: "Ivo's Mac and Bea's Mac: one card for each of them and one for either.",
  machines: [
    {
      machine: MACHINES.mac,
      person: "ivo",
      answers: {
        ...baseAnswers(),
        "zm.decisions": decisionList([forIvo, forBea, forAnyone]),
      },
    },
    {
      machine: MACHINES.beasmac,
      person: "bea",
      answers: {
        ...baseAnswers(MACHINES.beasmac),
        "zm.decisions": decisionList([forBea, forAnyone], {
          person: "bea",
          machine: MACHINES.beasmac,
        }),
      },
    },
  ],
};
