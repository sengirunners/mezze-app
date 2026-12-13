import {
  ago,
  askRow,
  baseAnswers,
  decisionList,
  MACHINES,
  workRow,
  type ZmFixtureScenario,
} from "../scenario.ts";

const QUESTIONS: ReadonlyArray<readonly [project: string, question: string]> = [
  ["zm", "Send the weekly summary to the whole team?"],
  ["zm", "Retire the old mail address?"],
  ["zm", "Keep the reminder at 9 am or move it to noon?"],
  ["z3", "Publish the new Z3 build?"],
  ["z3", "Turn on the new sidebar for everyone?"],
  ["z3", "Drop support for the oldest Mac version?"],
  ["sengi", "Raise the monthly spending cap to $40?"],
  ["sengi", "Email the three customers about the outage?"],
  ["sengi", "Restart the reports page?"],
];

const mac = [
  ...QUESTIONS.map(([project, question], index) =>
    askRow({ project, question, created: ago(15 + index * 25) }),
  ),
  workRow({ id: "zm-k2ut", title: "Pick the font for the printed cards", project: "zm" }),
];

// The studio box adds its own project's cards; the primary never sees them.
const studio = [
  askRow({ project: "garden", question: "Water the back beds twice this week?", created: ago(40) }),
  askRow({ project: "garden", question: "Order more drip line?", created: ago(400) }),
];

export const busy: ZmFixtureScenario = {
  name: "busy",
  about: "Twelve cards across three projects on two machines, one of them a work item.",
  machines: [
    {
      machine: MACHINES.mac,
      person: "ivo",
      answers: { ...baseAnswers(), "zm.decisions": decisionList(mac) },
    },
    {
      machine: MACHINES.studio,
      person: "ivo",
      answers: {
        ...baseAnswers(MACHINES.studio),
        "zm.decisions": decisionList(studio, { machine: MACHINES.studio }),
      },
    },
  ],
};
