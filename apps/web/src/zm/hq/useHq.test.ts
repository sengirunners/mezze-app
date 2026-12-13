import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { HQ_SCENARIOS, fakeHqAdapter } from "./hqFake";
import type { HqAdapter, HqStatus } from "./hqModel";
import { createHqStore } from "./useHq";

const env = "env" as EnvironmentId;

/** An adapter whose status answers when the test says, in any order. */
function controlled() {
  const pending: Array<{
    resolve: (status: HqStatus) => void;
    reject: (cause: Error) => void;
  }> = [];
  const adapter: HqAdapter = {
    ...fakeHqAdapter("normal"),
    status: () =>
      new Promise<HqStatus>((resolve, reject) => {
        pending.push({ resolve, reject });
      }),
  };
  return { load: async () => adapter, pending };
}

describe("HQ status store", () => {
  it("keeps the newest answer when an older poll lands last", async () => {
    const { load, pending } = controlled();
    const store = createHqStore(env, load);
    const older = store.refresh();
    const newer = store.refresh();
    await Promise.resolve();
    await Promise.resolve();
    pending[1]?.resolve(HQ_SCENARIOS["swap-done"]);
    await newer;
    pending[0]?.resolve(HQ_SCENARIOS.normal);
    await older;
    expect(store.get().status?.hq.machine).toBe("dev-04");
  });

  it("keeps the last status, flagged as failed, when a poll fails; clears it with the last reader", async () => {
    const { load, pending } = controlled();
    const store = createHqStore(env, load);
    const unsubscribe = store.subscribe(() => undefined);
    await Promise.resolve();
    await Promise.resolve();
    pending[0]?.resolve(HQ_SCENARIOS.normal);
    await Promise.resolve();
    await Promise.resolve();
    expect(store.get().status).not.toBeNull();
    const failing = store.refresh();
    await Promise.resolve();
    await Promise.resolve();
    pending.at(-1)?.reject(new Error("no route"));
    await failing;
    expect(store.get()).toMatchObject({ error: "no route" });
    expect(store.get().status).not.toBeNull();
    unsubscribe();
    expect(store.get()).toEqual({ status: null, error: null, readAt: null });
  });

  it("does not publish a new snapshot for an answer that did not change", async () => {
    const { load, pending } = controlled();
    const store = createHqStore(env, load);
    const first = store.refresh();
    await Promise.resolve();
    await Promise.resolve();
    pending[0]?.resolve(HQ_SCENARIOS.normal);
    await first;
    const before = store.get();
    const second = store.refresh();
    await Promise.resolve();
    await Promise.resolve();
    pending[1]?.resolve({ ...HQ_SCENARIOS.normal });
    await second;
    expect(store.get()).toBe(before);
  });

  it("reaches the old-answer state under StrictMode's double subscribe", async () => {
    const adapter = fakeHqAdapter("status-fails");
    const store = createHqStore(env, async () => adapter);
    // StrictMode mounts, unmounts and mounts again: the first read is discarded.
    store.subscribe(() => undefined)();
    const unsubscribe = store.subscribe(() => undefined);
    await vi.waitFor(() => expect(store.get().status).not.toBeNull());
    await store.refresh();
    expect(store.get().error).toBe("HQ did not answer.");
    expect(store.get().status).not.toBeNull();
    unsubscribe();
  });
});
