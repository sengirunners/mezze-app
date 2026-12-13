import type { ZmFixtureChoice } from "@t3tools/zm-client/fixtureAnswer";
import { fixtureAnswer } from "@t3tools/zm-client/fixtureAnswer";
import * as Effect from "effect/Effect";

// Dev only: a build started with EXPO_PUBLIC_ZM_FIXTURE=<scenario> (and optionally
// EXPO_PUBLIC_ZM_FIXTURE_MACHINE=<machine>) answers every zm RPC from that fixture scenario
// (packages/zm-client/src/fixtures), for screenshots without a zm daemon. See README.md.

/** The scenario this app serves, or null for the real zm. */
export function activeZmFixture(): ZmFixtureChoice | null {
  if (!__DEV__) return null;
  const scenario = process.env.EXPO_PUBLIC_ZM_FIXTURE;
  if (!scenario) return null;
  return { scenario, machine: process.env.EXPO_PUBLIC_ZM_FIXTURE_MACHINE || null };
}

// Behind a literal __DEV__ check, so release bundles never collect the fixtures.
const loadFixtures = () =>
  __DEV__
    ? Promise.all([import("@t3tools/zm-client/fixtures"), import("@t3tools/zm-client/rpc")])
    : Promise.reject(new Error("zm fixtures are dev only"));

/** What the fixture's machine answers `tag` with, failing as zm would. */
export const zmFixtureAnswer = Effect.fn("zmFixture.answer")(function* (
  choice: ZmFixtureChoice,
  tag: string,
) {
  const [{ ZM_FIXTURE_SCENARIOS, isZmFixtureFailure }, { ZM_WS_RPCS }] =
    yield* Effect.promise(loadFixtures);
  const result = fixtureAnswer(
    { scenarios: ZM_FIXTURE_SCENARIOS, rpcs: ZM_WS_RPCS, isFailure: isZmFixtureFailure },
    choice,
    tag,
  );
  if ("error" in result) return yield* result.error;
  return result.ok;
});
