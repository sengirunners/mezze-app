import { describe, expect, it } from "vite-plus/test";

import { decide, initialWatchState, type Verdict, type WatchState } from "./decide.ts";

const GIB = 1024 ** 3;
const MIN = 60_000;

/** Feeds `[minute, GiB]` samples in order and returns each verdict's action and reason. */
const run = (samples: ReadonlyArray<readonly [number, number]>) => {
  let state: WatchState = initialWatchState;
  return samples.map(([minute, gib]) => {
    let verdict: Verdict;
    [state, verdict] = decide(state, { atMs: minute * MIN, bytes: gib * GIB });
    return verdict.action === "none" ? "none" : `${verdict.action}:${verdict.reason}`;
  });
};

describe("renderer watchdog", () => {
  it.each([
    {
      name: "a steady renderer is left alone",
      samples: [
        [0, 0.5],
        [0.5, 0.6],
        [1, 0.55],
        [5, 0.9],
      ],
      expected: ["none", "none", "none", "none"],
    },
    {
      name: "the 2026-11-08 freeze restarts on the climb, before the limit",
      samples: [
        [0, 0.5],
        [0.5, 1.36],
        [1, 2.49],
      ],
      expected: ["none", "none", "restart:rise"],
    },
    {
      name: "a slow climb restarts only at the limit",
      samples: [
        [0, 1.6],
        [3, 2.0],
        [6, 2.4],
        [9, 2.6],
      ],
      expected: ["none", "none", "none", "restart:limit"],
    },
    {
      name: "a renderer that comes back big is held (logged once) through the cooldown",
      samples: [
        [0, 2.6],
        [0.5, 2.7],
        [1, 2.8],
        [5, 2.9],
        [10.5, 2.9],
      ],
      expected: ["restart:limit", "held:limit", "none", "none", "restart:limit"],
    },
    {
      name: "after three restarts in an hour it holds",
      samples: [
        [0, 3],
        [11, 3],
        [22, 3],
        [33, 3],
        [61, 3],
      ],
      expected: ["restart:limit", "restart:limit", "restart:limit", "held:limit", "restart:limit"],
    },
  ] as const)("$name", ({ samples, expected }) => {
    expect(run(samples)).toEqual(expected);
  });
});
