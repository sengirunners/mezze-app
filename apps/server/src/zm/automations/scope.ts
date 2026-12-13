/**
 * An automation file's `scope: <zm project>`: `{{scope.repos}}` in its prompt and a webhook filter
 * whose `in` list holds it both read the repos zm lists for that project (`zm github ls -P`).
 */
import type { ScheduledTaskWebhookFilter } from "@t3tools/contracts";
import { ZmError } from "@t3tools/zm-client/schema";
import { runZmJson } from "@t3tools/zm-client/server";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  webhookExpressionResolver,
  type WebhookRequest,
} from "../../scheduledTasks/webhookTemplate.ts";

export type ScopeRepos =
  | { readonly ok: true; readonly repos: ReadonlyArray<string> }
  | { readonly ok: false; readonly reason: string };

export const NO_SCOPE = "the task has no scope";
export const SCOPE_UNAVAILABLE = "scope repos unavailable";
export const NOT_IN_SCOPE = "repo not in scope";

export const MISPLACED_SCOPE = "scope placeholder outside an in list";

const SCOPE_ITEM = "{{scope.repos}}";
const SCOPE_MENTION = /\{\{\s*scope\./;
const PLACEHOLDER = /\{\{\s*scope\.repos\s*\}\}/;
// Upstream frames each webhook value in its own tag and breaks `webhook-data` inside values.
const FRAMED_OR_PLACEHOLDER = /(<(webhook-data-[\w-]+)>[\s\S]*?<\/\2>)|\{\{\s*scope\.repos\s*\}\}/g;

export const mentionsScopeRepos = (text: string) => PLACEHOLDER.test(text);

/**
 * `{{scope.repos}}` in the task's own text as `owner/a, owner/b`, or a plain marker the agent can
 * read; text copied from a webhook request stays as it came.
 */
export const expandScopeRepos = (text: string, scope: ScopeRepos): string => {
  const list = !scope.ok
    ? "(the scope's repo list is unavailable)"
    : scope.repos.length === 0
      ? "(the scope lists no repos)"
      : scope.repos.join(", ");
  return text.replace(FRAMED_OR_PLACEHOLDER, (match, framed: string | undefined) =>
    framed === undefined ? list : match,
  );
};

const textItems = (filter: object) => {
  const value = "value" in filter ? filter.value : undefined;
  return (Array.isArray(value) ? value : [value]).filter(
    (item): item is string => typeof item === "string",
  );
};

export const mentionsScope = (filter: object) =>
  textItems(filter).some((item) => SCOPE_MENTION.test(item));

/** A scope placeholder anywhere but as an item `{{scope.repos}}` of an `in` filter's list. */
export const misplacesScope = (filter: object) => {
  const inList = "op" in filter && filter.op === "in";
  return textItems(filter).some(
    (item) => SCOPE_MENTION.test(item) && (!inList || item !== SCOPE_ITEM),
  );
};

const scalarText = (value: unknown): string | undefined =>
  typeof value === "string"
    ? value
    : typeof value === "number" || typeof value === "boolean"
      ? String(value)
      : undefined;

/**
 * Null when the value (any element, for a `[]` path) is one of the filter's items or the scope's
 * repos, ignoring case; else why the delivery is filtered. Without a list it fails closed.
 */
export const scopeFilterFailure = (
  filter: Extract<ScheduledTaskWebhookFilter, { op: "in" }>,
  value: unknown,
  scope: ScopeRepos,
): string | null => {
  const allowed = new Set(
    [...filter.value.filter((item) => item !== SCOPE_ITEM), ...(scope.ok ? scope.repos : [])].map(
      (item) => item.toLowerCase(),
    ),
  );
  const values = Array.isArray(value) && filter.path.includes("[]") ? value : [value];
  const matched = values.some((item) => {
    const text = scalarText(item);
    return text !== undefined && allowed.has(text.toLowerCase());
  });
  if (matched) return null;
  return scope.ok ? NOT_IN_SCOPE : scope.reason;
};

/**
 * The filters with each one naming the scope swapped for one upstream's check passes or fails the
 * same way, so upstream still numbers and logs it. A failing stand-in's path leads with the reason
 * and has no known root, so it never resolves.
 */
export const resolveScopeFilters = (
  filters: ReadonlyArray<ScheduledTaskWebhookFilter>,
  request: WebhookRequest,
  scope: ScopeRepos,
): ReadonlyArray<ScheduledTaskWebhookFilter> => {
  if (!filters.some(mentionsScope)) return filters;
  const resolve = webhookExpressionResolver(request);
  return filters.map((filter): ScheduledTaskWebhookFilter => {
    if (!mentionsScope(filter)) return filter;
    const failure =
      filter.op !== "in" || misplacesScope(filter)
        ? MISPLACED_SCOPE
        : scopeFilterFailure(filter, resolve(filter.path), scope);
    return failure === null
      ? { path: "request", op: "exists" }
      : { path: `${failure}: ${filter.path}`, op: "exists" };
  });
};

export interface ZmScopeReposShape {
  /** The repos zm lists for a project, lower case. */
  readonly repos: (scope: string) => Effect.Effect<ReadonlyArray<string>, ZmError>;
}

export class ZmScopeRepos extends Context.Service<ZmScopeRepos, ZmScopeReposShape>()(
  "t3/zm/automations/scope/ZmScopeRepos",
) {}

// An older zm ignores `-P` and prints `[]`, which this does not decode: the list is unavailable.
const GithubList = Schema.Struct({ repos: Schema.Array(Schema.String) });

/** Caches each project's list for a minute; a failure is asked again next time. */
export const makeWith = Effect.fn("zm.scopeRepos.makeWith")(function* (
  lookup: (scope: string) => Effect.Effect<ReadonlyArray<string>, ZmError>,
) {
  const cache = yield* Cache.makeWith(lookup, {
    capacity: 64,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(1) : Duration.zero),
  });
  return ZmScopeRepos.of({
    repos: Effect.fn("zm.scopeRepos.repos")((scope: string) => Cache.get(cache, scope)),
  });
});

const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* makeWith((scope) =>
    runZmJson(["github", "ls", "-P", scope, "--json"], GithubList, undefined, "5 seconds").pipe(
      Effect.map((answer) => answer.repos),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    ),
  );
});

const notHere = () =>
  Effect.fail(
    new ZmError({ reason: "command_failed", message: "Scope repo lists are not reachable here." }),
  );

export const unavailable = ZmScopeRepos.of({ repos: notHere });

export const layer = Layer.effect(ZmScopeRepos, make);
