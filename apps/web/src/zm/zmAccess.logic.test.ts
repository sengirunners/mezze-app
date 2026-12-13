import { describe, expect, it } from "vite-plus/test";

import { zmAccessRows } from "./zmAccess.logic";

const NOW = Date.parse("2026-11-07T00:00:00Z");
const token = (id: string, extra: object = {}) => ({
  id,
  identity: "vida",
  role: "guest",
  created: "2026-11-01T00:00:00Z",
  ...extra,
});
const invite = (id: string, state: string) => ({
  id,
  project: "solver",
  as: "vida",
  role: "guest",
  created: "2026-11-01T00:00:00Z",
  expires: "2026-11-08T00:00:00Z",
  state,
});

describe("zmAccessRows", () => {
  it("lists only the ways in that still work, and revokes each by its own command", () => {
    const { rows, summary } = zmAccessRows(
      {
        tokens: [
          token("T1", { project: "solver" }),
          token("T4"),
          token("T2", { revoked: "2026-11-02T00:00:00Z" }),
          token("T3", { expires: "2026-11-03T00:00:00Z" }),
        ],
        approvers: [{ name: "ivo-phone", state: "active", created: "2026-11-05T00:00:00Z" }],
        invites: [invite("I1", "live"), invite("I2", "redeemed"), invite("I3", "expired")],
        authorities: [],
      },
      NOW,
    );
    expect(rows.map((row) => row.revoke)).toEqual([
      { kind: "token", id: "T1" },
      { kind: "token", id: "T4" },
      { kind: "approver", id: "ivo-phone" },
      { kind: "invite", id: "I1" },
    ]);
    expect(summary).toBe("2 tokens · 1 approver · 1 invite");
    // Each kind is explained once, on its first row.
    expect(rows.map((row) => row.hint !== undefined)).toEqual([true, false, true, true]);
  });
});
