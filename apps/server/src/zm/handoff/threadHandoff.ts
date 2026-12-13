/**
 * Hand-off of a long agent-started thread to a fresh thread at a milestone (zm-eakh.16.59,
 * docs/zm/thread-handoff.md). The agent writes HANDOFF STATE on its work item and calls
 * `t3_thread_transfer` fork with `seedText`; `handOff.ts` forks the thread's setup without its
 * context and starts the fork from that text. The server only hints when it is time.
 */
import {
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { latestNativeContextUsage } from "@t3tools/provider-core/server/handoffBudget";
import * as Schema from "effect/Schema";

/** Below the 300,000 compaction budget, so a hand-off comes before compaction would. */
export const HANDOFF_CONTEXT_TOKENS = 200_000;

export const SeedText = Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(20_000)));

export const HANDOFF_TOOL_NOTE =
  " fork with `seedText`: hand off an agent-started thread at a milestone. The fork gets none of its context, its first turn starts now from `seedText` (your HANDOFF STATE comment), and the source settles.";

/** Only a thread an agent started hands off; a person's own thread never does. */
export const isHandoffThread = (
  thread: Pick<
    OrchestrationV2AppThread,
    "createdBy" | "creationSource" | "lineage" | "delegatedFrom"
  >,
): boolean =>
  thread.createdBy === "agent" &&
  thread.creationSource === "mcp" &&
  // A delegated child answers to its parent, which tracks it by thread.
  thread.lineage.relationshipToParent !== "subagent" &&
  thread.lineage.sideChat !== true &&
  thread.delegatedFrom === undefined;

export const handoffHintText = (usedTokens: number) =>
  `Mezze hand-off: this thread's context was ${usedTokens.toLocaleString("en-US")} tokens at its last turn. If this turn reaches a milestone (a child bead closes or a PR merges), hand off before you stop: post one comment headed HANDOFF STATE on your work item (goal, done, open, next step, live children and PRs), then call t3_thread_transfer with action fork and seedText set to that comment. The new thread starts from it and this one settles. Otherwise carry on.`;

/**
 * Adds the hand-off hint to a turn's server note when the thread may hand off and its context
 * at the last turn is above the threshold. Continuations and slash commands get none.
 */
export const withHandoffHint = (
  note: string,
  input: {
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "providerTurns" | "attempts" | "runs"
    >;
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly run: Pick<
      OrchestrationV2Run,
      "restartContinuationOfRunId" | "manualContinuationOfRunId"
    >;
    readonly messageText: string;
  },
): string => {
  if (
    !isHandoffThread(input.projection.thread) ||
    input.run.restartContinuationOfRunId !== undefined ||
    input.run.manualContinuationOfRunId !== undefined ||
    input.messageText.trimStart().startsWith("/")
  )
    return note;
  const usedTokens = latestNativeContextUsage(input.projection, input.providerThread)?.usage
    .usedTokens;
  if (usedTokens === undefined || usedTokens <= HANDOFF_CONTEXT_TOKENS) return note;
  return [note, handoffHintText(usedTokens)].filter((part) => part !== "").join("\n\n");
};

export const seedMessageText = (sourceThreadId: ThreadId, seedText: string) =>
  `Continue the work handed off from thread ${sourceThreadId}, which has settled. Its HANDOFF STATE:\n\n${seedText}`;
