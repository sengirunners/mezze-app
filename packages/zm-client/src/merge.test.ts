import { describe, expect, it } from "vite-plus/test";

import { asksForReader, groupAsks } from "./decisions.ts";
import { ZM_FIXTURE_SCENARIOS } from "./fixtures/index.ts";
import { askRow, decisionList } from "./fixtures/scenario.ts";
import { type MachineDecisions, mergeDecisions } from "./merge.ts";
import type { ZmDecisionList } from "./schema.ts";

/** A fixture scenario's machines, the first one primary, as the client would have read them. */
function machinesOf(name: string): ReadonlyArray<MachineDecisions> {
  const scenario = ZM_FIXTURE_SCENARIOS.find((candidate) => candidate.name === name)!;
  return scenario.machines.map((machine, index) => ({
    environmentId: machine.machine,
    primary: index === 0,
    list: machine.answers["zm.decisions"] as ZmDecisionList,
    unreadable: false,
  }));
}

const pendingCount = (list: ZmDecisionList) =>
  groupAsks(asksForReader(list.decisions, list.reader ?? [], list.readerPerson)).length;

const machine = (
  environmentId: string,
  list: ZmDecisionList | undefined,
  extra: Partial<MachineDecisions> = {},
): MachineDecisions => ({ environmentId, primary: false, list, unreadable: false, ...extra });

describe("mergeDecisions", () => {
  it("counts only your rows when another person's machine is connected", () => {
    const merged = mergeDecisions(machinesOf("two-owners"));
    expect(merged.rows).toHaveLength(3);
    const forBea = merged.rows.find((row) => row.entry.owner_name === "bea")!;
    // Seen on both Macs, so Ivo's own machine can answer it; it is just not his to badge.
    expect(forBea.answerVia).toBe("ivos-mac");
    expect(merged.mine!.readerPerson).toEqual(["p_ivo"]);
    const alone = mergeDecisions(machinesOf("two-owners").slice(0, 1));
    expect(pendingCount(merged.mine!)).toBe(pendingCount(alone.mine!));
  });

  it("never shows a card open again when a lagging copy still has it open", () => {
    const merged = mergeDecisions(machinesOf("stale-copy"));
    expect(merged.rows).toHaveLength(1);
    expect(merged.rows[0]!.entry.ask!.status).toBe("answered");
    expect(pendingCount(merged.mine!)).toBe(0);
    // The same, whichever machine is primary.
    const flipped = machinesOf("stale-copy").map((m) => ({ ...m, primary: !m.primary }));
    expect(mergeDecisions(flipped).rows[0]!.entry.ask!.status).toBe("answered");
  });

  it("says at least when zm cut a list", () => {
    const merged = mergeDecisions(machinesOf("truncated"));
    expect([merged.atLeast, pendingCount(merged.mine!)]).toEqual([true, 40]);
    expect(mergeDecisions(machinesOf("three-cards")).atLeast).toBe(false);
  });

  it("keeps rows seen only through someone else's identity out of yours", () => {
    const own = askRow({ question: "Mine?" });
    const theirs = askRow({ question: "Theirs?", owner: "owners" });
    const merged = mergeDecisions([
      machine("mac", decisionList([own]), { primary: true }),
      machine("friend", decisionList([theirs], { person: "bea" })),
    ]);
    expect(merged.rows.map((row) => row.answerVia)).toEqual(["mac", undefined]);
    expect(merged.mine!.decisions).toEqual([own]);
  });

  it("adds a same-person machine's own rows, answered through that machine", () => {
    const solo = askRow({ question: "Solo project?" });
    const merged = mergeDecisions([
      machine("mac", decisionList([]), { primary: true }),
      machine("studio", decisionList([solo], { machine: "studio" })),
    ]);
    expect(merged.rows.map((row) => row.answerVia)).toEqual(["studio"]);
    expect(pendingCount(merged.mine!)).toBe(1);
  });

  it("takes the action state with the latest end, check or verification", () => {
    const base = askRow({ question: "Ship?", status: "answered" });
    const at = (checked_at: string) => ({
      ...base,
      ask: { ...base.ask!, action_state: { state: "approved", checked_at } },
    });
    const merged = mergeDecisions([
      machine("mac", decisionList([at("2026-11-16T10:00:00Z")]), { primary: true }),
      machine("studio", decisionList([at("2026-11-16T11:00:00Z")])),
    ]);
    expect(merged.rows[0]!).toMatchObject({ from: "studio" });
    expect(merged.rows[0]!.entry.ask!.action_state!.checked_at).toBe("2026-11-16T11:00:00Z");
  });

  it("prefers a machine that is up to date over a primary that is behind, on a tie", () => {
    const row = askRow({ question: "Same?" });
    const copy = (note: string) => ({ ...row, ask: { ...row.ask!, note } });
    const behind = { ...decisionList([copy("primary")]), behind: [{ project: "p1" }] };
    const merged = mergeDecisions([
      machine("mac", behind, { primary: true }),
      machine("studio", decisionList([copy("studio")])),
    ]);
    expect(merged.rows[0]!.from).toBe("studio");
    const fresh = mergeDecisions([
      machine("mac", decisionList([copy("primary")]), { primary: true }),
      machine("studio", decisionList([copy("studio")])),
    ]);
    expect(fresh.rows[0]!.from).toBe("mac");
  });

  it("leaves the reader's person ids out when no machine has any, so names still match", () => {
    const { readerPerson: _, ...older } = decisionList([askRow({ question: "Old zm?" })]);
    const merged = mergeDecisions([machine("mac", older, { primary: true })]);
    expect(merged.mine!.readerPerson).toBeUndefined();
  });

  it("keeps a failed machine's last list and reports it, with a behind one", () => {
    const row = askRow({ question: "Still here?" });
    const merged = mergeDecisions([
      machine("mac", { ...decisionList([row]), behind: [{ project: "p1" }] }, { primary: true }),
      machine("studio", decisionList([]), { unreadable: true }),
      machine("new", undefined),
    ]);
    expect(merged.rows).toHaveLength(1);
    expect(merged.problems.map((problem) => problem.kind)).toEqual(["behind", "unreadable"]);
  });

  it("has nothing of yours before the primary answers", () => {
    expect(mergeDecisions([machine("mac", undefined, { primary: true })]).mine).toBeUndefined();
  });
});
