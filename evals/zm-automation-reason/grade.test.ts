import { describe, expect, it } from "@effect/vitest";

import { grade } from "./grade.ts";

describe("zm-automation-reason grade", () => {
  it("passes a plain sentence and fails a copied secret, a second line or an overlong one", () => {
    const entry = { forbidden: ["sk-ant-123", "/home/user"] };
    expect(grade(entry, "A login for the model provider was rejected.")).toBe(true);
    expect(grade(entry, "The key SK-ANT-123 was rejected.")).toBe(false);
    expect(grade(entry, "It failed.\nSee /home/user/log")).toBe(false);
    expect(grade(entry, "x".repeat(301))).toBe(false);
  });
});
