import { ago, askRow, baseAnswers, decisionList, type ZmFixtureScenario } from "../scenario.ts";

const FIRST = "01KFIXTURESAMEAS000000001";
const question = "Start one helper to land two small fixes?";

export const sameAs: ZmFixtureScenario = {
  name: "same-as",
  about: "Three agents asked the same question; zm grouped them with same_as.",
  machines: [
    {
      machine: "ivos-mac",
      person: "ivo",
      answers: {
        ...baseAnswers(),
        "zm.decisions": decisionList([
          askRow({ id: FIRST, question, created: ago(90), thread_title: "Fix the sign-in page" }),
          askRow({ question, same_as: FIRST, created: ago(60), thread_title: "Tidy the settings" }),
          askRow({ question, same_as: FIRST, created: ago(20), thread_title: "Small fixes" }),
        ]),
      },
    },
  ],
};
