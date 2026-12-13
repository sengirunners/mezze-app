import { describe, expect, it } from "vite-plus/test";

import { createPendingAnswers, type PendingOutcome } from "./pendingAnswers.ts";
import type { ZmDecision, ZmProblem } from "./schema.ts";

/** Timers that fire only when the test says, and a clock it moves. */
function fakeScheduler() {
  let time = 1_000;
  let nextId = 0;
  const timers = new Map<number, { readonly at: number; readonly run: () => void }>();
  return {
    setTimer: (run: () => void, delayMs: number) => {
      nextId += 1;
      timers.set(nextId, { at: time + delayMs, run });
      return nextId;
    },
    clearTimer: (id: unknown) => void timers.delete(id as number),
    now: () => time,
    advance(ms: number) {
      time += ms;
      for (const [id, timer] of timers) {
        if (timer.at > time) continue;
        timers.delete(id);
        timer.run();
      }
    },
  };
}

/** A commit whose result the test hands back, counting each send. */
function controlledCommit() {
  const sends: Array<(outcome: PendingOutcome) => void> = [];
  return {
    commit: () => new Promise<PendingOutcome>((resolve) => void sends.push(resolve)),
    get count() {
      return sends.length;
    },
    async finish(outcome: PendingOutcome, index = sends.length - 1) {
      sends[index]!(outcome);
      // The store applies the outcome on the promise's continuation.
      await new Promise<void>((resolve) => queueMicrotask(() => queueMicrotask(resolve)));
    },
  };
}

const ask = (id: string, hash = "v1") => ({ id, status: "open", created: "", card_sha256: hash });
const list = (...ids: string[]) => ids.map((id) => ({ kind: "ask", ask: ask(id) }));

const UNREACHABLE: ZmProblem = { message: "Mezze can't reach zm right now.", action: "retry" };

function setup(
  readBeforeCommit: () => Promise<ReadonlyArray<ZmDecision>> = async () => list("a", "b"),
) {
  const clock = fakeScheduler();
  const committed: Array<string> = [];
  const store = createPendingAnswers<string>({
    delayMs: 5_000,
    ...clock,
    readBeforeCommit,
    onCommitted: () => committed.push("refresh"),
  });
  return { clock, store, committed };
}

describe("createPendingAnswers", () => {
  it("sends once, after the delay", async () => {
    const { clock, store } = setup();
    const send = controlledCommit();
    expect(
      store.hold(ask("a"), {
        project: undefined,
        environmentId: "env-a",
        label: "Ship it",
        snapshot: "row",
        commit: send.commit,
      }),
    ).toBe(true);
    clock.advance(4_999);
    expect(send.count).toBe(0);
    expect(store.get("env-a", "a")?.state).toEqual({ kind: "held" });
    clock.advance(1);
    await Promise.resolve();
    expect(send.count).toBe(1);
    expect(store.get("env-a", "a")?.state).toEqual({ kind: "sending" });
    await send.finish({ kind: "done", line: "Ship it" });
    expect(store.get("env-a", "a")?.state).toEqual({ kind: "done", line: "Ship it", at: 6_000 });
    clock.advance(10_000);
    expect(send.count).toBe(1);
  });

  it("undo before the delay sends nothing and gives the note back", () => {
    const { clock, store } = setup();
    const send = controlledCommit();
    store.hold(ask("a"), {
      project: undefined,
      environmentId: "env-a",
      label: "Ship it",
      text: "only staging",
      snapshot: "row",
      commit: send.commit,
    });
    expect(store.undo("env-a", "a")).toEqual({ text: "only staging" });
    expect(store.get("env-a", "a")).toBeUndefined();
    expect(store.get("env-a", "b")).toBeUndefined();
    clock.advance(10_000);
    expect(send.count).toBe(0);
  });

  it("refuses undo once sending", async () => {
    const { clock, store } = setup();
    const send = controlledCommit();
    store.hold(ask("a"), {
      project: undefined,
      environmentId: "env-a",
      label: "Ship it",
      snapshot: "row",
      commit: send.commit,
    });
    clock.advance(5_000);
    await Promise.resolve();
    expect(store.undo("env-a", "a")).toBeUndefined();
    expect(store.get("env-a", "a")?.state).toEqual({ kind: "sending" });
    await send.finish({ kind: "done", line: "Ship it" });
    expect(store.undo("env-a", "a")).toBeUndefined();
    expect(send.count).toBe(1);
  });

  it("flushAll sends every held entry once; their timers then send nothing", async () => {
    const { clock, store, committed } = setup();
    const first = controlledCommit();
    const second = controlledCommit();
    store.hold(ask("a"), {
      project: undefined,
      environmentId: "env-a",
      label: "A",
      snapshot: "a",
      commit: first.commit,
    });
    store.hold(ask("b"), {
      project: undefined,
      environmentId: "env-a",
      label: "B",
      snapshot: "b",
      commit: second.commit,
    });
    store.flushAll();
    await Promise.resolve();
    store.flushAll();
    await Promise.resolve();
    expect([first.count, second.count]).toEqual([1, 1]);
    clock.advance(5_000);
    await Promise.resolve();
    expect([first.count, second.count]).toEqual([1, 1]);
    await first.finish({ kind: "done", line: "A" });
    await second.finish({ kind: "done", line: "B" });
    expect(committed).toEqual(["refresh", "refresh"]);
  });

  it.each([
    { kind: "ask", ask: ask("a", "v2") },
    { kind: "ask", ask: { ...ask("a"), not_checked: true } },
    { kind: "ask", project_slug: "other", ask: ask("a") },
    { kind: "ask", ask: { ...ask("a"), subject: { work: "elsewhere" } } },
  ])("rejects a changed selection before sending after unmount: %o", async (current) => {
    const { store, clock } = setup(async () => [current]);
    const send = controlledCommit();
    store.hold(ask("a"), {
      project: undefined,
      environmentId: "env-a",
      label: "Ship",
      snapshot: "a",
      commit: send.commit,
    });
    const invalidated = new Promise<void>((resolve) => {
      store.subscribe(() => {
        if (store.get("env-a", "a")?.state.kind === "failed") resolve();
      });
    });
    clock.advance(5000);
    await invalidated;
    expect(store.retry("env-a", "a")).toBe(false);
    expect(send.count).toBe(0);
  });

  it("isolates identical IDs and ignores older cached observations during Undo", async () => {
    const { store, clock } = setup();
    const first = controlledCommit();
    const second = controlledCommit();
    store.hold(ask("a"), {
      environmentId: "env-a",
      project: undefined,
      label: "A",
      snapshot: "a",
      commit: first.commit,
    });
    store.hold(ask("a"), {
      environmentId: "env-b",
      project: undefined,
      label: "B",
      snapshot: "b",
      commit: second.commit,
    });
    store.read("env-a", 1, []);
    store.undo("env-b", "a");
    clock.advance(5000);
    await Promise.resolve();
    expect([first.count, second.count]).toEqual([1, 0]);
    await first.finish({ kind: "done", line: "A" });
  });

  it("records an answer already given elsewhere as a done line, not a failure", async () => {
    const { clock, store } = setup();
    const send = controlledCommit();
    store.hold(ask("a"), {
      project: undefined,
      environmentId: "env-a",
      label: "Ship it",
      snapshot: "row",
      commit: send.commit,
    });
    clock.advance(5_000);
    await Promise.resolve();
    await send.finish({ kind: "terminal", line: "Answered by bea: B) Hold" });
    expect(store.get("env-a", "a")?.state).toEqual({
      kind: "done",
      line: "Answered by bea: B) Hold",
      at: 6_000,
    });
    expect(store.retry("env-a", "a")).toBe(false);
  });

  it("keeps a failed send and retries it at once, without a second wait", async () => {
    const { clock, store } = setup();
    const send = controlledCommit();
    store.hold(ask("a"), {
      project: undefined,
      environmentId: "env-a",
      label: "Ship it",
      snapshot: "row",
      commit: send.commit,
    });
    clock.advance(5_000);
    await Promise.resolve();
    await send.finish({ kind: "failed", problem: UNREACHABLE });
    expect(store.get("env-a", "a")?.state).toEqual({ kind: "failed", problem: UNREACHABLE });
    clock.advance(60_000);
    expect(send.count).toBe(1);
    expect(store.retry("env-a", "a")).toBe(true);
    await Promise.resolve();
    expect(send.count).toBe(2);
    expect(store.get("env-a", "a")?.state).toEqual({ kind: "sending" });
    await send.finish({ kind: "done", line: "Ship it" });
    expect(store.get("env-a", "a")?.state.kind).toBe("done");
  });

  it("a failed send gives way to a new answer", async () => {
    const { clock, store } = setup();
    const send = controlledCommit();
    store.hold(ask("a"), {
      project: undefined,
      environmentId: "env-a",
      label: "Ship it",
      snapshot: "row",
      commit: send.commit,
    });
    clock.advance(5_000);
    await Promise.resolve();
    await send.finish({ kind: "failed", problem: UNREACHABLE });
    expect(
      store.hold(ask("a"), {
        project: undefined,
        environmentId: "env-a",
        label: "Hold",
        snapshot: "row",
        commit: send.commit,
      }),
    ).toBe(true);
    expect(store.get("env-a", "a")?.label).toBe("Hold");
  });

  it("keeps a done entry until a newer read no longer lists its asks as open", async () => {
    const { clock, store } = setup();
    const send = controlledCommit();
    store.hold(ask("a"), {
      project: undefined,
      environmentId: "env-a",
      label: "Ship it",
      snapshot: "row",
      commit: send.commit,
    });
    clock.advance(5_000);
    await Promise.resolve();
    await send.finish({ kind: "done", line: "Ship it" });
    // A list read before the answer landed still shows both asks.
    store.read("env-a", 5_500, list("a", "b"));
    expect(store.get("env-a", "a")?.state.kind).toBe("done");
    // A newer read that still lists both (zm has not caught up) keeps it too.
    store.read("env-a", 7_000, list("a", "b"));
    expect(store.get("env-a", "a")?.state.kind).toBe("done");
    store.read("env-a", 8_000, list("b"));
    expect(store.get("env-a", "a")).toBeUndefined();
    expect(store.get("env-a", "b")).toBeUndefined();
  });

  it("drops a done entry only on a read from its own environment", async () => {
    const { clock, store } = setup();
    const first = controlledCommit();
    const second = controlledCommit();
    store.hold(ask("a"), {
      project: undefined,
      environmentId: "env-a",
      label: "A",
      snapshot: "a",
      commit: first.commit,
    });
    store.hold(ask("b"), {
      project: undefined,
      environmentId: "env-b",
      label: "B",
      snapshot: "b",
      commit: second.commit,
    });
    clock.advance(5_000);
    await Promise.resolve();
    await first.finish({ kind: "done", line: "A" });
    await second.finish({ kind: "done", line: "B" });
    // Environment B's list never holds A's ask: that says nothing about whether A's was taken.
    store.read("env-b", 9_000, list());
    expect(store.get("env-a", "a")?.state.kind).toBe("done");
    expect(store.get("env-b", "b")).toBeUndefined();
    store.read("env-a", 9_000, list());
    expect(store.get("env-a", "a")).toBeUndefined();
  });

  it("tells subscribers about each change and hands out a stable list between them", async () => {
    const { clock, store } = setup();
    const send = controlledCommit();
    let calls = 0;
    const unsubscribe = store.subscribe(() => {
      calls += 1;
    });
    const before = store.entries();
    expect(store.entries()).toBe(before);
    store.hold(ask("a"), {
      project: undefined,
      environmentId: "env-a",
      label: "Ship it",
      snapshot: "row",
      commit: send.commit,
    });
    expect(calls).toBe(1);
    expect(store.entries()).not.toBe(before);
    clock.advance(5_000);
    await Promise.resolve();
    expect(calls).toBe(2);
    unsubscribe();
    store.flushAll();
    await Promise.resolve();
    expect(calls).toBe(2);
  });
});
