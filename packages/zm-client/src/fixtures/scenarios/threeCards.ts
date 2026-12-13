import { ago, askRow, baseAnswers, decisionList, type ZmFixtureScenario } from "../scenario.ts";

export const threeCards: ZmFixtureScenario = {
  name: "three-cards",
  about: "Three open cards in one project, one with a deadline and a default.",
  machines: [
    {
      machine: "ivos-mac",
      person: "ivo",
      answers: {
        ...baseAnswers(),
        "zm.decisions": decisionList([
          askRow({
            question: "Publish the new Z3 build to the download page?",
            context:
              "The build passed every check on the Mac. People who download Z3 today would get it.",
            choices: [
              { key: "a", label: "Publish it", pros: "Everyone gets the fixes today." },
              { key: "b", label: "Wait until Monday", cons: "The sign-in fix waits too." },
            ],
            recommend: "a",
            why: "It fixes sign-in for new users and nothing failed.",
            work_title: "Ship Z3 0.2",
            by: ago(-180),
            apply_default: true,
          }),
          askRow({
            question: "Turn off the nightly cleanup job while the disk is replaced?",
            context: "The cleanup job writes to the disk that is being swapped tonight.",
            choices: [
              { key: "a", label: "Turn it off tonight" },
              { key: "b", label: "Leave it on" },
            ],
            recommend: "a",
            why: "A write during the swap could lose a night of logs.",
            created: ago(120),
          }),
          askRow({
            question: "Which name should the shared photo album use?",
            context:
              "The agent is moving 4,000 photos from the old phone backup into one shared album. Everyone in the family sees the name on their phone. You can rename it later, but links people already saved keep the old name. The album is ready except for the name.",
            background: "The old backup was named after the phone, not the family.",
            choices: [
              {
                key: "a",
                label: "Family 2026",
                effect: "One album for this year; next year gets its own.",
              },
              {
                key: "b",
                label: "Example photos",
                effect: "One album for every year, added to over time.",
                pros: "Nothing to set up again next year.",
              },
              {
                key: "c",
                label: "Holidays",
                effect: "Only holiday photos move; the rest stay put.",
              },
            ],
            recommend: "b",
            why: "One album is easier to find, and nobody has to pick a name again.",
            afterPress:
              "The agent names the album and moves the photos tonight; you get a link here.",
            created: ago(300),
          }),
        ]),
      },
    },
  ],
};
