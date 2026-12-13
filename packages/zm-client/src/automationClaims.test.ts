import { describe, expect, it } from "vite-plus/test";

import { projectClaimLines } from "./automationClaims.ts";

const claim = (
  project: string,
  rest: Partial<{
    holds: boolean;
    reason: string | null;
    refused: string | null;
    importDone: boolean;
  }> = {},
) => ({
  project,
  holds: true,
  reason: null,
  refused: null,
  importDone: true,
  ...rest,
});

describe("projectClaimLines", () => {
  it("says one line per listed project: held, importing, or why it is not held", () => {
    expect(
      projectClaimLines({
        mode: "zm",
        claims: [
          claim("harbor"),
          claim("sengi", { importDone: false }),
          claim("ghost", { holds: false, reason: "Another install holds ghost." }),
          claim("quiet", { holds: false, refused: "zm refused the claim." }),
          claim("bare", { holds: false }),
        ],
      }).map((line) => [line.project, line.tone, line.text]),
    ).toEqual([
      ["harbor", "ok", "This machine runs its jobs"],
      ["sengi", "muted", "Importing this machine's jobs; changes wait until it finishes"],
      ["ghost", "warning", "Another install holds ghost."],
      ["quiet", "warning", "zm refused the claim."],
      ["bare", "warning", "This machine does not run bare's jobs."],
    ]);
  });

  it("says nothing in z3 mode, where nothing is claimed", () => {
    expect(projectClaimLines({ mode: "z3", claims: [claim("harbor")] })).toEqual([]);
  });
});
