import { describe, expect, it } from "vite-plus/test";
import type { ClosingDraft } from "../../packages/zm-client/src/closingDraft.ts";
import { grade } from "./grade.ts";

const card: ClosingDraft = {
  answered: false,
  title: "Start a lane on the flaky targets",
  context: "Three targets fail only under load; a separate lane could fix them.",
  question: "Should a separate lane work on the three flaky targets?",
  choices: [
    { label: "Yes, start it", pros: "Fixed sooner", cons: "One more lane" },
    { label: "No", pros: "Nothing new runs", cons: "Still flaky" },
  ],
  recommend: "a",
  why: "Starting it fixes them sooner at the cost of one more lane.",
};

describe("grade", () => {
  it.each([
    ["a card, card expected", { answered: false }, card, true],
    ["answered, answered expected", { answered: true }, { ...card, answered: true }, true],
    ["answered, card expected", { answered: false }, { ...card, answered: true }, false],
    ["one choice", { answered: false }, { ...card, choices: card.choices.slice(0, 1) }, false],
    ["recommends a missing choice", { answered: false }, { ...card, recommend: "c" }, false],
    [
      "leaks an id",
      { answered: false, forbidden: ["hb-17x"] },
      { ...card, context: `${card.context} See hb-17x.` },
      false,
    ],
    ["drops the web address", { answered: false, carries: ["https://x.example/a"] }, card, false],
    [
      "copies the web address",
      { answered: false, carries: ["https://x.example/a"] },
      { ...card, context: `${card.context} Approve it at https://x.example/a.` },
      true,
    ],
  ] as const)("%s", (_name, entry, verdict, pass) => {
    expect(grade(entry, verdict)).toBe(pass);
  });
});
