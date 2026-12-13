import type { ZmDecision, ZmDecisionList } from "@t3tools/zm-client/schema";
import { describe, expect, it } from "vite-plus/test";

import { phoneDecisions } from "./allDecisions.logic";

const ask = (id: string): ZmDecision => ({
  kind: "ask",
  project_slug: "zm",
  ask: {
    id,
    status: "open",
    created: "2026-11-16T00:00:00Z",
    card: { question: id, choices: [{ key: "a", label: "Yes" }] },
  },
});
const list = (...ids: ReadonlyArray<string>): ZmDecisionList => ({
  decisions: ids.map(ask),
  reader: ["ivo"],
});

describe("phoneDecisions", () => {
  it("waits for every source before reporting an empty inbox", () => {
    const base = { environmentId: "a", list: list(), unreadable: false };
    const other = { ...base, environmentId: "b" };
    for (const machine of [
      { ...other, list: undefined },
      { ...other, pending: true },
      { ...other, unreadable: true },
      { ...other, list: { ...list(), skipped: [{ source: "asks" }] } },
      { ...other, list: { ...list(), behind: [{ project: "zm" }] } },
    ]) {
      expect(phoneDecisions([base, machine], undefined).complete).toBe(false);
    }
    expect(phoneDecisions([base, other], undefined).complete).toBe(true);
  });

  it("bases on the lowest Mac that has given a list, and keeps a gone Mac's last list", () => {
    const merged = phoneDecisions(
      [
        // Lowest id, but no list yet: not the base.
        { environmentId: "env-a", list: undefined, unreadable: false },
        { environmentId: "env-c", list: list("x", "y"), unreadable: false },
        { environmentId: "env-b", list: list("x"), unreadable: true },
      ],
      new Map([["env-d", list("z")]]),
    );
    expect(merged.base).toBe("env-b");
    expect(merged.rows.map((row) => row.entry.ask?.id)).toEqual(["x", "y", "z"]);
    expect(merged.problems.map((problem) => problem.environmentId)).toEqual(["env-b", "env-d"]);
    expect([...merged.lists.keys()]).toEqual(["env-c", "env-b", "env-d"]);
  });
});
