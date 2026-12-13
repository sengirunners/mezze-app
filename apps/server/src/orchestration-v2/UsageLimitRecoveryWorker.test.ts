import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import { limitSwitchCommand } from "./UsageLimitRecoveryWorker.ts";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    const queries = yield* Queue.unbounded<number>();
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
                Effect.as([]),
              ),
            // One armed thread resets at 60s.
            getLimitRecoveryWakeAt: (now) =>
              Effect.succeed(
                DateTime.toEpochMillis(now) < startMs + 60_000 ? startMs + 60_000 : null,
              ),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({}),
          Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.fromQueue(events),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);
      yield* Queue.offer(events, {
        type: "turn-item.updated",
        payload: { type: "assistant_message" },
      } as never);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
      yield* TestClock.adjust("5 seconds");
      // A streaming item at 90s does not wake it; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(layer));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    projectId: ProjectId.make("project:limited"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("claude_work"),
      model: "claude-opus-5-5",
    },
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });
});

describe("limitSwitchCommand", () => {
  const claude = (
    id: string,
    usedPercent: number,
    checkedAt = "2026-10-19T11:00:00.000Z",
    driver = "claudeAgent",
  ): ServerProvider => ({
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-19T11:00:00.000Z",
    models: [{ slug: "claude-opus-5-5", name: "Opus 5.5", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent }],
    },
  });
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    fallbackToAvailableAccounts: true,
    providerInstances: {
      [ProviderInstanceId.make("claude_work")]: {
        driver: ProviderDriverKind.make("claudeAgent"),
        enabled: true,
      },
      [ProviderInstanceId.make("claude_personal")]: {
        driver: ProviderDriverKind.make("claudeAgent"),
        enabled: true,
      },
    },
  };
  // Z3: the usage refresh after the failure must show the account spent.
  const refreshedAt = "2026-10-19T11:59:30.000Z";
  const providers = [claude("claude_work", 100, refreshedAt), claude("claude_personal", 20)];
  const input = { providers, settings, nowMs, limitedUntil: new Map<string, number>() };
  const justLimited = failedThread(60_000, -HOUR_MS);

  it("continues the same model on another account with usage left", () => {
    assert.deepInclude(limitSwitchCommand(justLimited, input), {
      type: "message.dispatch",
      manualContinuationOfRunId: RunId.make("run:limited"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("claude_personal"),
        model: "claude-opus-5-5",
      },
    });
  });

  it.each([
    ["the setting is off", justLimited, { ...input, settings: DEFAULT_SERVER_SETTINGS }],
    ["the limit was hit long ago", failedThread(HOUR_MS, -HOUR_MS), input],
    [
      "the other account hit its own limit here and has not reset",
      justLimited,
      {
        ...input,
        limitedUntil: new Map([[ProviderInstanceId.make("claude_personal"), nowMs + HOUR_MS]]),
      },
    ],
    [
      "Z3: a bare 429 left the account's refreshed bars below 100%",
      justLimited,
      {
        ...input,
        providers: [claude("claude_work", 40, refreshedAt), claude("claude_personal", 20)],
      },
    ],
    [
      "Z3: no usage refresh landed since the failure",
      justLimited,
      { ...input, providers: [claude("claude_work", 100), claude("claude_personal", 20)] },
    ],
    [
      "Z3: the thread runs on zm, which has no other agent",
      justLimited,
      {
        ...input,
        providers: [claude("claude_work", 100, refreshedAt, "zm"), claude("claude_personal", 20)],
      },
    ],
  ])("waits when %s", (_name, thread, options) => {
    assert.isNull(limitSwitchCommand(thread, options));
  });

  it("Z3: moves a limited zm thread to the instance's other agent, never back while it is limited", () => {
    const instanceId = ProviderInstanceId.make("claude_work");
    const zm: ServerProvider = {
      ...claude("claude_work", 0, refreshedAt, "zm"),
      usageLimits: undefined,
      models: ["claude", "claude:opus", "codex"].map((slug) => ({
        slug,
        name: slug,
        isCustom: false,
        capabilities: null,
      })),
    };
    const zmInput = { ...input, providers: [zm] };
    const onClaude = { ...justLimited, modelSelection: { instanceId, model: "claude:opus" } };
    assert.deepInclude(limitSwitchCommand(onClaude, zmInput), {
      type: "message.dispatch",
      modelSelection: { instanceId, model: "codex" },
    });
    const onCodex = { ...justLimited, modelSelection: { instanceId, model: "codex" } };
    const claudeLimited = new Map([[`${instanceId}#claude`, nowMs + HOUR_MS]]);
    assert.isNull(limitSwitchCommand(onCodex, { ...zmInput, limitedUntil: claudeLimited }));
    assert.isNull(limitSwitchCommand(onClaude, { ...zmInput, settings: DEFAULT_SERVER_SETTINGS }));
  });

  it.effect("never switches to an account that just failed its own usage limit", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(nowMs);
      // Grok's bars said 10% while its credit balance was spent (2026-11-23).
      const grokLimited: ProjectionStore.ProjectionLimitRecoveryCandidate = {
        ...failedThread(30_000, 0),
        id: ThreadId.make("thread:grok-limited"),
        modelSelection: { instanceId: ProviderInstanceId.make("grok"), model: "grok-4.7" },
        usageLimitResetAt: null,
        latestRunId: RunId.make("run:grok-limited"),
      };
      const outcomes = yield* Queue.unbounded<string>();
      const layer = UsageLimitRecoveryWorker.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Scheduler.layer,
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getLimitRecoveryCandidates: () => Effect.succeed([grokLimited, justLimited]),
              getLimitRecoveryWakeAt: () => Queue.offer(outcomes, "idle").pipe(Effect.as(null)),
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              dispatch: (command) =>
                Queue.offer(
                  outcomes,
                  command.type === "message.dispatch"
                    ? `switch:${command.modelSelection?.instanceId}`
                    : command.type,
                ).pipe(Effect.as(undefined as never)),
            }),
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Effect.succeed([
                claude("claude_work", 100, refreshedAt),
                claude("grok", 10, refreshedAt, "grok"),
              ]),
              streamChanges: Stream.never,
            }),
            Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.never }),
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed({
                ...settings,
                providerInstances: {
                  ...settings.providerInstances,
                  [ProviderInstanceId.make("grok")]: {
                    driver: ProviderDriverKind.make("grok"),
                    enabled: true,
                  },
                },
                autoResumeLimitedThreads: false,
                snoozeLimitedThreads: false,
              }),
              streamChanges: Stream.never,
            }),
          ),
        ),
      );
      yield* Queue.take(outcomes).pipe(
        Effect.tap((outcome) => Effect.sync(() => assert.equal(outcome, "idle"))),
        Effect.provide(layer),
      );
    }),
  );
});
