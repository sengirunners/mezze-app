/**
 * Mirrors a provider's blocking question in a thread as zm asks and answers the pending request
 * when they are decided (packages/zm-client/src/providerQuestions.ts). It reads the orchestrator's
 * domain events, as upstream's DelegatedTaskQuestionReactor does, and answers through
 * `runtime-request.respond`, the command the thread's own question form sends.
 */
import {
  CommandId,
  type OrchestrationV2DomainEvent,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import {
  makeProviderQuestions,
  type PendingQuestions,
  type ProviderQuestions,
} from "@t3tools/zm-client/providerQuestions";
import { ZmError } from "@t3tools/zm-client/schema";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import * as QuestionReviewers from "./questionReviewers.ts";
import * as ThreadAsks from "./threadAsks.ts";

const answerCommandId = (threadId: string, requestId: string) =>
  CommandId.make(`server:zm-question-answer:${threadId}:${requestId}`);

const CONTEXT_CHARS = 2000;

/** The run's messages up to the question, newest kept, for reviewers. */
const threadContext = (
  title: string,
  items: ReadonlyArray<{ readonly type: string; readonly text?: string }>,
) => {
  const messages = items
    .filter((item) => item.type === "user_message" || item.type === "assistant_message")
    .map((item) => `${item.type === "user_message" ? "User" : "Agent"}: ${item.text ?? ""}`)
    .join("\n");
  return `Thread: ${title}\n${messages.slice(-CONTEXT_CHARS)}`;
};

export const make = Effect.fn("zm.providerQuestions.make")(function* (home: string) {
  const engine = yield* Orchestrator.OrchestratorV2;
  const { zm, listAsks, workOf, newAsk } = yield* ThreadAsks.make();

  const scope = yield* Effect.scope;
  const reviewers = yield* QuestionReviewers.make();
  const questions: ProviderQuestions = yield* makeProviderQuestions({
    home,
    listAsks,
    reviewers,
    recordDecision: Effect.fn("zm.providerQuestions.recordDecision")(function* ({
      threadId,
      text,
    }) {
      const work = yield* workOf(threadId).pipe(Effect.orElseSucceed(() => undefined));
      if (!work) return;
      yield* zm([
        ...(work.project ? [`--project=${work.project}`] : []),
        "work",
        "comment",
        work.id,
        text,
      ]);
    }),
    newAsk: ({ threadId, ask }) => newAsk({ threadId, ask: ThreadAsks.forMe(ask), priority: 1 }),
    withdrawAsk: ({ id, project }) =>
      zm([...(project ? [`--project=${project}`] : []), "ask", "withdraw", id]).pipe(Effect.asVoid),
    respond: Effect.fn("zm.providerQuestions.respond")(
      function* ({ threadId, requestId, answers }) {
        const records = yield* engine.getThreadRecords(ThreadId.make(threadId), [
          "runtimeRequests",
        ]);
        const request = records.runtimeRequests.find((entry) => entry.id === requestId);
        if (request?.status !== "pending") return "gone" as const;
        yield* engine.dispatch({
          type: "runtime-request.respond",
          commandId: answerCommandId(threadId, requestId),
          threadId: ThreadId.make(threadId),
          requestId: RuntimeRequestId.make(requestId),
          answers,
        });
        return "sent" as const;
      },
      (effect, { requestId }) =>
        effect.pipe(
          Effect.mapError(
            (error) =>
              new ZmError({
                reason: "command_failed",
                message: `Could not answer request ${requestId}: ${String(error)}`,
              }),
          ),
        ),
    ),
  });
  yield* questions.restore().pipe(Effect.ignoreCause({ log: true }));

  // Runs for every domain event; all but user-input requests return at once.
  const handle = Effect.fnUntraced(
    function* (event: OrchestrationV2DomainEvent) {
      if (event.type !== "runtime-request.updated" || event.payload.kind !== "user_input") return;
      const request = event.payload;
      if (request.status !== "pending") {
        return yield* questions.closed(event.threadId, request.id);
      }
      const records = yield* engine.getThreadRecords(
        event.threadId,
        ["turnItems"],
        event.runId === undefined ? undefined : { turnItemRunId: event.runId },
      );
      // A delegated child's question goes to its parent agent first (DelegatedTaskQuestionReactor).
      if (records.thread.lineage.parentThreadId !== null) return;
      const item = records.turnItems.find(
        (entry) => entry.type === "user_input_request" && entry.requestId === request.id,
      );
      if (item?.type !== "user_input_request" || item.questions.length === 0) return;
      const pending: PendingQuestions = {
        threadId: event.threadId,
        requestId: request.id,
        questions: item.questions,
        context: threadContext(records.thread.title, records.turnItems),
      };
      if (!(yield* questions.opened(pending))) return;
      // Reviews take a minute; the event stream goes on meanwhile.
      yield* questions.review(pending).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("zm question: reviewing a provider question failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
        Effect.forkIn(scope),
      );
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("zm question: mirroring a provider question failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  yield* forkParked(
    Stream.runForEach(engine.streamDomainEvents, handle).pipe(
      Effect.catchCause((cause) => Effect.logWarning("zm question event stream failed", { cause })),
    ),
  );
  return { questions, handle };
});
