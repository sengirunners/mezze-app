import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  ProviderInstanceId,
  type ProviderReplayTranscript,
  type ModelSelection,
} from "@t3tools/contracts";
import { ZmSettings } from "@t3tools/provider-zm/settings";
import {
  makeZmAdapterV2,
  makeZmReplaySessions,
  withOwnerQuestionRule,
  zmAttachedSessionRef,
  ZM_DRIVER_KIND,
} from "@t3tools/provider-zm/testing";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { materializeReplayTranscriptWorkspace } from "@t3tools/provider-testing/replayTranscript";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import { provideDeterministicTestRuntime } from "../orchestration-v2/testkit/DeterministicRuntime.ts";
import { runOrchestratorV2ProviderReplayScenario } from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import type { OrchestratorV2ScenarioResult } from "../orchestration-v2/testkit/OrchestratorScenario.ts";
import type { OrchestratorV2ProviderReplayHarness } from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import {
  findReplayFixture,
  readReplayFixtureTranscript,
  runReplayFixture,
} from "../orchestration-v2/testkit/ProviderReplayFixtures.ts";
import { assertMultiTurnOutput } from "../orchestration-v2/testkit/fixtures/multi_turn/codex_output.ts";
import {
  assertAssistantTextIncludes,
  assertBaseProjection,
  assertRuntimeRequestCounts,
  assertSemanticProjectionIntegrity,
  assertTurnItemTypes,
  assertUserMessageInputIntents,
  assertUserMessagesInclude,
  assertVisibleTurnItemsMirrorLocalTurnItems,
  MESSAGE_STEERING_INITIAL_PROMPT,
  MESSAGE_STEERING_STEER_PROMPT,
  materializeFixtureInput,
  projectionFor,
  TURN_INTERRUPT_PROMPT,
} from "../orchestration-v2/testkit/fixtures/shared.ts";
import { assertSimpleOutput } from "../orchestration-v2/testkit/fixtures/simple/codex_output.ts";
import type { OrchestratorFixtureInput } from "../orchestration-v2/testkit/fixtures/shared.ts";
import {
  ZM_ACCEPT_SESSION_PROMPT,
  ZM_QUESTION_ANSWER,
  ZM_QUESTION_PROMPT,
} from "./replayPrompts.ts";
import { TOOL_CALL_DENIED_WRITE_PROMPT } from "../orchestration-v2/testkit/fixtures/tool_call_denied_write/input.ts";
import { assertToolCallReadOnlyOnRequestOutput } from "../orchestration-v2/testkit/fixtures/tool_call_read_only_on_request/output.ts";

const ZM_INSTANCE_ID = ProviderInstanceId.make("zm");
const ZM_MODEL_SELECTION = {
  instanceId: ZM_INSTANCE_ID,
  model: "claude:haiku",
} satisfies ModelSelection;
const SETTINGS = Schema.decodeSync(ZmSettings)({ enabled: true });

// Recordings hold the user's text; Z3 sends its owner-question rule ahead of a session's first
// turn, which for a session continuing another rides on its create.
const withOwnerRuleOnFirstTurn = (
  transcript: ProviderReplayTranscript,
): ProviderReplayTranscript => {
  let first = true;
  return {
    ...transcript,
    entries: transcript.entries.map((entry) => {
      if (entry.type !== "expect_outbound") return entry;
      const created = entry.frame as { readonly body?: { prompt?: unknown } };
      if (typeof created.body?.prompt === "string") {
        const prompt = withOwnerQuestionRule(created.body.prompt);
        return { ...entry, frame: { ...created, body: { ...created.body, prompt } } };
      }
      if (!first) return entry;
      const frame = entry.frame as { readonly path?: string; readonly body?: { text?: unknown } };
      if (!frame.path?.endsWith("/turn") || typeof frame.body?.text !== "string") return entry;
      first = false;
      const text = withOwnerQuestionRule(frame.body.text);
      return { ...entry, frame: { ...frame, body: { ...frame.body, text } } };
    }),
  };
};

const ZmReplayHarness: OrchestratorV2ProviderReplayHarness = {
  driver: ZM_DRIVER_KIND,
  decodeTranscript: (transcript) => Effect.succeed(transcript),
  makeProviderAdapterRegistryLayer: (transcript) =>
    ProviderAdapterRegistry.layerFromAdaptersEffect(
      Effect.gen(function* () {
        return [
          yield* makeZmAdapterV2({
            instanceId: ZM_INSTANCE_ID,
            settings: SETTINGS,
            sessions: makeZmReplaySessions(withOwnerRuleOnFirstTurn(transcript)),
          }),
        ];
      }),
    ).pipe(
      Layer.provide(
        Layer.mergeAll(TestProviderHost.layer(), IdAllocator.layer).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
};

/** zm keeps one turn open across a steer, so the run has one provider turn. */
function assertZmMessageSteeringOutput(
  result: OrchestratorV2ScenarioResult,
  transcript: ProviderReplayTranscript,
) {
  assertBaseProjection({ result, transcript, runCount: 1, runStatuses: ["completed"] });
  const projection = projectionFor(result, transcript.scenario);
  assertSemanticProjectionIntegrity(projection);
  assertVisibleTurnItemsMirrorLocalTurnItems(projection);
  assertTurnItemTypes(projection, ["user_message", "assistant_message"]);
  assertRuntimeRequestCounts(projection, { total: 0 });
  assertUserMessagesInclude(projection, [
    MESSAGE_STEERING_INITIAL_PROMPT,
    MESSAGE_STEERING_STEER_PROMPT,
  ]);
  assertUserMessageInputIntents(projection, ["turn_start", "steer"]);
  assertAssistantTextIncludes(projection, "steering fixture observed");
  assert.lengthOf(projection.providerTurns, 1, "a steer must not start a provider turn");
}

/** zm stops the running command and ends the turn interrupted; nothing is left open. */
function assertZmTurnInterruptOutput(
  result: OrchestratorV2ScenarioResult,
  transcript: ProviderReplayTranscript,
) {
  assertBaseProjection({ result, transcript, runCount: 1, runStatuses: ["interrupted"] });
  const projection = projectionFor(result, transcript.scenario);
  assertSemanticProjectionIntegrity(projection);
  assertVisibleTurnItemsMirrorLocalTurnItems(projection);
  assertUserMessagesInclude(projection, [TURN_INTERRUPT_PROMPT]);
  assertTurnItemTypes(projection, [
    "user_message",
    "command_execution",
    "run_interrupt_request",
    "run_interrupt_result",
  ]);
  const command = projection.turnItems.find((item) => item.type === "command_execution");
  assert.notEqual(command?.status, "running", "the stopped command must not stay running");
  assert.equal(projection.providerThreads[0]?.status, "idle");
  assert.equal(projection.providerTurns[0]?.status, "interrupted");
}

/** A declined write reaches zm as `decline`, and the agent goes on without it. */
function assertZmDeniedWriteOutput(
  result: OrchestratorV2ScenarioResult,
  transcript: ProviderReplayTranscript,
) {
  assertBaseProjection({ result, transcript, runCount: 1, runStatuses: ["completed"] });
  const projection = projectionFor(result, transcript.scenario);
  assertSemanticProjectionIntegrity(projection);
  assertVisibleTurnItemsMirrorLocalTurnItems(projection);
  assertUserMessagesInclude(projection, [TOOL_CALL_DENIED_WRITE_PROMPT]);
  assert.lengthOf(projection.runtimeRequests, 1);
  const [request] = projection.runtimeRequests;
  assert.equal(request?.kind, "file-change");
  assert.equal(request?.status, "resolved");
  assert.equal(request?.decision, "decline");
  const writes = projection.turnItems.filter((item) => item.type === "file_change");
  assert.deepEqual(
    writes.map((item) => item.status),
    ["failed"],
  );
  assertAssistantTextIncludes(projection, "write permission denied");
}

/** zm asks Claude's AskUserQuestion as a question approval; T3's free-text answer reaches it. */
function assertZmQuestionOutput(
  result: OrchestratorV2ScenarioResult,
  transcript: ProviderReplayTranscript,
) {
  assertBaseProjection({ result, transcript, runCount: 1, runStatuses: ["completed"] });
  const projection = projectionFor(result, transcript.scenario);
  assertSemanticProjectionIntegrity(projection);
  assert.lengthOf(projection.runtimeRequests, 1);
  const [request] = projection.runtimeRequests;
  assert.equal(request?.kind, "user_input");
  assert.equal(request?.status, "resolved");
  assertAssistantTextIncludes(projection, `you picked ${ZM_QUESTION_ANSWER}`);
}

/** One answer for the session covers the turn's later writes: zm asks once. */
function assertZmAcceptSessionOutput(
  result: OrchestratorV2ScenarioResult,
  transcript: ProviderReplayTranscript,
) {
  assertBaseProjection({ result, transcript, runCount: 1, runStatuses: ["completed"] });
  const projection = projectionFor(result, transcript.scenario);
  assertSemanticProjectionIntegrity(projection);
  assert.lengthOf(projection.runtimeRequests, 1);
  assert.equal(projection.runtimeRequests[0]?.decision, "acceptForSession");
  assert.deepEqual(
    projection.turnItems.filter((item) => item.type === "file_change").map((item) => item.status),
    ["completed", "completed"],
  );
  assertAssistantTextIncludes(projection, "both written");
}

/**
 * Another agent on a zm thread is one provider switch: a new zm session that zm hands the
 * old one's history (continue_from), never T3's own handoff, and the old session is stopped.
 */
function assertZmAgentSwitchOutput(
  result: OrchestratorV2ScenarioResult,
  transcript: ProviderReplayTranscript,
) {
  assertBaseProjection({
    result,
    transcript,
    runCount: 2,
    runStatuses: ["completed", "completed"],
  });
  const projection = projectionFor(result, transcript.scenario);
  assertSemanticProjectionIntegrity(projection);
  assertAssistantTextIncludes(projection, "first fixture turn complete");
  assertAssistantTextIncludes(projection, "second fixture turn complete");
  assert.lengthOf(projection.providerThreads, 1, "the switch stays in one zm provider thread");
  assert.deepEqual(projection.providerThreads[0]?.handoffIds, []);
  assert.equal(
    projection.providerThreads[0]?.status,
    "idle",
    "the old session's stop is not heard",
  );
  assert.equal(projection.thread.modelSelection.model, "codex");
}

const CASES: ReadonlyArray<{
  readonly scenario: string;
  /** zm-only scenarios; the rest use the shared fixture of the same name. */
  readonly buildInput?: () => OrchestratorFixtureInput;
  readonly assertOutput: (
    result: OrchestratorV2ScenarioResult,
    transcript: ProviderReplayTranscript,
  ) => void;
}> = [
  { scenario: "simple", assertOutput: assertSimpleOutput },
  { scenario: "multi_turn", assertOutput: assertMultiTurnOutput },
  { scenario: "message_steering", assertOutput: assertZmMessageSteeringOutput },
  { scenario: "turn_interrupt", assertOutput: assertZmTurnInterruptOutput },
  {
    scenario: "tool_call_read_only_on_request",
    assertOutput: assertToolCallReadOnlyOnRequestOutput,
  },
  { scenario: "tool_call_denied_write", assertOutput: assertZmDeniedWriteOutput },
  {
    scenario: "agent_switch",
    buildInput: () => ({
      steps: [
        { type: "message", text: "Respond with exactly: first fixture turn complete" },
        { type: "set_model", model: "codex" },
        { type: "message", text: "Respond with exactly: second fixture turn complete" },
      ],
    }),
    assertOutput: assertZmAgentSwitchOutput,
  },
  {
    scenario: "zm_question",
    buildInput: () => ({
      steps: [
        { type: "message", text: ZM_QUESTION_PROMPT },
        { type: "answer_next_user_input_request", answers: { answer: ZM_QUESTION_ANSWER } },
      ],
    }),
    assertOutput: assertZmQuestionOutput,
  },
  {
    scenario: "zm_accept_session",
    buildInput: () => ({
      steps: [
        { type: "message", text: ZM_ACCEPT_SESSION_PROMPT },
        { type: "approve_next_runtime_request", decision: "acceptForSession" },
      ],
    }),
    assertOutput: assertZmAcceptSessionOutput,
  },
];

describe("zm replay fixtures", () => {
  it.effect.each(CASES)(
    "runs $scenario/zm through OrchestratorV2",
    ({ scenario, buildInput, assertOutput }) => {
      const input = buildInput ?? findReplayFixture(scenario)?.buildInput;
      assert.isDefined(input, `no shared fixture named ${scenario}`);
      return runReplayFixture({
        fixtureName: scenario,
        buildInput: input,
        driver: {
          driver: ZM_DRIVER_KIND,
          transcriptFile: new URL(`./fixtures/${scenario}/zm_transcript.ndjson`, import.meta.url),
          modelSelection: ZM_MODEL_SELECTION,
          assertOutput,
        },
        harness: ZmReplayHarness,
        materializeWorkspace: (transcript, workspace) =>
          Effect.succeed(materializeReplayTranscriptWorkspace(transcript, workspace)),
      }).pipe(Effect.provide(NodeCrypto.layerSecureRandom));
    },
  );
});

describe("zm sessions T3 did not start", () => {
  it.effect(
    "an attached session's turns arrive as one run each, without starting or stopping it",
    () =>
      Effect.gen(function* () {
        const transcript = yield* readReplayFixtureTranscript(
          new URL("./fixtures/attach_session/zm_transcript.ndjson", import.meta.url),
        );
        const workspace = yield* checkpointWorkspace("attach_session", undefined);
        const materialized = yield* materializeFixtureInput({
          scenario: "attach_session",
          fixtureInput: {
            steps: [
              { type: "message", text: "Attach zmt4/5beda3a6" },
              { type: "await_run_status", targetRunIndex: 3, status: "completed" },
            ],
          },
          driver: ZM_DRIVER_KIND,
          modelSelection: ZM_MODEL_SELECTION,
        }).pipe(
          Effect.provide(IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom))),
          provideDeterministicTestRuntime,
        );
        const imported = (command: (typeof materialized.commands)[number]) =>
          command.type === "thread.create"
            ? {
                ...command,
                importedNativeThread: {
                  ref: {
                    driver: ZM_DRIVER_KIND,
                    nativeId: zmAttachedSessionRef("zmt4/5beda3a6"),
                    strength: "strong" as const,
                  },
                },
              }
            : command;
        const result = yield* runOrchestratorV2ProviderReplayScenario(
          {
            name: "attach_session/zm",
            transcript,
            commands: materialized.commands.map(imported),
            steps: materialized.steps.map((step) =>
              step.type === "dispatch" ? { ...step, command: imported(step.command) } : step,
            ),
            projectionThreadIds: materialized.projectionThreadIds,
            runtimePolicyOverride: { cwd: workspace },
          },
          ZmReplayHarness,
          // Continuations dispatch only to an enabled instance, and zm is not a default one.
          {
            settings: {
              providerInstances: { [ZM_INSTANCE_ID]: { driver: ZM_DRIVER_KIND, enabled: true } },
            },
          },
        ).pipe(provideDeterministicTestRuntime);

        const projection = projectionFor(result, "attach_session/zm");
        assertSemanticProjectionIntegrity(projection);
        assert.deepEqual(
          projection.runs.map((run) => run.status),
          ["completed", "completed", "completed"],
        );
        // Each turn zm ran before the attach arrives as its own run, led by zm's recorded prompt.
        const prompts = projection.runs.map(
          (run) => projection.messages.find((message) => message.id === run.userMessageId)?.text,
        );
        assert.deepEqual(prompts.slice(1), [
          "Respond with exactly: first fixture turn complete",
          "Respond with exactly: second fixture turn complete",
        ]);
        assertAssistantTextIncludes(projection, "first fixture turn complete");
        assertAssistantTextIncludes(projection, "second fixture turn complete");
        assert.equal(
          projection.providerThreads[0]?.nativeThreadRef?.nativeId,
          zmAttachedSessionRef("zmt4/5beda3a6"),
        );
      }).pipe(Effect.scoped),
  );
});
