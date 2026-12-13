import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";

import { CloudRunError, type EnvironmentLister, type ListedEnvironment } from "./contract.ts";
import * as Reach from "./reach.ts";

interface Asked {
  readonly login: string | null;
  readonly answer: Deferred.Deferred<ReadonlyArray<ListedEnvironment>, CloudRunError>;
}

it.effect("lists each login once in the background, shares it, and lists again once stale", () =>
  Effect.gen(function* () {
    const asked = yield* Queue.unbounded<Asked>();
    const listed = yield* Queue.unbounded<void>();
    const reach = yield* Reach.make({ onListed: Queue.offer(listed, undefined) });
    // Every listing waits for the test to answer it.
    const lister: EnvironmentLister = {
      ownLogin: "own",
      logins: Effect.succeed([{ id: "work", label: "Work" }]),
      listEnvironments: (input) =>
        Effect.gen(function* () {
          const answer = yield* Deferred.make<ReadonlyArray<ListedEnvironment>, CloudRunError>();
          yield* Queue.offer(asked, { login: input.login, answer });
          return yield* Deferred.await(answer);
        }),
    };
    const input = {
      listers: [{ target: "codex-cloud" as const, lister }],
      cwd: Effect.succeed("/work"),
    };
    const summary = (rows: ReadonlyArray<Reach.LoginReach>) =>
      rows.map((row) => [row.login, row.checking, row.error, row.environments]);

    expect(summary(yield* reach.read(input))).toEqual([
      [null, true, null, []],
      ["work", true, null, []],
    ]);
    // A second reader while listings run starts none of its own.
    yield* reach.read(input);
    const own = yield* Queue.take(asked);
    expect(own.login).toBe(null);
    yield* Deferred.succeed(own.answer, [{ id: "env_a", name: "A" }]);
    yield* Queue.take(listed);
    const work = yield* Queue.take(asked);
    expect(work.login).toBe("work");
    yield* Deferred.fail(work.answer, new CloudRunError({ message: "signed out" }));
    yield* Queue.take(listed);
    expect(summary(yield* reach.read(input))).toEqual([
      [null, false, null, [{ id: "env_a", name: "A" }]],
      ["work", false, "signed out", []],
    ]);
    expect(yield* Queue.size(asked)).toBe(0);

    // A failed listing is tried again after RETRY; one that worked only after FRESH.
    yield* TestClock.adjust(Reach.RETRY);
    yield* reach.read(input);
    const retried = yield* Queue.take(asked);
    expect(retried.login).toBe("work");
    yield* Deferred.succeed(retried.answer, [{ id: "env_w", name: "W" }]);
    yield* Queue.take(listed);
    expect(yield* Queue.size(asked)).toBe(0);

    yield* TestClock.adjust(Reach.FRESH);
    const stale = yield* reach.read(input);
    // While a listing runs, readers get what the last one found.
    expect(summary(stale)[0]).toEqual([null, true, null, [{ id: "env_a", name: "A" }]]);
    expect((yield* Queue.take(asked)).login).toBe(null);
  }).pipe(Effect.scoped),
);
