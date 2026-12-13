import {
  ago,
  askRow,
  baseAnswers,
  decisionList,
  MACHINES,
  type ZmFixtureScenario,
} from "../scenario.ts";

const ID = "01KFIXTURESTALECOPY0000001";
const question = "Renew the domain for another year?";
const open = askRow({ id: ID, question, created: ago(600) });
const answered = askRow({
  id: ID,
  question,
  created: ago(600),
  status: "answered",
  decision: { decision: "a", answer: "A) Yes, go ahead", time: ago(120), approver: "ivo" },
});

export const staleCopy: ZmFixtureScenario = {
  name: "stale-copy",
  about: "The Mac knows a card was answered; the studio box is behind and still shows it open.",
  machines: [
    {
      machine: MACHINES.mac,
      person: "ivo",
      answers: { ...baseAnswers(), "zm.decisions": decisionList([answered]) },
    },
    {
      machine: MACHINES.studio,
      person: "ivo",
      answers: {
        ...baseAnswers(MACHINES.studio),
        "zm.decisions": decisionList([open], { machine: MACHINES.studio }),
      },
    },
  ],
};
