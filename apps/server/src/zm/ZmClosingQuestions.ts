/**
 * A run that ends on a question with no card on the thread after the delay gets a Decision card
 * drafted by the closing model and filed (packages/zm-client/src/closingQuestions.ts). The agent gets no
 * notice: providers take Z3's text only as a user turn (docs/zm/questions.md).
 */
import { resolveProjectProviderInstanceEnabled, RunId, ThreadId } from "@t3tools/contracts";
import type { ClosingOperation } from "@t3tools/provider-core/server/textGenerationOperations";
import { codexModelFamily } from "@t3tools/shared/model";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import {
  CLOSING_DRAFT_JSON_SCHEMA,
  CLOSING_OWNER_JSON_SCHEMA,
  CLOSING_VERDICT_JSON_SCHEMA,
  ClosingDraft,
  closingDraftPrompt,
  ClosingOwnerVerdict,
  closingOwnerPrompt,
  ClosingVerdict,
  closingPrompt,
  makeClosingQuestions,
  namedBead,
} from "@t3tools/zm-client/closingQuestions";
import { type ZmAsk, ZmError } from "@t3tools/zm-client/schema";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { forkParked } from "../serverActivation.ts";
import * as ClaudeOneShot from "./claudeOneShot.ts";
import { withClosingModelFallback } from "./closingModelFallback.ts";
import { registerClosingQuestions } from "./settlementHold.ts";
import * as ThreadAsks from "./threadAsks.ts";

/** The Claude model that reads each closing message; `off` turns the check (and the hold) off. */
const MODEL_ENV = "Z3_CLOSING_QUESTIONS";
/** How long a thread has to get a card of its own before Z3 files the drafted one. */
const DELAY_ENV = "Z3_CLOSING_CARD_DELAY";
const DEFAULT_DELAY = Duration.minutes(10);
const decodeVerdict = Schema.decodeUnknownEffect(ClosingVerdict);
const CodexClosingVerdict = Schema.Struct({
  ...ClosingVerdict.fields,
  waitsOn: Schema.String,
  sameNeed: Schema.Boolean,
});
const decodeDraft = Schema.decodeUnknownEffect(ClosingDraft);
const decodeOwner = Schema.decodeUnknownEffect(ClosingOwnerVerdict);
const isZmError = Schema.is(ZmError);
const LATER_MESSAGES = 20;
const LUNA_MODEL = "gpt-6-luna";

const lookupError = (cause: { readonly message: string }) =>
  new ZmError({
    reason: "command_failed",
    message: `Reading the run's messages: ${cause.message}`,
  });

export const make = Effect.fn("zm.closingQuestions.make")(function* (input: {
  readonly home: string;
  readonly link: (askId: string, threadId: string) => Effect.Effect<void, ZmError>;
  /** The thread whose agent filed the ask, or that Z3 linked it to. */
  readonly threadOf: (ask: ZmAsk) => Effect.Effect<string | undefined>;
}) {
  const configured = Option.getOrUndefined(yield* Config.option(Config.String(MODEL_ENV)));
  const model = configured?.trim() || "haiku";
  if (model.toLowerCase() === "off") return undefined;
  // A setting zm cannot read must not stop the server: the default stands, with a warning.
  const delay = yield* Config.option(Config.Duration(DELAY_ENV)).pipe(
    Effect.map(Option.getOrElse(() => DEFAULT_DELAY)),
    Effect.catch((error) =>
      Effect.logWarning(`${DELAY_ENV} is not a duration (e.g. "10 minutes"); using 10 minutes`, {
        error: String(error),
      }).pipe(Effect.as(DEFAULT_DELAY)),
    ),
  );

  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sql = yield* SqlClient.SqlClient;
  const {
    zm,
    cwdOf,
    listAsks,
    workOf,
    newAsk,
    newWork,
    showAsk,
    threadAsks,
    findWork,
    similarAsks,
  } = yield* ThreadAsks.make();
  const heldWork = (threadId: string) =>
    workOf(threadId).pipe(
      Effect.mapError((error) =>
        isZmError(error) ? error : lookupError({ message: String(error) }),
      ),
    );
  const oneShot = yield* ClaudeOneShot.make();
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const fs = yield* FileSystem.FileSystem;

  const checkWithFallback = <A, S extends Schema.Top & { readonly Type: A }>(
    threadId: string,
    operation: ClosingOperation,
    schema: S & { readonly DecodingServices: never },
    request: ClaudeOneShot.ClaudeOneShotInput<A>,
  ) =>
    withClosingModelFallback(
      oneShot(request),
      Effect.gen(function* () {
        const { thread } = yield* engine.getThreadRecords(ThreadId.make(threadId), []);
        const preferences = yield* settings.getSettings;
        const instances = yield* registry.listInstances;
        for (const instance of instances) {
          const run = instance.structuredTextGeneration;
          if (
            instance.driverKind !== "codex" ||
            !instance.enabled ||
            !run ||
            !resolveProjectProviderInstanceEnabled(
              preferences,
              thread.projectId,
              instance.instanceId,
            )
          )
            continue;
          const snapshot = yield* instance.snapshot.getSnapshot;
          if (!snapshot.installed || snapshot.auth.status === "unauthenticated") continue;
          const luna = snapshot.models.find(
            (candidate) =>
              candidate.supportsTextGeneration !== false &&
              codexModelFamily(candidate.slug) === codexModelFamily(LUNA_MODEL),
          );
          if (!luna) continue;
          const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "z3-closing-luna-" });
          return yield* run({
            operation,
            cwd,
            prompt: request.prompt,
            outputSchema: schema,
            modelSelection: { instanceId: instance.instanceId, model: luna.slug },
          });
        }
        return yield* new ZmError({
          reason: "command_failed",
          message: "No enabled Codex account advertises GPT-6 Luna for this project.",
        });
      }).pipe(
        Effect.scoped,
        Effect.mapError(
          (error) =>
            new ZmError({ reason: "command_failed", message: `Codex Luna: ${error.message}` }),
        ),
      ),
    );

  const closing = yield* makeClosingQuestions({
    home: input.home,
    delay,
    listAsks,
    threadAsks,
    threadOf: input.threadOf,
    showAsk: ({ threadId, id }) => showAsk(threadId, id),
    closing: Effect.fn("zm.closingQuestions.closing")(function* ({ threadId, runId }) {
      const { thread } = yield* engine
        .getThreadRecords(ThreadId.make(threadId), [])
        .pipe(Effect.mapError((error) => lookupError({ message: String(error) })));
      // A delegated child's last message is for its parent agent, which reads it.
      if (thread.lineage.parentThreadId !== null) return undefined;
      const [agent] = yield* sql<{ readonly text: string | null }>`
        SELECT json_extract(payload_json, '$.text') AS "text"
        FROM orchestration_v2_projection_messages
        WHERE thread_id = ${threadId} AND run_id = ${runId}
          AND role = 'assistant' AND streaming = 0
        ORDER BY created_at DESC, message_id DESC LIMIT 1
      `.pipe(Effect.mapError(lookupError));
      if (!agent?.text) return undefined;
      const [user] = yield* sql<{ readonly text: string | null }>`
        SELECT json_extract(payload_json, '$.text') AS "text"
        FROM orchestration_v2_projection_messages
        WHERE thread_id = ${threadId} AND role = 'user'
        ORDER BY created_at DESC, message_id DESC LIMIT 1
      `.pipe(Effect.mapError(lookupError));
      const [run] = yield* sql<{
        readonly startedAt: string | null;
        readonly taskMessages: number | null;
        readonly personMessages: number | null;
      }>`
        SELECT MIN(created_at) AS "startedAt",
          SUM(role = 'user' AND json_extract(payload_json, '$.scheduledTaskId') IS NOT NULL)
            AS "taskMessages",
          SUM(role = 'user' AND json_extract(payload_json, '$.scheduledTaskId') IS NULL
            AND json_extract(payload_json, '$.createdBy') = 'user') AS "personMessages"
        FROM orchestration_v2_projection_messages
        WHERE thread_id = ${threadId} AND run_id = ${runId}
      `.pipe(Effect.mapError(lookupError));
      return {
        title: thread.title,
        userText: user?.text ?? "",
        agentText: agent.text,
        ...(run?.startedAt ? { startedAt: run.startedAt } : {}),
        scheduled: (run?.taskMessages ?? 0) > 0 && (run?.personMessages ?? 0) === 0,
      };
    }),
    classify: (closingInput, threadId) =>
      checkWithFallback(threadId, "closingQuestionCheck", CodexClosingVerdict, {
        label: `Closing question check (${model})`,
        model,
        subscription: true,
        jsonSchema: CLOSING_VERDICT_JSON_SCHEMA,
        decode: decodeVerdict,
        prompt: closingPrompt(closingInput),
      }),
    draftInput: Effect.fn("zm.closingQuestions.draftInput")(function* ({
      threadId,
      runId,
      question,
      refusal,
    }) {
      const { thread } = yield* engine
        .getThreadRecords(ThreadId.make(threadId), [])
        .pipe(Effect.mapError((error) => lookupError({ message: String(error) })));
      const [agent] = yield* sql<{ readonly text: string | null; readonly createdAt: string }>`
        SELECT json_extract(payload_json, '$.text') AS "text", created_at AS "createdAt"
        FROM orchestration_v2_projection_messages
        WHERE thread_id = ${threadId} AND run_id = ${runId}
          AND role = 'assistant' AND streaming = 0
        ORDER BY created_at DESC, message_id DESC LIMIT 1
      `.pipe(Effect.mapError(lookupError));
      if (!agent?.text) return undefined;
      const later = yield* sql<{ readonly role: string; readonly text: string | null }>`
        SELECT role, json_extract(payload_json, '$.text') AS "text"
        FROM orchestration_v2_projection_messages
        WHERE thread_id = ${threadId} AND created_at > ${agent.createdAt}
          AND role IN ('user', 'assistant') AND streaming = 0
        ORDER BY created_at ASC, message_id ASC LIMIT ${LATER_MESSAGES}
      `.pipe(Effect.mapError(lookupError));
      return {
        title: thread.title,
        question,
        agentText: agent.text,
        later: later
          .flatMap((row) =>
            row.text ? [`${row.role === "user" ? "Owner" : "Agent"}: ${row.text}`] : [],
          )
          .join("\n\n"),
        refusal,
      };
    }),
    draft: (draftInput, threadId) =>
      checkWithFallback(threadId, "closingCardDraft", ClosingDraft, {
        label: `Closing card draft (${model})`,
        model,
        subscription: true,
        jsonSchema: CLOSING_DRAFT_JSON_SCHEMA,
        decode: decodeDraft,
        prompt: closingDraftPrompt(draftInput),
      }),
    // A question with no work item gets one, so the card and its answer have a home: the
    // bead the thread's brief names when zm knows it, else a new item in the folder's project.
    ensureWork: Effect.fn("zm.closingQuestions.ensureWork")(function* ({ threadId, ask }) {
      // A failed lookup fails the try rather than file a second item for a held one.
      const held = yield* heldWork(threadId);
      // Saved with the draft so the card files there by project, not by the folder's mapping.
      if (held) return held;
      const [brief] = yield* sql<{ readonly text: string | null }>`
        SELECT json_extract(payload_json, '$.text') AS "text"
        FROM orchestration_v2_projection_messages
        WHERE thread_id = ${threadId} AND role = 'user'
        ORDER BY created_at ASC, message_id ASC LIMIT 1
      `.pipe(Effect.mapError(lookupError));
      const named = brief?.text ? namedBead(brief.text) : undefined;
      // Checked before it is saved as the card's work: a mistyped or foreign id would make every
      // filing fail until the slow retry.
      const item = named ? yield* findWork(threadId, named) : undefined;
      if (item) return { id: item.id, project: item.project };
      return yield* newWork({
        threadId,
        title: ask.title,
        body: `${ask.context}\n\n${ask.question}`,
      });
    }),
    similarAsks: Effect.fn("zm.closingQuestions.similarAsks")(function* ({ threadId, words }) {
      const work = yield* heldWork(threadId);
      const asks = yield* similarAsks({ threadId, words, work });
      return asks.map((ask) => ({
        id: ask.id,
        open: ask.status === "open",
        question: ask.card?.question ?? ask.body ?? "",
        answer: ask.decision?.answer ?? ask.decision?.decision,
      }));
    }),
    judgeOwner: (ownerInput, threadId) =>
      checkWithFallback(threadId, "closingOwnerJudge", ClosingOwnerVerdict, {
        label: `Closing card owner judge (${model})`,
        model,
        subscription: true,
        jsonSchema: CLOSING_OWNER_JSON_SCHEMA,
        decode: decodeOwner,
        prompt: closingOwnerPrompt(ownerInput),
      }),
    recordDecision: Effect.fn("zm.closingQuestions.recordDecision")(function* ({ threadId, text }) {
      const work = yield* heldWork(threadId);
      if (!work) return false;
      const cwd = work.project
        ? undefined
        : yield* cwdOf(threadId).pipe(Effect.orElseSucceed(() => undefined));
      yield* zm(
        [
          ...(work.project ? [`--project=${work.project}`] : []),
          "work",
          "comment",
          work.id,
          "--",
          text,
        ],
        cwd,
      );
      return true;
    }),
    newAsk: ({ threadId, ask, work, private: isPrivate }) =>
      newAsk({
        threadId,
        ask: isPrivate ? ThreadAsks.forMe(ask) : ThreadAsks.forOwners(ask),
        priority: 2,
        work,
      }),
    // Run in the thread's folder, as showAsk is: a joined project's card is withdrawn at its authority.
    withdrawAsk: Effect.fn("zm.closingQuestions.withdrawAsk")(function* ({
      threadId,
      id,
      project,
    }) {
      const cwd = yield* cwdOf(threadId).pipe(Effect.orElseSucceed(() => undefined));
      yield* zm([...(project ? [`--project=${project}`] : []), "ask", "withdraw", id], cwd);
    }),
    link: ({ askId, threadId }) => input.link(askId, threadId),
    show: Effect.fn("zm.closingQuestions.show")(
      function* ({ threadId, runId, message }) {
        const now = yield* DateTime.now;
        const thread = ThreadId.make(threadId);
        const run = RunId.make(runId);
        yield* eventSink.write({
          events: [
            {
              id: yield* ids.allocate.event({ threadId: thread }),
              type: "turn-item.updated",
              threadId: thread,
              runId: run,
              occurredAt: now,
              payload: {
                id: ids.derive.runSignalTurnItem({ runId: run, signal: "zm-closing-card" }),
                threadId: thread,
                runId: run,
                nodeId: null,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                // EventSink allocates the real position, after the run's existing items.
                ordinal: 0,
                status: "completed",
                title: "Decision card",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "system_notice",
                message,
              },
            },
          ],
        });
      },
      Effect.mapError((error) => lookupError({ message: String(error) })),
    ),
  });
  yield* registerClosingQuestions(closing);

  const scope = yield* Effect.scope;
  yield* projections
    .getSettlementCandidates()
    .pipe(Effect.flatMap(closing.catchUp), Effect.ignoreCause({ log: true }), Effect.forkIn(scope));
  // Checks take seconds; the event stream goes on meanwhile.
  yield* forkParked(
    Stream.runForEach(engine.streamDomainEvents, (event) =>
      event.type === "run.updated"
        ? closing
            .runUpdated({
              threadId: event.threadId,
              runId: event.payload.id,
              completed: event.payload.status === "completed",
            })
            .pipe(Effect.ignoreCause({ log: true }), Effect.forkIn(scope), Effect.asVoid)
        : Effect.void,
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("zm closing question event stream failed", { cause }),
      ),
    ),
  );
  return closing;
});
