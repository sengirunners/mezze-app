import * as Effect from "effect/Effect";

import { chooseZmFixture, fixtureAnswer, type ZmFixtureChoice } from "./fakeZm.logic";

// Dev only: a page loaded with `?zmFixture=<scenario>` answers every zm RPC from that fixture
// scenario (packages/zm-client/src/fixtures) until `?zmFixture=off`. See README.md.

/** The scenario this tab serves, or null for the real zm. */
export function activeZmFixture(): ZmFixtureChoice | null {
  if (!import.meta.env.DEV || typeof window === "undefined") return null;
  try {
    return chooseZmFixture(new URL(window.location.href).searchParams, sessionStorage);
  } catch {
    return null;
  }
}

// Behind a literal DEV check, so production builds drop the fixtures chunk with it.
const loadFixtures = () =>
  import.meta.env.DEV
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
