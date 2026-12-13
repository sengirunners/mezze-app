import { askRow, baseAnswers, decisionList, zmFails, type ZmFixtureScenario } from "../scenario.ts";

// Signed out of zm on this Mac; pressing a choice signs in, and by then the card has changed, so
// zm refuses the held answer (UX plan 3.3).
export const changedDuringSignIn: ZmFixtureScenario = {
  name: "changed-during-sign-in",
  about: "Not signed in; the card changes while the owner signs in, so the held answer is refused.",
  machines: [
    {
      machine: "ivos-mac",
      person: "ivo",
      answers: {
        ...baseAnswers(),
        "zm.approver": { state: "unpaired" },
        "zm.owner": {
          projects: [{ project: "zm", decides: null, github: null }],
          localGithub: "ivo-example",
        },
        "zm.decisions": decisionList([
          askRow({
            question: "Delete the old test accounts?",
            context: "Twelve accounts nobody has used since March.",
            recommend: "a",
            card_sha256: "b".repeat(64),
          }),
        ]),
        "zm.decide": zmFails(
          "command_failed",
          "conflict: card_sha256 does not match the ask's current card",
        ),
      },
    },
  ],
};
