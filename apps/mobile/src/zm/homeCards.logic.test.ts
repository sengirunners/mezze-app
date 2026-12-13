import type { ZmAsk, ZmDecision } from "@t3tools/zm-client/schema";
import { describe, expect, it } from "vite-plus/test";

import { decidedCards, notificationDecision, splitNotChecked } from "./homeCards.logic";

const entry = (id: string, ask: Partial<ZmAsk> = {}): ZmDecision => ({
  kind: "ask",
  project_slug: "zm",
  ask: {
    id,
    status: "open",
    created: "2026-11-16T00:00:00Z",
    card: { question: id, choices: [{ key: "a", label: "Yes" }] },
    ...ask,
  },
});
const group = (decision: ZmDecision) => ({ primary: decision, duplicates: [] });
const decided = (id: string, minute: number, ask: Partial<ZmAsk> = {}) =>
  entry(id, {
    status: "answered",
    decision: {
      decision: "a",
      approver: "ivo",
      time: `2026-11-16T10:${String(minute).padStart(2, "0")}:00Z`,
    },
    ...ask,
  });

describe("notificationDecision", () => {
  it("requires the exact ask and a known status from the source", () => {
    const resolve = (...decisions: ZmDecision[]) => notificationDecision({ decisions }, "target");
    expect(notificationDecision(null, "target").kind).toBe("unavailable");
    expect(resolve(decided("other", 1)).kind).toBe("unavailable");
    expect(
      notificationDecision({ decisions: [], skipped: [{ source: "asks" }] }, "target").kind,
    ).toBe("unavailable");
    expect(resolve(entry("target", { status: "unknown" })).kind).toBe("unavailable");
    expect(resolve(entry("target", { status: "withdrawn" })).kind).toBe("withdrawn");
    expect(resolve(decided("target", 1)).kind).toBe("answered");
    expect(resolve(entry("target", { status: "recorded" })).kind).toBe("answered");
    expect(resolve(entry("other"), entry("target"))).toEqual({
      kind: "open",
      group: group(entry("target")),
    });
  });
});

describe("splitNotChecked", () => {
  it("puts cards zm could not check after the open ones, soonest deadline first", () => {
    const { open, notChecked } = splitNotChecked(
      [
        entry("late", { not_checked: true, by: "2026-11-17T09:00:00Z" }),
        entry("open"),
        entry("none", { not_checked: true }),
        entry("soon", { not_checked: true, by: "2026-11-16T12:00:00Z" }),
        // Released by an owner: an ordinary open card again.
        entry("released", { not_checked: true, released_unchecked: "bea" }),
      ].map(group),
    );
    expect(open.map((g) => g.primary.ask!.id)).toEqual(["open", "released"]);
    expect(notChecked.map((g) => g.primary.ask!.id)).toEqual(["soon", "late", "none"]);
  });
});

describe("decidedCards", () => {
  it("splits failures to retry and work in flight from the rest, newest first, leaving out the reader's own step", () => {
    const {
      wentWrong,
      waiting,
      decided: rest,
    } = decidedCards(
      [
        entry("open"),
        decided("ran", 5, { action_state: { state: "done" } }),
        decided("failed", 1, {
          action_state: {
            state: "failed",
            retryable: true,
            retry_until: "2026-11-16T12:00:00Z",
          },
        }),
        // It cannot run again: the asker was told, nothing is the reader's to do.
        decided("final", 4, { action_state: { state: "failed" } }),
        // Someone already confirmed they saw it fail: no longer Went wrong.
        decided("seen", 2, {
          action_state: { state: "failed", confirmed_at: "2026-11-16T11:00:00Z" },
        }),
        decided("working", 9, { action_state: { state: "running" } }),
        decided("step", 7, {
          owner: "ivo",
          card: {
            question: "step",
            choices: [{ key: "a", label: "Yes" }],
            owner_step: { label: "Press Install", steps: [], link: "https://github.com/x" },
          },
          action_state: { state: "approved" },
        }),
        // Bea's step on a card Ivo answered: not Ivo's step, so it waits on her.
        decided("beas", 3, {
          owner: "bea",
          card: {
            question: "beas",
            choices: [{ key: "a", label: "Yes" }],
            owner_step: { label: "Press Install", steps: [], link: "https://github.com/x" },
          },
          action_state: { state: "approved" },
        }),
      ],
      { names: ["ivo"] },
      Date.parse("2026-11-16T11:30:00Z"),
    );
    expect(wentWrong.map((e) => e.ask!.id)).toEqual(["failed"]);
    expect(waiting.map((e) => e.ask!.id)).toEqual(["working", "beas"]);
    expect(rest.map((e) => e.ask!.id)).toEqual(["ran", "final", "seen"]);
  });
});
