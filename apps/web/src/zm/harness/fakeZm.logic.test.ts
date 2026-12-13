import { describe, expect, it } from "vite-plus/test";

import { chooseZmFixture, MACHINE_KEY, SCENARIO_KEY } from "./fakeZm.logic";

const memoryStore = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
    values,
  };
};
const params = (query: string) => new URLSearchParams(query);

describe("chooseZmFixture", () => {
  it("keeps a scenario for the tab, resets the machine on a new one, and stops on off", () => {
    const store = memoryStore();
    expect(chooseZmFixture(params(""), store)).toBeNull();
    expect(chooseZmFixture(params("zmFixture=busy&zmFixtureMachine=studio-box"), store)).toEqual({
      scenario: "busy",
      machine: "studio-box",
    });
    expect(chooseZmFixture(params(""), store)).toEqual({ scenario: "busy", machine: "studio-box" });
    expect(chooseZmFixture(params("zmFixture=empty"), store)).toEqual({
      scenario: "empty",
      machine: null,
    });
    expect(chooseZmFixture(params("zmFixture=off"), store)).toBeNull();
    expect(store.values.has(SCENARIO_KEY) || store.values.has(MACHINE_KEY)).toBe(false);
  });
});
