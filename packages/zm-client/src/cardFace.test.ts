import { describe, expect, it } from "vite-plus/test";

import { cardFace, clampWords } from "./cardFace.ts";
import { faceWordCount } from "./copy.ts";

describe("clampWords", () => {
  it("keeps text within the budget whole", () => {
    expect(clampWords("  Restart the runner now.  ", 5)).toEqual({
      text: "Restart the runner now.",
      cut: false,
    });
  });

  it("cuts at the last sentence end that fits, keeping line breaks", () => {
    expect(clampWords("One two three.\nFour five six. Seven eight nine ten.", 7)).toEqual({
      text: "One two three.\nFour five six.",
      cut: true,
    });
  });

  it("cuts mid-sentence with an ellipsis when no sentence fits", () => {
    expect(clampWords("One two three, four five six seven.", 3)).toEqual({
      text: "One two three…",
      cut: true,
    });
  });

  it("gives nothing for a budget under one word", () => {
    expect(clampWords("Some words here.", 0)).toEqual({ text: "", cut: true });
  });

  it("does not treat a dot inside a word as a sentence end", () => {
    expect(clampWords("See example.com for more words here.", 3).text).toBe("See example.com for…");
  });
});

describe("cardFace", () => {
  const choices = [
    { key: "a", label: "Publish", pros: "users get the fix", cons: "no soak time" },
    { key: "b", label: "Wait", effect: "Nothing ships today." },
  ];

  it("shows the effect over pros and cons, and puts those behind More", () => {
    const face = cardFace({ choices: [{ ...choices[1]!, pros: "safe" }] });
    expect(face.lines.get("b")).toEqual({ text: "Nothing ships today.", cut: false });
    expect(face.choicesInMore).toEqual([
      { choice: { ...choices[1]!, pros: "safe" }, effect: undefined, prosCons: "+ safe" },
    ]);
    expect(face.more).toBe(true);
  });

  it("falls back to pros and cons on an older card, with no More when they fit", () => {
    const face = cardFace({ question: "Publish the release?", choices: [choices[0]!] });
    expect(face.lines.get("a")).toEqual({
      text: "+ users get the fix  − no soak time",
      cut: false,
    });
    expect(face.more).toBe(false);
  });

  it("puts a cut effect behind More whole", () => {
    const effect = "Every photo moves tonight and the old album link stops working for everyone.";
    const face = cardFace({ choices: [{ key: "a", label: "Move them", effect }] });
    expect(face.lines.get("a")?.cut).toBe(true);
    expect(face.choicesInMore[0]?.effect).toBe(effect);
    expect(face.more).toBe(true);
  });

  it("needs More for background, what was checked, or any cut part", () => {
    expect(cardFace({ choices, background: "It broke twice." }).more).toBe(true);
    expect(cardFace({ choices, searched: "The logs." }).more).toBe(true);
    const long = Array.from({ length: 30 }, (_, i) => `w${i}`).join(" ");
    const face = cardFace({ choices, why: long });
    expect([face.why?.cut, face.more]).toEqual([true, true]);
  });

  it("keeps a four-choice card with every part long within 120 words", () => {
    const long = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");
    const card = {
      question: long(30),
      context: long(80),
      why: long(30),
      afterPress: long(30),
      choices: ["a", "b", "c", "d"].map((key) => ({ key, label: "Go", effect: long(30) })),
    };
    const face = cardFace(card);
    const shown = [face.question, face.context, face.why, face.afterPress]
      .map((part) => part?.text ?? "")
      .concat(card.choices.flatMap((choice) => [choice.label, face.lines.get(choice.key)!.text]))
      .join(" ");
    expect(faceWordCount(shown)).toBeLessThanOrEqual(120);
    expect([face.context?.cut, face.more]).toEqual([true, true]);
  });
});
