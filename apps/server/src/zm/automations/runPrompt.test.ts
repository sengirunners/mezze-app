import { assert, describe, it } from "@effect/vitest";

import { asksForDone, readDone, runPrompt } from "./runPrompt.ts";

describe("run prompt", () => {
  it("adds the skills before the prompt and the done conditions after it, or nothing", () => {
    assert.equal(runPrompt("Triage.", { skills: [], done: [] }), "Triage.");
    const text = runPrompt("Triage.", {
      skills: ["sentry-triage", "beads"],
      done: ["Each new issue has a bead", "Nothing was closed"],
    });
    assert.isTrue(
      text.startsWith("Use these skills for this task: sentry-triage, beads.\n\nTriage.\n\n"),
    );
    assert.include(text, "- Each new issue has a bead\n- Nothing was closed\n");
    assert.isTrue(asksForDone(text));
    assert.isFalse(asksForDone("Triage.\nEnd with DONE: yes."));
  });

  it.each([
    ["Filed 3 beads.\nDONE: yes", { done: true }],
    ["Filed 3 beads.\n**DONE: Yes**", { done: true }],
    ["Filed 3 beads.\nDONE: **yes**", { done: true }],
    [
      "DONE: yes\nOn reflection, one more.\nDONE: no (bead for ENG-2 failed)",
      { done: false, reason: "Not done: bead for ENG-2 failed" },
    ],
    ["DONE: no", { done: false, reason: "The run said it was not done." }],
    [
      "Filed 3 beads.",
      { done: false, reason: "The run's last message did not say whether it was done." },
    ],
    [null, { done: false, reason: "The run's last message did not say whether it was done." }],
    [
      "The DONE: yes line comes last.",
      { done: false, reason: "The run's last message did not say whether it was done." },
    ],
  ] as const)("reads %j", (text, expected) => {
    assert.deepEqual(readDone(text), expected);
  });
});
