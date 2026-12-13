import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { fakeZm } from "./testing.ts";
import { readWorkRollup } from "./workRollup.ts";

const counts = { total: 10, open: 4, urgent: 1, working: 1, blocked: 0, deferred: 1, done: 4 };

// zm's rollup as the daemon writes it: extra fields (changed, mine, bound, deadlines) are not read.
const answer = {
  rollups: [
    {
      project: "01JPROJ",
      slug: "acme",
      totals: { ...counts, changed: "2026-11-21T10:00:00Z" },
      no_epic: counts,
      nodes: [
        {
          id: "bd:acme-t1",
          title: "THEME: Screens",
          kind: "theme",
          children: ["bd:acme-e1"],
          ...counts,
          changed: "2026-11-21T10:00:00Z",
          claims: { live: 1, blocked: 0 },
        },
        {
          id: "bd:acme-e1",
          title: "Mobile app",
          kind: "epic",
          parent: "bd:acme-t1",
          ...counts,
          claims: { live: 1, blocked: 0 },
        },
        // A kind zm adds later still reads.
        { id: "bd:acme-m1", title: "Beta", kind: "milestone", ...counts },
      ],
      claimed: [
        {
          id: "bd:acme-x",
          title: "Do x",
          status: "claimed",
          priority: 1,
          holder: "dev-02/e435efdd",
          mine: false,
          bound: true,
          epic: "bd:acme-e1",
          state: "live",
        },
        { id: "bd:acme-y", title: "Do y", holder: "dev-03/aa", state: "paused" },
      ],
      deadlines: [],
    },
    // zm leaves the slug out of a project without one.
    {
      project: "01JNOSLUG",
      totals: counts,
      no_epic: counts,
      nodes: [],
      claimed: [],
    },
  ],
};

describe("readWorkRollup", () => {
  it.live("reads zm's themes and claims, for one project when asked", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const zm = yield* fakeZm(() => [200, answer]);
        const all = yield* readWorkRollup({});
        const one = yield* readWorkRollup({ project: "acme" });
        assert.deepStrictEqual(
          zm.seen.map((entry) => entry.url),
          ["/v0/work/rollup", "/v0/work/rollup?project=acme"],
        );
        assert.strictEqual(all.rollups[0]?.nodes[0]?.kind, "theme");
        assert.strictEqual(one.rollups[0]?.nodes[1]?.parent, "bd:acme-t1");
        assert.strictEqual(one.rollups[0]?.claimed[0]?.holder, "dev-02/e435efdd");
        assert.isFalse("mine" in (one.rollups[0]?.claimed[0] ?? {}));
        assert.strictEqual(one.rollups[0]?.nodes[2]?.kind, "milestone");
        assert.strictEqual(one.rollups[0]?.claimed[1]?.state, "paused");
        assert.isUndefined(one.rollups[1]?.slug);
      }),
    ),
  );

  it.live("says to update zm when the daemon has no such route", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* fakeZm(() => [404, { error: { code: "not_found", message: "no route GET /x" } }]);
        const exit = yield* Effect.exit(readWorkRollup({}));
        assert.isTrue(Exit.isFailure(exit));
        assert.include(JSON.stringify(exit), "Update zm");
      }),
    ),
  );

  it.live("fails with unexpected_output when the answer is not a rollup", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* fakeZm(() => [200, { rollups: [{ project: "p" }] }]);
        const exit = yield* Effect.exit(readWorkRollup({}));
        assert.isTrue(Exit.isFailure(exit));
        assert.include(JSON.stringify(exit), "unexpected_output");
      }),
    ),
  );
});
