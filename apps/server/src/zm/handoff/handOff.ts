import {
  CommandId,
  MessageId,
  type OrchestrationV2AppThread,
  OrchestratorMcpFailure,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import {
  isThreadManagementError,
  threadManagementFailure,
} from "../../mcp/OrchestratorMcpService.ts";
import { dispatchFailure } from "../../mcp/threadAccess.ts";
import type * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { isHandoffThread, seedMessageText } from "./threadHandoff.ts";

const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/**
 * Forks `source` with no context, starts the fork's first turn from `seedText`, and settles
 * `source` at its turn end. Only `source`'s own agent may ask. Command ids derive from `commandId`.
 */
export const handOffThread = Effect.fn("zm.threadHandoff.handOffThread")(function* (input: {
  readonly action: string;
  readonly threads: ThreadManagement.ThreadManagementService["Service"];
  readonly source: OrchestrationV2AppThread;
  readonly callerThreadId: ThreadId | undefined;
  readonly commandId: CommandId;
  readonly seedText: string;
  readonly title?: string | undefined;
}) {
  if (input.action !== "fork") return yield* refused("`seedText` is only for action fork.");
  if (!isHandoffThread(input.source)) {
    return yield* refused(
      "Only a thread an agent started can hand off; a person's own thread, a delegated child or a side chat cannot.",
    );
  }
  if (input.callerThreadId !== input.source.id) {
    return yield* refused(
      "A thread hands off only itself: call this from the thread that hands off.",
    );
  }
  const targetThreadId = ThreadId.make(`${input.commandId}:fork`);
  // Each call forks anew, so a failure after the fork says what exists instead of inviting a retry.
  const afterFork = (failure: OrchestratorMcpFailure, state: string) =>
    new OrchestratorMcpFailure({ code: failure.code, message: `${failure.message} ${state}` });
  const fork = yield* input.threads
    .dispatch({
      type: "thread.fork",
      commandId: input.commandId,
      sourceThreadId: input.source.id,
      targetThreadId,
      sourcePoint: { type: "latest_stable" },
      freshContext: true,
      ...(input.title === undefined ? {} : { title: input.title }),
      createdBy: "agent",
      creationSource: "mcp",
    })
    .pipe(Effect.mapError(dispatchFailure));
  yield* input.threads
    .sendToThread({
      projectId: input.source.projectId,
      commandId: CommandId.make(`${input.commandId}:seed`),
      threadId: targetThreadId,
      messageId: MessageId.make(`${input.commandId}:seed`),
      senderThreadId: input.source.id,
      text: seedMessageText(input.source.id, input.seedText),
      attachments: [],
      mode: "auto",
      createdBy: "agent",
      creationSource: "mcp",
    })
    .pipe(
      Effect.mapError((error) =>
        afterFork(
          isThreadManagementError(error) ? threadManagementFailure(error) : dispatchFailure(error),
          `Fork ${targetThreadId} exists but did not start: send it the seed instead of forking again.`,
        ),
      ),
    );
  yield* input.threads
    .settleThread({
      threadId: input.source.id,
      commandId: CommandId.make(`${input.commandId}:settle`),
      byOwnAgent: true,
    })
    .pipe(
      Effect.mapError((error) =>
        afterFork(
          dispatchFailure(error),
          `Fork ${targetThreadId} has started from the seed; do not fork again. This thread did not settle: stop here.`,
        ),
      ),
    );
  return { sequence: fork.sequence, targetThreadId };
});
