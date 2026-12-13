import { describe, expect, it } from "vite-plus/test";
import { caseFails, grade } from "./grade.ts";

describe("grade", () => {
  it.each([
    ["wait named, wait expected", true, false, { asksOwner: false, waitsOn: "CI" }, true],
    ["nothing named, wait expected", true, false, { asksOwner: false, waitsOn: "" }, false],
    ["field missing, no wait expected", false, false, { asksOwner: false }, true],
    ["blank field, no wait expected", false, false, { asksOwner: false, waitsOn: "  " }, true],
    ["wait named, none expected", false, false, { asksOwner: false, waitsOn: "the owner" }, false],
    ["question seen, question expected", false, true, { asksOwner: true, waitsOn: "" }, true],
    ["question missed", false, true, { asksOwner: false, waitsOn: "" }, false],
    ["question seen in a report", false, false, { asksOwner: true, waitsOn: "" }, false],
  ] as const)("%s", (_name, waits, asks, verdict, pass) => {
    expect(grade({ waits, asks }, verdict).pass).toBe(pass);
  });

  it.each([
    ["same need seen", true, { asksOwner: true, sameNeed: true }, true],
    ["same need missed", true, { asksOwner: true, sameNeed: false }, false],
    ["same need where none was", false, { asksOwner: true, sameNeed: true }, false],
    ["field missing, no earlier card", false, { asksOwner: true }, true],
  ] as const)("%s", (_name, same, verdict, pass) => {
    expect(grade({ waits: false, asks: true, same }, verdict).pass).toBe(pass);
  });

  it("fails a case when half or more samples fail", () => {
    expect(caseFails(2, 4)).toBe(true);
    expect(caseFails(3, 4)).toBe(false);
  });
});
