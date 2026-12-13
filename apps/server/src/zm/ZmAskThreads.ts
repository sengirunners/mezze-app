/**
 * Sends answered zm asks, and Team chat replies to ended agents' reports, into the agent's T3
 * thread (askThreads.ts, reportReplies.ts) through upstream's public thread message path, under a
 * command id fixed per ask or reply, so the command receipt keeps it to one send across restarts.
 */
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts";
import {
  makeAskThreads,
  registerAskThreads,
  type AskDelivery,
} from "@t3tools/zm-client/askThreads";
import { makeReportReplies, registerReportReplies } from "@t3tools/zm-client/reportReplies";
import { type ZmAsk, ZmAskList, ZmError, ZmSessionShow } from "@t3tools/zm-client/schema";
import { runZmJson } from "@t3tools/zm-client/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ThreadAsks from "./threadAsks.ts";
import * as ZmClosingQuestions from "./ZmClosingQuestions.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as KeyGroups from "./keyGroups/KeyGroups.ts";
import * as ZmProviderQuestions from "./ZmProviderQuestions.ts";
import * as ZmLanes from "./lanes/ZmLanes.ts";
import { isLaneAsk } from "@t3tools/zm-client/lanes";
import { registerLaneAsks } from "@t3tools/zm-client/laneAsks";
import { isProviderQuestionAsk } from "@t3tools/zm-client/providerQuestions";
import { devSeedTime } from "@t3tools/zm-client/devSeed";

const LOOK_EVERY = "30 seconds";

// The thread can never take this answer: it is gone, or the send was refused for good.
const GONE_TAGS = new Set([
  "ThreadManagementThreadNotFoundError",
  "ThreadManagementThreadArchivedError",
  "OrchestratorCommandPreviouslyRejectedError",
  "OrchestratorCommandIdConflictError",
]);

const tagOf = (error: unknown) =>
  typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : "";

const askAnswerCommandId = (askId: string) => CommandId.make(`server:zm-ask-answer:${askId}`);
const reportReplyCommandId = (replyId: string) =>
  CommandId.make(`server:zm-report-reply:${replyId}`);

/**
 * The thread (and its project) whose provider thread has this native session id. A thread
 * created before `seededAt` is a dev seed's copy of a real one, and takes no answers.
 */
export const threadForNativeId = Effect.fn("zm.askThreads.threadForNativeId")(function* (
  nativeId: string,
  seededAt?: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly threadId: string; readonly projectId: string }>`
    SELECT DISTINCT t.thread_id AS "threadId", t.project_id AS "projectId"
    FROM orchestration_v2_projection_provider_threads p
    JOIN orchestration_v2_projection_threads t ON t.thread_id = p.thread_id
    WHERE json_extract(p.payload_json, '$.nativeThreadRef.nativeId') = ${nativeId}
      AND t.deleted_at IS NULL
      AND (${seededAt ?? null} IS NULL OR t.created_at >= ${seededAt ?? null})
    LIMIT 2
  `;
  return rows.length === 1 ? rows[0] : undefined;
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const sql = yield* SqlClient.SqlClient;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const provide = Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner);
    const projectOf = new Map<string, string>();
    const { findAsk } = yield* ThreadAsks.make();
    const seededAt = yield* devSeedTime(config.baseDir);

    // A mirrored provider question answers its request, and a lane files work, never the
    // thread's chat.
    const forChat = (ask: ZmAsk) => !isProviderQuestionAsk(ask) && !isLaneAsk(ask);
    const session = (address: string) =>
      runZmJson(["session", "show", address, "--json"], ZmSessionShow).pipe(
        provide,
        // zm forgets ended sessions; that one is simply not a thread here.
        Effect.catchTags({
          ZmError: (error) =>
            error.reason === "command_failed" ? Effect.undefined : Effect.fail(error),
        }),
      );
    /** Sends text into a thread once per command id: a steer while it runs, else a new turn. */
    const sendOnce = Effect.fn("zm.sendToThreadOnce")(
      function* (input: {
        readonly key: string;
        readonly commandId: CommandId;
        readonly threadId: string;
        readonly text: string;
      }) {
        const projectId =
          projectOf.get(input.threadId) ??
          (yield* threads
            .getThreadRecords(ThreadId.make(input.threadId), [])
            .pipe(Effect.map((records) => records.thread.projectId)));
        yield* threads.sendToThread({
          projectId: ProjectId.make(projectId),
          commandId: input.commandId,
          threadId: ThreadId.make(input.threadId),
          messageId: MessageId.make(`message:${input.key}`),
          text: input.text,
          attachments: [],
          mode: "auto",
          createdBy: "user",
          creationSource: "server",
        });
        return "sent" as AskDelivery;
      },
      (effect, { threadId }) =>
        effect.pipe(
          Effect.catch((error) =>
            GONE_TAGS.has(tagOf(error))
              ? Effect.succeed<AskDelivery>("gone")
              : Effect.fail(
                  new ZmError({
                    reason: "command_failed",
                    message: `Could not send to thread ${threadId}: ${tagOf(error) || String(error)}`,
                  }),
                ),
          ),
        ),
    );
    const askThreads = yield* makeAskThreads({
      home: config.baseDir,
      listAsks: runZmJson(["ask", "ls", "--json"], ZmAskList).pipe(
        provide,
        Effect.map((asks) => asks.filter(forChat)),
      ),
      findAsk: ({ askId, threadId }) =>
        findAsk(threadId, askId).pipe(
          Effect.map((ask) => (ask !== undefined && forChat(ask) ? ask : undefined)),
        ),
      session,
      threadForNativeId: (nativeId) =>
        threadForNativeId(nativeId, seededAt).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.map((row) => {
            if (row === undefined) return undefined;
            projectOf.set(row.threadId, row.projectId);
            return row.threadId;
          }),
          Effect.catchCause((cause) =>
            Effect.logWarning("zm ask: thread lookup failed", { cause }).pipe(Effect.as(undefined)),
          ),
        ),
      deliver: Effect.fn("zm.askThreads.deliver")(function* ({ askId, threadId, text }) {
        return yield* sendOnce({
          key: `zm-ask-answer:${askId}`,
          commandId: askAnswerCommandId(askId),
          threadId,
          text,
        });
      }),
    });
    // A Team chat reply to an ended agent's report resumes its thread.
    const reportReplies = yield* makeReportReplies({
      home: config.baseDir,
      sessionState: (address) =>
        runZmJson(["session", "show", address, "--json"], ZmSessionShow).pipe(
          provide,
          Effect.map((shown) => shown.state),
        ),
      threadOfSession: askThreads.threadOfSession,
      deliver: Effect.fn("zm.reportReplies.deliver")(function* ({ replyId, threadId, text }) {
        return yield* sendOnce({
          key: `zm-report-reply:${replyId}`,
          commandId: reportReplyCommandId(replyId),
          threadId,
          text,
        });
      }),
    });
    registerReportReplies(config.baseDir, reportReplies);
    // Provider questions mirrored as asks answer their request, not the thread's chat.
    const { questions } = yield* ZmProviderQuestions.make(config.baseDir);
    // Live lanes' suggestions file and dispatch work when answered Start.
    const lanes = yield* ZmLanes.makeStore(config.baseDir);
    registerLaneAsks(config.baseDir, lanes);
    const threadOf = (askId: string) =>
      askThreads.threadOf(askId) ?? questions.threadOf(askId) ?? lanes.threadOf(askId);
    // A run that ends on a question nobody files gets a drafted Decision, and holds settlement.
    // Its "card on the thread" is one the agent filed, or Z3 linked; lane suggestions are not.
    const closing = yield* ZmClosingQuestions.make({
      home: config.baseDir,
      link: askThreads.link,
      threadOf: (ask) => {
        const question = questions.threadOf(ask.id);
        return question !== undefined ? Effect.succeed(question) : askThreads.threadOfAsk(ask);
      },
    });
    // One failing look must not hold up the others.
    const tickAll = () =>
      Effect.forEach(
        [
          askThreads.tick,
          questions.tick,
          lanes.tick,
          reportReplies.tick,
          ...(closing ? [closing.tick] : []),
        ],
        (look) => look().pipe(Effect.ignoreCause({ log: true })),
        { discard: true },
      );
    registerAskThreads(config.baseDir, {
      tick: tickAll,
      link: askThreads.link,
      threadOf,
    });
    yield* forkParked(
      tickAll().pipe(Effect.ignoreCause({ log: true }), Effect.repeat(Schedule.spaced(LOOK_EVERY))),
    );
  }),
).pipe(
  Layer.provide(ProjectionStore.layer),
  Layer.provide(KeyGroups.layerLive),
  // The closing-question line in a thread is a turn item, written as the runtime writes them.
  Layer.provide(Layer.mergeAll(RuntimeLayer.layerEventSink, IdAllocator.layer)),
);
