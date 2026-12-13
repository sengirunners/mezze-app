import { describe, expect, it } from "@effect/vitest";

import { bannedTermsIn } from "./copy.ts";
import { zmAnswerFailure, zmFailure } from "./plainErrors.ts";

describe("zmFailure", () => {
  it("says Mezze only for failures the zm handler raised, and keeps zm's words for Details", () => {
    const missing = { _tag: "ZmError", reason: "not_installed", message: "spawn zm ENOENT" };
    const down = { _tag: "ZmError", reason: "command_failed", message: "Error: socket closed" };
    expect(zmFailure(new Error("Unknown method zm.agents"))).toEqual({ kind: "not-z3" });
    expect(zmFailure(missing)).toEqual({
      kind: "plain",
      sentence: "Mezze on your Mac can't find zm.",
      detail: "spawn zm ENOENT",
    });
    expect(zmFailure(down)).toEqual({
      kind: "plain",
      sentence: "Mezze couldn't reach zm just now.",
      detail: "Error: socket closed",
    });
  });

  it("puts no banned word or raw error on the face", () => {
    const faces = [
      zmFailure({ _tag: "ZmError", reason: "not_installed", message: "spawn zm ENOENT" }),
      zmFailure({ _tag: "ZmError", reason: "command_failed", message: "Error: boom" }),
    ].flatMap((failure) => (failure.kind === "plain" ? [failure.sentence] : []));
    faces.push(zmAnswerFailure(new Error("ECONNREFUSED")).message);
    for (const face of faces) expect(bannedTermsIn(face)).toEqual([]);
  });
});
