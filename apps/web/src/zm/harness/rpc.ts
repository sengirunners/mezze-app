import {
  createEnvironmentRpcCommand as rpcCommand,
  createEnvironmentRpcQueryAtomFamily as rpcQuery,
} from "@t3tools/client-runtime/state/runtime";
import type * as Effect from "effect/Effect";

import { activeZmFixture, zmFixtureAnswer } from "./fakeZm";

// zm/state.ts makes its RPC atoms through these. In dev, a page loaded with a fixture scenario
// chosen (fakeZm.ts) gets the fixture's answers; otherwise they are the client-runtime's own.

// The fixture holds the RPC's own success value or a ZmError, which every zm RPC declares.
const fromFixture = <A, E>(fixture: NonNullable<ReturnType<typeof activeZmFixture>>, tag: string) =>
  zmFixtureAnswer(fixture, tag) as unknown as Effect.Effect<A, E>;

export const createEnvironmentRpcQueryAtomFamily: typeof rpcQuery = (runtime, options) => {
  const fixture = activeZmFixture();
  return rpcQuery(
    runtime,
    fixture === null ? options : { ...options, execute: () => fromFixture(fixture, options.tag) },
  );
};

export const createEnvironmentRpcCommand: typeof rpcCommand = (runtime, options) => {
  const fixture = activeZmFixture();
  return rpcCommand(
    runtime,
    fixture === null ? options : { ...options, execute: () => fromFixture(fixture, options.tag) },
  );
};
