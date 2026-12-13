import { describe, expect, it, vi } from "vite-plus/test";

import type { PluginEvent, PluginOutput } from "./bridge";

const output: PluginOutput = { text: "/ux-walk /walks/a\n", files: [], skipped: [], folder: null };

describe("runPlugin", () => {
  it("settles with a done event that arrives before start's reply", async () => {
    let emit: (event: PluginEvent) => void = () => undefined;
    const unsubscribe = vi.fn();
    vi.stubGlobal("window", {
      z3Plugins: {
        onEvent: (listener: (event: PluginEvent) => void) => {
          emit = listener;
          return unsubscribe;
        },
        start: async () => {
          emit({ runId: "other", type: "failed", message: "not this run" });
          emit({ runId: "run-1", type: "done", output });
          return { runId: "run-1" };
        },
      },
    });
    const { runPlugin } = await import("./bridge");

    await expect(runPlugin("walk", {})).resolves.toEqual({ runId: "run-1", output });
    expect(unsubscribe).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
