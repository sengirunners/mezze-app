import { ago, askRow, baseAnswers, decisionList, type ZmFixtureScenario } from "../scenario.ts";

const rows = Array.from({ length: 40 }, (_, index) =>
  askRow({
    project: ["zm", "z3", "sengi"][index % 3]!,
    question: `Keep the reminder for chore ${index + 1}?`,
    created: ago(10 + index * 30),
  }),
);

export const truncated: ZmFixtureScenario = {
  name: "truncated",
  about: "A long list zm cut short: the count can only say 'at least'.",
  machines: [
    {
      machine: "ivos-mac",
      person: "ivo",
      answers: { ...baseAnswers(), "zm.decisions": decisionList(rows, { skipped: true }) },
    },
  ],
};
