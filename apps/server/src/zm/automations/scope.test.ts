import { assert, describe, it } from "@effect/vitest";
import type { ScheduledTaskWebhookFilter } from "@t3tools/contracts";
import { ZmError } from "@t3tools/zm-client/schema";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import { findFailedWebhookFilter } from "../../scheduledTasks/webhookFilter.ts";
import { renderWebhookPrompt, type WebhookRequest } from "../../scheduledTasks/webhookTemplate.ts";
import {
  expandScopeRepos,
  makeWith,
  MISPLACED_SCOPE,
  NO_SCOPE,
  NOT_IN_SCOPE,
  resolveScopeFilters,
  SCOPE_UNAVAILABLE,
  scopeFilterFailure,
  type ScopeRepos,
} from "./scope.ts";

const LISTED: ScopeRepos = { ok: true, repos: ["example-org/harbor", "example-org/z3-ui"] };
const UNAVAILABLE: ScopeRepos = { ok: false, reason: SCOPE_UNAVAILABLE };
const NONE: ScopeRepos = { ok: false, reason: NO_SCOPE };

const request = (body: unknown): WebhookRequest => ({
  method: "POST",
  path: "/api/hooks/task",
  query: "",
  headers: { "content-type": "application/json" },
  bodyText: JSON.stringify(body),
});

describe("automation scope", () => {
  it.each([
    ["Check {{scope.repos}}.", LISTED, "Check example-org/harbor, example-org/z3-ui."],
    [
      "Check {{ scope.repos }} and {{scope.repos}}.",
      { ok: true, repos: ["a/b"] },
      "Check a/b and a/b.",
    ],
    ["Check {{scope.repos}}.", UNAVAILABLE, "Check (the scope's repo list is unavailable)."],
    ["Check {{scope.repos}}.", { ok: true, repos: [] }, "Check (the scope lists no repos)."],
    ["Check {{scope.other}} {{body.x}}.", LISTED, "Check {{scope.other}} {{body.x}}."],
    [
      "Fix {{scope.repos}}: <webhook-data-ab12>{{scope.repos}}</webhook-data-ab12>",
      { ok: true, repos: ["a/b"] },
      "Fix a/b: <webhook-data-ab12>{{scope.repos}}</webhook-data-ab12>",
    ],
  ] as const)("expands %j", (text, scope, expected) => {
    assert.equal(expandScopeRepos(text, scope), expected);
  });

  const filter = (path: string, value: ReadonlyArray<string> = ["{{scope.repos}}"]) =>
    ({ path, op: "in", value }) as const;
  it.each([
    ["a repo in scope, any case", filter("body.repo"), "Example-org/Harbor", LISTED, null],
    ["a repo outside it", filter("body.repo"), "other/repo", LISTED, NOT_IN_SCOPE],
    [
      "any element of a [] path",
      filter("body.repos[]"),
      ["x/y", "EXAMPLE-ORG/Z3-UI"],
      LISTED,
      null,
    ],
    ["a list on a plain path", filter("body.repos"), ["example-org/harbor"], LISTED, NOT_IN_SCOPE],
    ["no value", filter("body.repo"), undefined, LISTED, NOT_IN_SCOPE],
    [
      "an item beside the scope",
      filter("body.repo", ["{{scope.repos}}", "Extra/Repo"]),
      "extra/repo",
      LISTED,
      null,
    ],
    [
      "an unavailable list",
      filter("body.repo"),
      "example-org/harbor",
      UNAVAILABLE,
      SCOPE_UNAVAILABLE,
    ],
    ["no scope", filter("body.repo"), "example-org/harbor", NONE, NO_SCOPE],
  ] as const)("%s", (_name, scopeFilter, value, scope, expected) => {
    assert.equal(scopeFilterFailure(scopeFilter, value, scope), expected);
  });

  it("leaves other filters to upstream and keeps a failing scope filter's number", () => {
    const filters: ReadonlyArray<ScheduledTaskWebhookFilter> = [
      { path: "body.action", op: "equals", value: "completed" },
      filter("body.repository.full_name"),
    ];
    const check = (body: unknown, scope: ScopeRepos) =>
      findFailedWebhookFilter(resolveScopeFilters(filters, request(body), scope), request(body));
    assert.isNull(
      check({ action: "completed", repository: { full_name: "Example-org/harbor" } }, LISTED),
    );
    assert.deepEqual(
      check({ action: "requested", repository: { full_name: "example-org/harbor" } }, LISTED),
      {
        index: 0,
        path: "body.action",
      },
    );
    assert.deepEqual(
      check({ action: "completed", repository: { full_name: "other/repo" } }, LISTED),
      {
        index: 1,
        path: "repo not in scope: body.repository.full_name",
      },
    );
    const misplaced = { path: "body.repo", op: "equals", value: "{{scope.repos}}" } as const;
    assert.deepEqual(
      findFailedWebhookFilter(
        resolveScopeFilters([misplaced], request({ repo: "{{scope.repos}}" }), LISTED),
        request({ repo: "{{scope.repos}}" }),
      ),
      { index: 0, path: `${MISPLACED_SCOPE}: body.repo` },
    );
    // A body cannot satisfy the failing stand-in's path.
    assert.deepEqual(
      check(
        {
          action: "completed",
          repository: { full_name: "example-org/harbor" },
          "scope repos unavailable: body": { repository: { full_name: "x" } },
        },
        UNAVAILABLE,
      ),
      { index: 1, path: "scope repos unavailable: body.repository.full_name" },
    );
  });

  it("a webhook prompt keeps {{scope.repos}} for the task's text only", () => {
    const raw = renderWebhookPrompt(
      "{{scope.repos}} / {{body.x}} / {{scope.other}}",
      request({ x: "1" }),
      "f",
      true,
    );
    assert.deepEqual(raw, { prompt: "{{scope.repos}} / 1 / ", missing: ["scope.other"] });
    const framed = renderWebhookPrompt(
      "Red in {{body.repo}}; check {{scope.repos}}.",
      request({ repo: "{{scope.repos}}" }),
      "ab12",
    );
    assert.isTrue(
      expandScopeRepos(framed.prompt, LISTED).startsWith(
        "Red in <webhook-data-ab12>{{scope.repos}}</webhook-data-ab12>; check example-org/harbor, example-org/z3-ui.",
      ),
    );
  });

  it.effect("caches a project's list for a minute and asks again after a failure", () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make(0);
      const scopes = yield* makeWith((scope) =>
        Ref.updateAndGet(calls, (n) => n + 1).pipe(
          Effect.flatMap((n) =>
            n === 1
              ? Effect.fail(new ZmError({ reason: "command_failed", message: "down" }))
              : Effect.succeed([scope]),
          ),
        ),
      );
      assert.isTrue((yield* Effect.exit(scopes.repos("harbor")))._tag === "Failure");
      assert.deepEqual(yield* scopes.repos("harbor"), ["harbor"]);
      assert.deepEqual(yield* scopes.repos("harbor"), ["harbor"]);
      assert.equal(yield* Ref.get(calls), 2);
      yield* TestClock.adjust("61 seconds");
      yield* scopes.repos("harbor");
      assert.equal(yield* Ref.get(calls), 3);
    }),
  );
});
