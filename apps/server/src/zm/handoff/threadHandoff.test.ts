import { expect, it } from "@effect/vitest";
import {
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  ProviderInstanceId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";

import { HANDOFF_CONTEXT_TOKENS, withHandoffHint } from "./threadHandoff.ts";

const threadId = ThreadId.make("handoff-thread");
const providerThread = {
  id: ProviderThreadId.make("provider-thread"),
  nativeThreadRef: { nativeId: "native-1" },
} as OrchestrationV2ProviderThread;
const runId = RunId.make("run-1");
const attemptId = RunAttemptId.make("attempt-1");
const nodeId = NodeId.make("node-1");

const agentThread = {
  id: threadId,
  createdBy: "agent",
  creationSource: "mcp",
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
} as OrchestrationV2AppThread;

const hint = (input: {
  readonly usedTokens: number;
  readonly thread?: Partial<OrchestrationV2AppThread>;
  readonly run?: Partial<OrchestrationV2Run>;
  readonly messageText?: string;
  readonly note?: string;
}) =>
  withHandoffHint(input.note ?? "", {
    projection: {
      thread: { ...agentThread, ...input.thread },
      runs: [
        {
          id: runId,
          modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "m" },
        },
      ] as Array<OrchestrationV2Run>,
      attempts: [
        {
          id: attemptId,
          runId,
          nativeThreadId: "native-1",
          providerThreadId: providerThread.id,
          rootNodeId: nodeId,
        },
      ] as Array<OrchestrationV2RunAttempt>,
      providerTurns: [
        {
          providerThreadId: providerThread.id,
          runAttemptId: attemptId,
          nodeId,
          tokenUsage: { usedTokens: input.usedTokens, updatedAt: "2026-11-19T00:00:00.000Z" },
        },
      ] as Array<OrchestrationV2ProviderTurn>,
    },
    providerThread,
    run: input.run ?? {},
    messageText: input.messageText ?? "Child bead closed.",
  });

const above = HANDOFF_CONTEXT_TOKENS + 1;

it.each([
  ["at the threshold", { usedTokens: HANDOFF_CONTEXT_TOKENS }],
  [
    "a person's own thread",
    { usedTokens: above, thread: { createdBy: "user", creationSource: "web" } },
  ],
  [
    "an agent thread a person's client made",
    { usedTokens: above, thread: { creationSource: "web" } },
  ],
  [
    "a delegated child",
    {
      usedTokens: above,
      thread: {
        lineage: {
          parentThreadId: threadId,
          relationshipToParent: "subagent",
          rootThreadId: threadId,
        },
      },
    },
  ],
  ["a slash command", { usedTokens: above, messageText: " /compact" }],
  ["a restart continuation", { usedTokens: above, run: { restartContinuationOfRunId: runId } }],
] as const)("adds no hand-off hint for %s", (_, input) => {
  expect(hint(input)).toBe("");
});

it("hints an agent-started thread above the threshold, after the turn's other note", () => {
  const text = hint({ usedTokens: 250_000, note: "Note: restarted." });
  expect(text.startsWith("Note: restarted.\n\nMezze hand-off: ")).toBe(true);
  expect(text).toContain("250,000 tokens");
  expect(text).toContain("seedText");
});
