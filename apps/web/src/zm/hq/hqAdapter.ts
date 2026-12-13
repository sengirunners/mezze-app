import type { HqAdapter } from "./hqModel";
import { createHqAdapter } from "./hqRoutes";
import type { HqTransport } from "./hqWire";

/**
 * The adapter the HQ screen calls. Potluck's routes (hqWire.ts) are not reachable through the Z3
 * server yet, so a release build says so and a dev build serves a fake: `?zmHq=<scenario>` picks
 * one for the tab (`normal` by default; scenario names are in hqFake.ts). The real transport
 * replaces `UNWIRED` and nothing else: the mapping to the screen's model is `createHqAdapter`.
 */

const unavailable = () =>
  Promise.reject(new Error("HQ moves are not connected to this Mezze yet (Potluck S11a)."));

const UNWIRED: HqTransport = {
  status: unavailable,
  candidates: unavailable,
  setStandby: unavailable,
  releaseStandby: unavailable,
  move: unavailable,
  abortMove: unavailable,
  resumeMove: unavailable,
  promote: unavailable,
  retire: unavailable,
};

/** The menu and palette list HQ only where it can answer: dev builds, until the real routes. */
export const hqConnected: boolean = import.meta.env.DEV;

let adapter: Promise<HqAdapter> | undefined;

// Behind a literal DEV check, so production builds drop the fake with it.
export function hqAdapter(): Promise<HqAdapter> {
  adapter ??= import.meta.env.DEV
    ? import("./hqFake").then(({ fakeHqAdapter, isHqScenario }) => {
        const asked =
          typeof window === "undefined"
            ? null
            : new URL(window.location.href).searchParams.get("zmHq");
        return fakeHqAdapter(isHqScenario(asked) ? asked : "normal");
      })
    : Promise.resolve(createHqAdapter(UNWIRED));
  return adapter;
}
