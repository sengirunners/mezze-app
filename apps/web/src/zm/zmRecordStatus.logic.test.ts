import { AUTOMATION_SECRET_MISSING, type ZmAutomationRecordState } from "@t3tools/zm-client/rpc";
import { describe, expect, it } from "vite-plus/test";

import { recordStatus, takeoverCommand } from "./zmRecordStatus.logic";

const link = (taskId: string, extra: Partial<ZmAutomationRecordState["links"][number]> = {}) => ({
  taskId,
  recordId: `rec-${taskId}`,
  zmProject: "farm",
  appliedRev: 1,
  listedRev: 1,
  hold: null,
  unapplied: null,
  stale: false,
  held: false,
  present: true,
  ...extra,
});

const state = (extra: Partial<ZmAutomationRecordState> = {}): ZmAutomationRecordState => ({
  mode: "zm",
  project: "farm",
  claim: { install: "i-1", home: "box-1", holds: true, reason: null, refused: null },
  claims: [{ project: "farm", holds: true, reason: null, refused: null, importDone: true }],
  asOf: "2026-11-18T10:00:00.000Z",
  zmError: null,
  importDone: true,
  links: [],
  unlinked: [],
  kept: [],
  ...extra,
});

const titleOf = (taskId: string) => `job ${taskId}`;

describe("recordStatus", () => {
  it("lists what needs a person, conflicts first, and nothing for an applied record", () => {
    const status = recordStatus(
      state({
        links: [
          link("ok"),
          link("paused", { hold: "auto" }),
          link("stopped", { hold: "stop", held: true }),
          link("bad", { unapplied: "a past once" }),
          link("signed", { unapplied: AUTOMATION_SECRET_MISSING, present: false }),
          link("both", { hold: "conflict" }),
        ],
        unlinked: ["loose"],
      }),
      titleOf,
    );
    expect(status?.rows.map((row) => [row.taskId, row.kind])).toEqual([
      ["both", "conflict"],
      ["signed", "secret"],
      ["bad", "unapplied"],
      ["paused", "hold"],
      ["stopped", "held"],
      ["loose", "unlinked"],
    ]);
    expect(status?.rows.find((row) => row.kind === "unapplied")?.text).toContain("a past once");
    expect(status?.claim).toBeNull();
    expect(status?.unreachable).toBeNull();
  });

  it("a lost claim says why and gives the takeover command; zm down keeps the last definitions", () => {
    const status = recordStatus(
      state({
        claim: {
          install: "i-1",
          home: "box-1",
          holds: false,
          reason:
            "Skipped: zm refused this install's claim on the automations home (install i-0 holds it).",
          refused: "install i-0 holds it",
        },
        zmError: "zm unreachable, not saved.",
      }),
      titleOf,
    );
    expect(status?.claim?.why).toContain("install i-0 holds it");
    expect(status?.claim?.command).toBe(takeoverCommand("farm", "box-1"));
    expect(status?.claim?.command).toMatch(/^zm automations home takeover box-1 -P farm --why "/);
    expect(status?.unreachable).toEqual({
      asOf: "2026-11-18T10:00:00.000Z",
      error: "zm unreachable, not saved.",
    });
  });

  it("z3 mode shows nothing unless zm refused the claim, and then offers no takeover", () => {
    expect(
      recordStatus(state({ mode: "z3", links: [link("x", { hold: "conflict" })] }), titleOf),
    ).toBeNull();
    const refused = recordStatus(
      state({
        mode: "z3",
        claim: {
          install: "i-1",
          home: "box-1",
          holds: false,
          reason: null,
          refused: "install i-0 holds it",
        },
      }),
      titleOf,
    );
    expect(refused?.claim?.command).toBeNull();
    expect(refused?.claim?.why).toContain("Z3_AUTOMATION_STORE");
  });
});
