// oxlint-disable effecttsgo/node-builtin-import -- a throwaway home directory for the store file.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { type ClosingVerdict, makeClosingQuestions } from "@t3tools/zm-client/closingQuestions";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { isAutoSettlementCandidate } from "../orchestration-v2/ThreadSettlementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import type * as AutomationStore from "./automations/AutomationStore.ts";
import { settleRunThread } from "./automations/settleRunThread.ts";
import { registerClosingQuestions } from "./settlementHold.ts";

const COMPLETED = DateTime.makeUnsafe("2026-11-06T22:56:36.012Z");

const candidate = {
  id: "thread-1",
  projectId: "project:test",
  branch: null,
  worktreePath: null,
  pullRequests: [],
  linkedPullRequest: null,
  branchPullRequest: null,
  createdAt: COMPLETED,
  updatedAt: COMPLETED,
  archivedAt: null,
  settledOverride: null,
  pinnedAt: null,
  autoSettleDisabledAt: null,
  snoozedUntil: null,
  snoozedAt: null,
  latestRunId: "run-1",
  latestRunRequestedAt: COMPLETED,
  latestRunStartedAt: COMPLETED,
  latestRunCompletedAt: COMPLETED,
  latestUserMessageAt: COMPLETED,
  status: "completed",
  activityRunStartedAt: null,
  activityRunStatus: null,
  pendingRuntimeRequest: null,
  pendingBackgroundTasks: [],
  pendingGuestMessageCount: 0,
  lastSnoozeWakeAt: null,
  latestUserAuthoredMessageAt: null,
} as unknown as ProjectionStore.ProjectionSettlementCandidate;

const closingWith = (verdict: ClosingVerdict) =>
  makeClosingQuestions({
    home: NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-closing-hold-")),
    delay: Duration.minutes(10),
    listAsks: Effect.succeed([]),
    threadAsks: () => Effect.succeed([]),
    threadOf: () => Effect.undefined,
    showAsk: () => Effect.undefined,
    closing: () => Effect.succeed({ title: "t", userText: "", agentText: "Want me to merge?" }),
    classify: () => Effect.succeed(verdict),
    draftInput: () => Effect.undefined,
    draft: () => Effect.die("not drafted in this test"),
    ensureWork: () => Effect.undefined,
    similarAsks: () => Effect.succeed([]),
    judgeOwner: () => Effect.die("not judged in this test"),
    recordDecision: () => Effect.succeed(false),
    newAsk: () => Effect.succeed({ id: "ask-1" }),
    withdrawAsk: () => Effect.void,
    link: () => Effect.void,
    show: () => Effect.void,
  });

it.effect("auto-settlement yields to a run that ended by asking its owner", () =>
  Effect.gen(function* () {
    const closing = yield* closingWith({ asksOwner: true, question: "Merge?", choices: [] });
    yield* registerClosingQuestions(closing);
    const nowMs = DateTime.toEpochMillis(COMPLETED) + 60_000;
    assert.isFalse(isAutoSettlementCandidate(candidate, nowMs));
    yield* closing.runUpdated({ threadId: "thread-1", runId: "run-1", completed: true });
    assert.isFalse(isAutoSettlementCandidate(candidate, nowMs));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("auto-settlement yields to a Monitor still running after the turn", () => {
  const nowMs = DateTime.toEpochMillis(COMPLETED) + 60_000;
  assert.isTrue(isAutoSettlementCandidate(candidate, nowMs));
  const watching = {
    ...candidate,
    pendingBackgroundTasks: [{ taskId: "bk1", kind: "monitor" as const }],
  };
  assert.isFalse(isAutoSettlementCandidate(watching, nowMs));
});

it.effect("a scheduled run's thread settles once its closing check finds no question", () =>
  Effect.gen(function* () {
    const closing = yield* closingWith({ asksOwner: false, question: "", choices: [] });
    yield* registerClosingQuestions(closing);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({
      message_id: "message-1",
      thread_id: "thread-1",
      run_id: null,
      node_id: null,
      role: "user",
      streaming: 0,
      created_at: "2026-11-06T22:50:00.000Z",
      updated_at: "2026-11-06T22:50:00.000Z",
      payload_json: JSON.stringify({ createdBy: "user", scheduledTaskId: "task" }),
    })}`;
    const dispatched = yield* Ref.make(0);
    const services = Layer.mergeAll(
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        getSettlementCandidates: () => Effect.succeed([candidate]),
      }),
      Layer.mock(Orchestrator.OrchestratorV2)({
        dispatch: () => Ref.update(dispatched, (count) => count + 1).pipe(Effect.as({} as never)),
      }),
    );
    const settling = yield* settleRunThread({
      id: "run:task:1",
      taskId: "task",
      threadId: "thread-1",
      status: "succeeded",
    } as AutomationStore.StoredRun).pipe(Effect.provide(services), Effect.forkChild);
    yield* closing.runUpdated({ threadId: "thread-1", runId: "run-1", completed: true });
    yield* Fiber.join(settling);
    assert.strictEqual(yield* Ref.get(dispatched), 1);
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.merge(SqlitePersistence.layerMemory, NodeServices.layer)),
  ),
);
