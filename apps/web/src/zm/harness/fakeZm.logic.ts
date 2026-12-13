import type { ZmFixtureChoice } from "@t3tools/zm-client/fixtureAnswer";

export { fixtureAnswer, type ZmFixtureChoice } from "@t3tools/zm-client/fixtureAnswer";

export const SCENARIO_KEY = "z3.zmFixture";
export const MACHINE_KEY = "z3.zmFixtureMachine";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * `?zmFixture=<scenario>` picks a scenario for the tab, `?zmFixture=off` drops it, and
 * `?zmFixtureMachine=<machine>` serves another of its machines. A new scenario starts on its first
 * machine unless the link names another.
 */
export function chooseZmFixture(params: URLSearchParams, store: Store): ZmFixtureChoice | null {
  const scenario = params.get("zmFixture");
  if (scenario === "off") {
    store.removeItem(SCENARIO_KEY);
    store.removeItem(MACHINE_KEY);
  } else if (scenario) {
    store.setItem(SCENARIO_KEY, scenario);
    const machine = params.get("zmFixtureMachine");
    if (machine) store.setItem(MACHINE_KEY, machine);
    else store.removeItem(MACHINE_KEY);
  }
  const active = store.getItem(SCENARIO_KEY);
  return active ? { scenario: active, machine: store.getItem(MACHINE_KEY) } : null;
}
