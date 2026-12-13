import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  NodeId,
  type OrchestratorMcpDelegateTaskResult,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import {
  SHARED_CHECKOUT_WARNING,
  SHARED_ENVIRONMENT_WARNING,
  sharedCheckoutWarning,
  withSharedCheckoutWarning,
} from "./sharedCheckoutWarning.ts";

const parentThreadId = ThreadId.make("thread:parent");
const newTaskId = NodeId.make("node:new-task");
const vps = EnvironmentId.make("environment:vps");
const here = { worktreePath: "/home/user/app" };
const there = { environmentId: vps };
type Where = { readonly worktreePath: string | null } | { readonly environmentId: EnvironmentId };

const task = (id: string, status: string, where: Where, startedSecond = 0) => ({
  task: {
    id: NodeId.make(id),
    origin: "app_owned",
    status,
    startedAt: DateTime.makeUnsafe(startedSecond * 1000),
    childThreadId: "environmentId" in where ? null : ThreadId.make(`thread:${id}`),
    ...("environmentId" in where ? { remoteChild: { environmentId: where.environmentId } } : {}),
  },
  worktreePath: "worktreePath" in where ? where.worktreePath : null,
});
const sibling = (status: string, where: Where, startedSecond = 0) =>
  task("node:sibling", status, where, startedSecond);
const newTask = (where: Where) => task(newTaskId, "running", where, 1);

const threadsWith = (
  entries: ReadonlyArray<ReturnType<typeof task>>,
  unreadable: "records" | "shell" | null = null,
) =>
  ({
    getThreadRecords: () =>
      unreadable === "records"
        ? Effect.fail({ _tag: "Unreadable" } as const)
        : Effect.succeed({ subagents: entries.map((entry) => entry.task) }),
    getThreadShell: (threadId: ThreadId) =>
      unreadable === "shell"
        ? Effect.fail({ _tag: "Unreadable" } as const)
        : Effect.succeed({
            worktreePath: entries.find((entry) => entry.task.childThreadId === threadId)!
              .worktreePath,
          }),
  }) as unknown as ThreadManagementService.ThreadManagementService["Service"];

it.effect("warns a new child only of an earlier child still working in its checkout", () =>
  Effect.gen(function* () {
    for (const [name, checkout, entries, warning, unreadable] of [
      ["first child", here, [newTask(here)], undefined],
      [
        "sibling working here",
        here,
        [sibling("running", here), newTask(here)],
        SHARED_CHECKOUT_WARNING,
      ],
      [
        "sibling starting here",
        here,
        [sibling("pending", here), newTask(here)],
        SHARED_CHECKOUT_WARNING,
      ],
      ["worktree child", { ...here, isolation: "worktree" }, [sibling("running", here)], undefined],
      ["sibling finished", here, [sibling("completed", here), newTask(here)], undefined],
      ["sibling idle", here, [sibling("idle", here), newTask(here)], undefined],
      [
        "sibling in its own worktree",
        here,
        [sibling("running", { worktreePath: "/wt" })],
        undefined,
      ],
      // A retry of the first child, or the first of two parallel calls.
      ["sibling started later", here, [newTask(here), sibling("running", here, 2)], undefined],
      ["remote sibling, local child", here, [sibling("running", there), newTask(here)], undefined],
      [
        "remote sibling there",
        there,
        [sibling("waiting", there), newTask(there)],
        SHARED_ENVIRONMENT_WARNING,
      ],
      [
        "remote sibling elsewhere",
        there,
        [sibling("running", { environmentId: EnvironmentId.make("environment:mini") })],
        undefined,
      ],
      ["unreadable tasks", here, [sibling("running", here)], undefined, "records"],
      ["unreadable sibling", here, [sibling("running", here)], undefined, "shell"],
    ] as const) {
      assert.equal(
        yield* sharedCheckoutWarning(
          threadsWith(entries, unreadable ?? null),
          parentThreadId,
          newTaskId,
          checkout,
        ),
        warning,
        name,
      );
    }
  }),
);

it("puts the warning ahead of next only while the task runs", () => {
  const next = "Completion wakes this thread.";
  for (const [status, before, warning, after] of [
    ["running", next, SHARED_CHECKOUT_WARNING, `${SHARED_CHECKOUT_WARNING} ${next}`],
    ["running", undefined, SHARED_CHECKOUT_WARNING, SHARED_CHECKOUT_WARNING],
    ["running", next, undefined, next],
    ["completed", undefined, SHARED_CHECKOUT_WARNING, undefined],
  ] as const) {
    const result = { status, ...(before === undefined ? {} : { next: before }) };
    assert.equal(
      withSharedCheckoutWarning(result as unknown as OrchestratorMcpDelegateTaskResult, warning)
        .next,
      after,
    );
  }
});
