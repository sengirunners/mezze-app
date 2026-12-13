import {
  type NodeId,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderFailureClass,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  type OrchestrationV2TurnItemStatus,
  type PlanId,
  type ProviderApprovalDecision,
  type ProviderApprovalOption,
  type ProviderInstanceId,
  type ProviderRequestKind,
  type RuntimeRequestId,
} from "@t3tools/contracts";
import {
  type ZmAgentCapabilities,
  type ZmAgentEvent,
  type ZmAnswerBody,
  type ZmCreatePipeSession,
  type ZmPipeSession,
  type ZmSessionError,
  type ZmSessions,
  type ZmTurnBody,
} from "@t3tools/zm-client/sessions";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { providerMessageTextWithAttachmentPaths } from "@t3tools/provider-core/server/attachmentPrompt";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { ZM_OWNER_QUESTION_RULE } from "@t3tools/provider-core/server/orchestrationInstructions";
import type { ZmSettings } from "../settings.ts";
import { parseZmModel, ZM_DRIVER_KIND } from "./models.ts";

/**
 * What every zm structured session can do. Per-session flags narrow to the capabilities its
 * adapter declared (`sessionCapabilities`). Rollback, fork and compaction wait for zm-eakh.3.5.
 */

/** The first turn's text with Z3's owner-question rule ahead of it. */
// Native slash commands must stay at the start of the text.
export const withOwnerQuestionRule = (text: string) =>
  text.trimStart().startsWith("/")
    ? text
    : `<z3_instructions>\n${ZM_OWNER_QUESTION_RULE}\n</z3_instructions>\n\n${text}`;

export const ZM_PROVIDER_CAPABILITIES = {
  runtimePolicy: { enforcement: "native" },
  sessions: {
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: true,
    supportsProviderSwitchingViaHandoff: true,
    supportsRuntimeModeSwitchInSession: false,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canCreateEmptyThread: true,
    canReadThreadSnapshot: false,
    canRollbackThread: false,
    canForkThread: false,
    canForkFromTurn: false,
    canForkFromSubagentThread: false,
    exposesNativeThreadId: true,
  },
  turns: {
    exposesNativeTurnId: true,
    emitsTurnStarted: true,
    emitsTurnCompleted: true,
    supportsInterrupt: true,
    supportsActiveSteering: true,
    supportsSteeringByInterruptRestart: false,
    supportsQueuedMessages: true,
    terminalStatusQuality: "strong",
  },
  streaming: {
    streamsAssistantText: true,
    streamsReasoning: false,
    streamsToolOutput: false,
    streamsPlanText: false,
    emitsMessageCompleted: true,
  },
  tools: {
    exposesToolItemIds: true,
    emitsToolStarted: true,
    emitsToolCompleted: true,
    emitsToolOutput: false,
    supportsMcpTools: true,
    supportsDynamicToolCallbacks: false,
  },
  approvals: {
    supportsCommandApproval: true,
    supportsFileReadApproval: false,
    supportsFileChangeApproval: true,
    supportsApplyPatchApproval: false,
    approvalsHaveNativeRequestIds: true,
    approvalCallbacksAreLiveOnly: true,
    approvalsCanOriginateFromSubagents: false,
  },
  planning: {
    emitsPlanUpdated: true,
    emitsTodoList: true,
    emitsProposedPlan: false,
    supportsStructuredQuestions: true,
    planDeltasHaveItemIds: false,
  },
  subagents: {
    supportsSubagents: false,
    exposesSubagentThreadIds: false,
    emitsSubagentLifecycle: false,
    canWaitForSubagents: false,
    canCloseSubagents: false,
    canForkSubagentThread: false,
  },
  context: {
    acceptsSystemContext: false,
    acceptsDeveloperContext: false,
    acceptsSyntheticUserContext: true,
    canGenerateSummaries: false,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: true,
    supportsFullThreadHandoff: true,
    maxRecommendedHandoffChars: null,
  },
  checkpointing: {
    appCanCheckpointFilesystem: true,
    supportsNestedCheckpointScopes: false,
    providerCanRollbackConversation: false,
    providerRollbackReturnsSnapshot: false,
    providerCanReadConversationSnapshot: false,
  },
  identity: {
    nativeThreadIds: "strong",
    nativeTurnIds: "strong",
    nativeItemIds: "strong",
    nativeRequestIds: "strong",
  },
} satisfies OrchestrationV2ProviderCapabilities;

/** zm checks capabilities, never agent names; so does T3. */
export function zmSessionCapabilities(
  zm: ZmAgentCapabilities,
): OrchestrationV2ProviderCapabilities {
  const has = (name: string) => zm[name] === true;
  const base = ZM_PROVIDER_CAPABILITIES;
  return {
    ...base,
    sessions: { ...base.sessions, supportsModelSwitchInSession: has("model") },
    turns: {
      ...base.turns,
      supportsInterrupt: has("interrupt"),
      supportsActiveSteering: has("steer"),
    },
    streaming: {
      ...base.streaming,
      streamsAssistantText: has("partial"),
      streamsToolOutput: has("tool_output"),
    },
    tools: { ...base.tools, emitsToolOutput: has("tool_output") },
    approvals: {
      ...base.approvals,
      supportsCommandApproval: has("approvals"),
      supportsFileChangeApproval: has("approvals"),
    },
    planning: {
      ...base.planning,
      emitsPlanUpdated: has("plan"),
      emitsTodoList: has("plan"),
      supportsStructuredQuestions: has("questions"),
    },
  };
}

export type ZmSafeOutputCaps = Readonly<Record<string, number>>;

/** A scheduled task's write caps for the zm session its run starts; the server sets the lookup. */
export const ZmSafeOutputs = Context.Reference<{
  /** Fails with why the caps can't be read; the run then does not start. */
  readonly forTask: (taskId: string) => Effect.Effect<ZmSafeOutputCaps | undefined, string>;
}>("t3/provider-zm/ZmSafeOutputs", {
  defaultValue: () => ({ forTask: () => Effect.undefined }),
});

/**
 * A pipe session, never a zm task (zm mails a task's parent when it ends: a second wake). `machine`:
 * that machine of the cwd's team project; `requestId` (one per start) makes a retry answer the same
 * session. `continueFrom` (this machine only) starts with zm's handoff of that session, then `prompt`.
 * `tools` is sent only when set, so a zm without tool grants still starts every other session.
 */
export function zmCreateSessionBody(input: {
  readonly model: string;
  readonly cwd: string;
  readonly resume?: string | undefined;
  readonly approvals?: "ask" | "never" | undefined;
  readonly machine?: string | undefined;
  readonly requestId?: string | undefined;
  readonly continueFrom?: string | undefined;
  readonly prompt?: string | undefined;
  readonly tools?: string | undefined;
  readonly safeOutputs?: ZmSafeOutputCaps | undefined;
}): ZmCreatePipeSession {
  const choice = parseZmModel(input.model);
  const machine = input.machine?.trim() ?? "";
  const tools = (input.tools ?? "")
    .split(",")
    .map((tool) => tool.trim())
    .filter((tool) => tool !== "");
  return {
    agent: choice.agent,
    cwd: input.cwd,
    mode: "pipe",
    approvals: input.approvals ?? "ask",
    ...(choice.model === undefined ? {} : { model: choice.model }),
    ...(input.resume === undefined ? {} : { resume: input.resume }),
    ...(machine === ""
      ? {}
      : {
          machine,
          ...(input.requestId === undefined ? {} : { client_request_id: input.requestId }),
        }),
    ...(input.continueFrom === undefined
      ? {}
      : { continue_from: input.continueFrom, prompt: input.prompt ?? "" }),
    ...(tools.length === 0 ? {} : { allowed_tools: tools }),
    ...(input.safeOutputs === undefined ? {} : { safe_outputs: input.safeOutputs }),
  };
}

const ZM_DECISIONS: Record<ProviderApprovalDecision, ZmAnswerBody["decision"]> = {
  accept: "accept",
  acceptForSession: "accept_session",
  acceptAlways: "accept_session",
  decline: "decline",
  cancel: "cancel",
};

const ZM_OPTIONS: Record<string, ProviderApprovalOption> = {
  accept: { decision: "accept", label: "Allow once" },
  accept_session: { decision: "acceptForSession", label: "Allow for this session" },
  decline: { decision: "decline", label: "Deny" },
  cancel: { decision: "cancel", label: "Deny and stop" },
};

const T3_DECISIONS: Record<string, ProviderApprovalDecision> = {
  accept: "accept",
  accept_session: "acceptForSession",
  decline: "decline",
  cancel: "cancel",
};

function approvalKind(kind: string | undefined): ProviderRequestKind | "user_input" {
  switch (kind) {
    case "command":
      return "command";
    case "file_change":
      return "file-change";
    case "question":
      return "user_input";
    default:
      return "permission";
  }
}

function itemStatus(status: string | undefined): OrchestrationV2TurnItemStatus {
  switch (status) {
    case "running":
    case "streaming":
      return "running";
    case "failed":
      return "failed";
    case "declined":
      return "cancelled";
    default:
      return "completed";
  }
}

function errorText(error: unknown): string | undefined {
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { readonly message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return undefined;
}

function errorKind(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "kind" in error) {
    const kind = (error as { readonly kind?: unknown }).kind;
    if (typeof kind === "string") return kind;
  }
  return undefined;
}

function failureClass(kind: string | undefined): OrchestrationV2ProviderFailureClass {
  switch (kind) {
    case "quota":
      return "usage_limit";
    case "auth":
      return "permission_error";
    case "infra":
      return "transport_error";
    default:
      return "provider_error";
  }
}

const nonEmpty = (value: string | undefined) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

/**
 * The model a reopened session starts on: a runtime id resumes only its own agent's runtime, so a
 * thread switched to another agent since reopens on the old one, whose next turn then switches
 * through zm's handoff (switchTo).
 */
export function zmResumeModel(input: {
  readonly model: string;
  readonly resume: string | null | undefined;
  readonly resumedModel: string | undefined;
}): string {
  if (!input.resume || input.resumedModel === undefined) return input.model;
  const owner = parseZmModel(input.resumedModel).agent;
  return owner === parseZmModel(input.model).agent ? input.model : owner;
}

/** An imported thread whose native ref is `session:<address>` follows a zm session T3 did not start. */
const ATTACHED_PREFIX = "session:";
export const zmAttachedSessionRef = (address: string) => `${ATTACHED_PREFIX}${address}`;

/** Whether zm holds the caps T3 asked for (an older zm answers without them). */
const sameCaps = (held: ZmSafeOutputCaps | undefined, wanted: ZmSafeOutputCaps) =>
  held !== undefined && Object.entries(wanted).every(([kind, cap]) => held[kind] === cap);

/** The zm session address a thread attached to an existing session follows, if it is one. */
export const attachedAddress = (nativeId: string | null | undefined) =>
  nativeId?.startsWith(ATTACHED_PREFIX) ? nativeId.slice(ATTACHED_PREFIX.length) : undefined;

/** A turn of an attached session that T3 did not start, held until a run hosts it. */
interface ExternalTurn {
  readonly zmTurn: string;
  readonly events: Array<ZmAgentEvent>;
  prompt: string | undefined;
}

const nativeRef = (nativeId: string) => ({
  driver: ZM_DRIVER_KIND,
  nativeId,
  strength: "strong" as const,
});

interface ActiveTurn {
  readonly input: ProviderAdapter.ProviderAdapterV2TurnInput;
  providerTurn: OrchestrationV2ProviderTurn;
  zmTurn: string | undefined;
  interruptRequested: boolean;
  readonly ordinals: Map<string, number>;
  readonly started: Map<string, DateTime.Utc>;
  readonly messages: Map<string, string>;
  readonly openTools: Map<string, ZmAgentEvent>;
  readonly done: Deferred.Deferred<void>;
  nextOrdinal: number;
  planId?: PlanId;
}

interface PendingRequest {
  readonly zmRequest: string;
  readonly kind: ProviderRequestKind | "user_input";
  readonly turn: ActiveTurn;
  request: OrchestrationV2RuntimeRequest;
  node: OrchestrationV2ExecutionNode;
  item: OrchestrationV2TurnItem;
  response?: Pick<OrchestrationV2RuntimeRequest, "decision" | "answers" | "feedback">;
}

export interface ZmAdapterV2Options {
  readonly instanceId: ProviderInstanceId;
  readonly settings: ZmSettings;
  /** The daemon's structured sessions: its socket when live, a transcript in replays. */
  readonly sessions: ZmSessions;
  readonly interruptTimeoutMs?: number;
}

export const makeZmAdapterV2 = Effect.fn("makeZmAdapterV2")(function* (
  options: ZmAdapterV2Options,
) {
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const providerHost = yield* ProviderHost.ProviderHost;
  const continuations = yield* ProviderContinuationRequests.ProviderContinuationRequests;
  const zmSessions = options.sessions;
  const safeOutputs = yield* ZmSafeOutputs;
  const protocolError = (detail: string, cause?: unknown) =>
    new ProviderAdapter.ProviderAdapterProtocolError({
      driver: ZM_DRIVER_KIND,
      detail,
      ...(cause === undefined ? {} : { cause }),
    });
  const zmError = (action: string) => (cause: ZmSessionError) =>
    protocolError(`zm ${action} failed: ${cause.message}`, cause);

  return ProviderAdapter.ProviderAdapterV2.of({
    instanceId: options.instanceId,
    driver: ZM_DRIVER_KIND,
    getCapabilities: Effect.fn("ZmAdapter.getCapabilities")(function () {
      return Effect.succeed(ZM_PROVIDER_CAPABILITIES);
    }),
    // A zm session runs one agent for life and its model changes per turn. Another agent is a
    // new zm session that zm hands the old one's history (continue_from, this machine only).
    planSelectionTransition: Effect.fn("ZmAdapter.planSelectionTransition")(function (input) {
      return Effect.succeed(
        parseZmModel(input.current.model).agent === parseZmModel(input.target.model).agent ||
          options.settings.machine === ""
          ? { type: "apply_on_next_turn" as const }
          : { type: "create_with_handoff" as const },
      );
    }),
    openSession: Effect.fn("ZmAdapterV2.openSession")(function* (
      input: ProviderAdapter.ProviderAdapterV2OpenSessionInput,
    ) {
      if (!options.settings.enabled) return yield* protocolError("zm is disabled");
      if (input.runtimePolicy.interactionMode === "plan")
        return yield* protocolError("zm sessions have no Plan mode");
      const scope = yield* Effect.scope;
      const cwd = input.runtimePolicy.cwd ?? providerHost.paths.cwd;
      const now = yield* DateTime.now;
      let session: OrchestrationV2ProviderSession = {
        id: input.providerSessionId,
        driver: ZM_DRIVER_KIND,
        providerInstanceId: options.instanceId,
        status: "starting",
        cwd,
        model: input.modelSelection.model,
        capabilities: ZM_PROVIDER_CAPABILITIES,
        createdAt: now,
        updatedAt: now,
        lastError: null,
      };
      const events = yield* Queue.unbounded<
        ProviderAdapter.ProviderAdapterV2Event,
        ProviderAdapter.ProviderAdapterV2Error | Cause.Done
      >();
      const permit = yield* Semaphore.make(1);
      let zm: ZmPipeSession | undefined;
      let zmModel: string | undefined;
      let thread: OrchestrationV2ProviderThread | undefined;
      let active: ActiveTurn | undefined;
      let ended = false;
      let closed = false;
      const pending = new Map<RuntimeRequestId, PendingRequest>();
      // An attached session: its first run marks where the thread starts following it, and each
      // turn T3 did not start reaches the thread as a continuation run that replays it.
      let attached = false;
      let attachRunDone = false;
      let offered = false;
      // zm sessions get no T3 system prompt, so Z3's owner-question rule rides on the first turn.
      let ownerRuleSent = false;
      // A scheduled run's write caps, carried to every zm session of the thread.
      let caps: ZmSafeOutputCaps | undefined;
      const external: Array<ExternalTurn> = [];
      // Reopened, an attached thread has shown every turn through its head; skip their events.
      let skipThrough: string | undefined;

      const emit = (event: ProviderAdapter.ProviderAdapterV2Event) =>
        Queue.offer(events, event).pipe(Effect.asVoid);
      const updateSession = Effect.fnUntraced(function* (
        status: OrchestrationV2ProviderSession["status"],
        lastError: string | null = null,
      ) {
        session = {
          ...session,
          status,
          lastError:
            lastError === null ? null : makeProviderFailure({ message: lastError }).message,
          updatedAt: yield* DateTime.now,
        };
        yield* emit({
          type: "provider_session.updated",
          driver: ZM_DRIVER_KIND,
          providerSession: session,
        });
      });
      const updateThread = Effect.fnUntraced(function* (
        patch: Partial<OrchestrationV2ProviderThread>,
      ) {
        if (!thread) return;
        thread = { ...thread, ...patch, updatedAt: yield* DateTime.now };
        yield* emit({
          type: "provider_thread.updated",
          driver: ZM_DRIVER_KIND,
          providerThread: thread,
        });
      });
      const emitTurn = (turn: ActiveTurn) =>
        emit({
          type: "provider_turn.updated",
          driver: ZM_DRIVER_KIND,
          threadId: turn.input.threadId,
          providerTurn: turn.providerTurn,
        });

      const itemIdentity = (zmItem: string) => `${options.instanceId}:${zm?.address}:${zmItem}`;
      const baseItem = (turn: ActiveTurn, zmItem: string, time: DateTime.Utc) => {
        if (!turn.ordinals.has(zmItem)) turn.ordinals.set(zmItem, turn.nextOrdinal++);
        if (!turn.started.has(zmItem)) turn.started.set(zmItem, time);
        const identity = itemIdentity(zmItem);
        return {
          id: idAllocator.derive.turnItemFromProviderItem({
            driver: ZM_DRIVER_KIND,
            nativeItemId: identity,
          }),
          nodeId: idAllocator.derive.nodeFromProviderItem({
            driver: ZM_DRIVER_KIND,
            nativeItemId: identity,
          }),
          threadId: turn.input.threadId,
          runId: turn.input.runId,
          providerThreadId: turn.input.providerThread.id,
          providerTurnId: turn.providerTurn.id,
          nativeItemRef: nativeRef(zmItem),
          parentItemId: null,
          ordinal: turn.ordinals.get(zmItem)!,
          startedAt: turn.started.get(zmItem)!,
          updatedAt: time,
        };
      };
      const publishItem = Effect.fnUntraced(function* (
        turn: ActiveTurn,
        base: ReturnType<typeof baseItem>,
        kind: OrchestrationV2ExecutionNode["kind"],
        turnItem: OrchestrationV2TurnItem,
      ) {
        yield* emit({
          type: "node.updated",
          driver: ZM_DRIVER_KIND,
          node: {
            id: base.nodeId,
            threadId: base.threadId,
            runId: base.runId,
            parentNodeId: turn.input.rootNodeId,
            rootNodeId: turn.input.rootNodeId,
            kind,
            status: turnItem.status,
            countsForRun: false,
            providerThreadId: base.providerThreadId,
            providerTurnId: base.providerTurnId,
            nativeItemRef: base.nativeItemRef,
            runtimeRequestId: null,
            checkpointScopeId: null,
            startedAt: base.startedAt,
            completedAt: turnItem.completedAt,
          },
        });
        yield* emit({ type: "turn_item.updated", driver: ZM_DRIVER_KIND, turnItem });
      });

      const publishMessage = Effect.fnUntraced(function* (
        turn: ActiveTurn,
        zmItem: string,
        streaming: boolean,
      ) {
        const time = yield* DateTime.now;
        const base = baseItem(turn, zmItem, time);
        const text = turn.messages.get(zmItem) ?? "";
        const messageId = idAllocator.derive.messageFromProviderItem({
          driver: ZM_DRIVER_KIND,
          nativeItemId: itemIdentity(zmItem),
        });
        yield* emit({
          type: "message.updated",
          driver: ZM_DRIVER_KIND,
          message: {
            id: messageId,
            threadId: base.threadId,
            runId: base.runId,
            nodeId: base.nodeId,
            role: "assistant",
            text,
            attachments: [],
            streaming,
            createdBy: "agent",
            creationSource: "provider",
            createdAt: base.startedAt,
            updatedAt: time,
          },
        });
        yield* publishItem(turn, base, "assistant_message", {
          ...base,
          type: "assistant_message",
          messageId,
          text,
          streaming,
          status: streaming ? "running" : "completed",
          title: null,
          completedAt: streaming ? null : time,
        });
        if (!streaming) turn.messages.delete(zmItem);
      });

      const publishTool = Effect.fnUntraced(function* (
        turn: ActiveTurn,
        event: ZmAgentEvent,
        terminal?: OrchestrationV2TurnItemStatus,
      ) {
        const zmItem = event.item!;
        const status = terminal ?? itemStatus(event.status);
        if (status === "running") turn.openTools.set(zmItem, event);
        else turn.openTools.delete(zmItem);
        const time = yield* DateTime.now;
        const base = {
          ...baseItem(turn, zmItem, time),
          status,
          title: nonEmpty(event.name) ?? null,
          completedAt: status === "running" ? null : time,
        };
        const title = nonEmpty(event.title);
        const item: OrchestrationV2TurnItem =
          event.kind === "command"
            ? {
                ...base,
                type: "command_execution",
                input: title ?? nonEmpty(event.name) ?? "command",
                ...(event.output === undefined ? {} : { output: event.output }),
                ...(event.exit_code === undefined ? {} : { exitCode: event.exit_code }),
              }
            : event.kind === "file_change" && title !== undefined
              ? { ...base, type: "file_change", fileName: title }
              : event.kind === "web"
                ? { ...base, type: "web_search", ...(title ? { patterns: [title] } : {}) }
                : {
                    ...base,
                    type: "dynamic_tool",
                    toolName: nonEmpty(event.name) ?? null,
                    input: event.input ?? title ?? null,
                    ...(event.output === undefined ? {} : { output: event.output }),
                  };
        yield* publishItem(turn, base, "tool_call", item);
      });

      const publishNotice = Effect.fnUntraced(function* (turn: ActiveTurn, event: ZmAgentEvent) {
        const message = nonEmpty(event.text) ?? nonEmpty(errorText(event.error));
        if (message === undefined) return;
        const time = yield* DateTime.now;
        const base = baseItem(turn, `notice:${event.seq}`, time);
        yield* emit({
          type: "turn_item.updated",
          driver: ZM_DRIVER_KIND,
          turnItem: {
            ...base,
            nodeId: null,
            type: "system_notice",
            message,
            status: "completed",
            title: null,
            completedAt: time,
          },
        });
      });

      const publishPlan = Effect.fnUntraced(function* (turn: ActiveTurn, event: ZmAgentEvent) {
        const steps = (event.steps ?? []).flatMap((step, index) => {
          const text = nonEmpty(step.text);
          if (text === undefined) return [];
          const status =
            step.status === "completed"
              ? ("completed" as const)
              : step.status === "in_progress" || step.status === "running"
                ? ("running" as const)
                : ("pending" as const);
          return [{ id: `${index + 1}`, text, status }];
        });
        turn.planId ??= yield* idAllocator.allocate
          .plan({ threadId: turn.input.threadId, runId: turn.input.runId, driver: ZM_DRIVER_KIND })
          .pipe(Effect.mapError((cause) => protocolError("Cannot allocate a zm plan", cause)));
        const planId = turn.planId;
        const time = yield* DateTime.now;
        yield* emit({
          type: "plan.updated",
          driver: ZM_DRIVER_KIND,
          plan: {
            id: planId,
            threadId: turn.input.threadId,
            runId: turn.input.runId,
            nodeId: turn.input.rootNodeId,
            status: "active",
            kind: "todo_list",
            steps,
          },
        });
        const base = baseItem(turn, `plan:${turn.zmTurn ?? "turn"}`, time);
        yield* emit({
          type: "turn_item.updated",
          driver: ZM_DRIVER_KIND,
          turnItem: {
            ...base,
            nodeId: null,
            type: "todo_list",
            planId,
            steps,
            status: "completed",
            title: null,
            completedAt: time,
          },
        });
      });

      const resolvePending = Effect.fnUntraced(function* (
        entry: PendingRequest,
        status: "resolved" | "cancelled",
        decision?: ProviderApprovalDecision,
      ) {
        const time = yield* DateTime.now;
        entry.request = {
          ...entry.request,
          ...entry.response,
          ...(decision === undefined ? {} : { decision }),
          status,
          resolvedAt: time,
          responseCapability: { type: "not_resumable", reason: "This zm request has ended." },
        };
        const itemStatus = status === "resolved" ? "completed" : "cancelled";
        entry.node = { ...entry.node, status: itemStatus, completedAt: time };
        entry.item = { ...entry.item, status: itemStatus, completedAt: time, updatedAt: time };
        pending.delete(entry.request.id);
        yield* emit({
          type: "runtime_request.updated",
          driver: ZM_DRIVER_KIND,
          threadId: entry.turn.input.threadId,
          runtimeRequest: entry.request,
        });
        yield* emit({ type: "node.updated", driver: ZM_DRIVER_KIND, node: entry.node });
        yield* emit({ type: "turn_item.updated", driver: ZM_DRIVER_KIND, turnItem: entry.item });
      });

      const publishApproval = Effect.fnUntraced(function* (turn: ActiveTurn, event: ZmAgentEvent) {
        const zmRequest = event.request!;
        const existing = [...pending.values()].find((entry) => entry.zmRequest === zmRequest);
        if (event.status === "answered" || event.status === "cancelled") {
          if (!existing) return;
          return yield* resolvePending(
            existing,
            event.status === "answered" ? "resolved" : "cancelled",
            event.decision === undefined ? undefined : T3_DECISIONS[event.decision],
          );
        }
        if (existing) return;
        const kind = approvalKind(event.kind);
        const requestId = yield* idAllocator.allocate
          .runtimeRequest({
            driver: ZM_DRIVER_KIND,
            providerTurnId: turn.providerTurn.id,
            nativeRequestId: zmRequest,
          })
          .pipe(Effect.mapError((cause) => protocolError("Cannot allocate a zm request", cause)));
        const time = yield* DateTime.now;
        const nodeId: NodeId = idAllocator.derive.approvalNode({ requestId });
        const request: OrchestrationV2RuntimeRequest = {
          id: requestId,
          nodeId,
          providerTurnId: turn.providerTurn.id,
          nativeRequestRef: nativeRef(zmRequest),
          kind,
          status: "pending",
          responseCapability: { type: "live", providerSessionId: input.providerSessionId },
          createdAt: time,
          resolvedAt: null,
        };
        const node: OrchestrationV2ExecutionNode = {
          id: nodeId,
          threadId: turn.input.threadId,
          runId: turn.input.runId,
          parentNodeId: turn.input.rootNodeId,
          rootNodeId: turn.input.rootNodeId,
          kind: kind === "user_input" ? "user_input_request" : "approval_request",
          status: "waiting",
          countsForRun: false,
          providerThreadId: turn.input.providerThread.id,
          providerTurnId: turn.providerTurn.id,
          nativeItemRef: nativeRef(zmRequest),
          runtimeRequestId: requestId,
          checkpointScopeId: null,
          startedAt: time,
          completedAt: null,
        };
        const base = {
          ...baseItem(turn, `request:${zmRequest}`, time),
          id: idAllocator.derive.approvalTurnItem({ requestId }),
          nodeId,
          status: "waiting" as const,
          title: null,
          completedAt: null,
        };
        const prompt = nonEmpty(event.title) ?? nonEmpty(event.detail) ?? "zm asks for permission";
        const item: OrchestrationV2TurnItem =
          kind === "user_input"
            ? {
                ...base,
                type: "user_input_request",
                requestId,
                questions: [
                  {
                    id: "answer",
                    header: "Question",
                    question: prompt,
                    options: (event.options ?? []).flatMap((option) => {
                      const label = nonEmpty(option);
                      return label ? [{ label, description: label }] : [];
                    }),
                    allowCustomAnswer: true,
                    required: true,
                  },
                ],
              }
            : {
                ...base,
                type: "approval_request",
                requestId,
                requestKind: kind,
                prompt,
                ...(nonEmpty(event.detail) && nonEmpty(event.title)
                  ? { reason: event.detail! }
                  : {}),
                options: (event.options ?? []).flatMap((option) => ZM_OPTIONS[option] ?? []),
              };
        pending.set(requestId, { zmRequest, kind, turn, request, node, item });
        yield* emit({
          type: "runtime_request.updated",
          driver: ZM_DRIVER_KIND,
          threadId: turn.input.threadId,
          runtimeRequest: request,
        });
        yield* emit({ type: "node.updated", driver: ZM_DRIVER_KIND, node });
        yield* emit({ type: "turn_item.updated", driver: ZM_DRIVER_KIND, turnItem: item });
      });

      const offerExternal = Effect.fnUntraced(function* () {
        const next = external[0];
        if (!attached || !attachRunDone || offered || active || !thread || next === undefined)
          return;
        if (next.prompt === undefined && next.events.length < 2) return;
        offered = true;
        yield* continuations.offer({
          threadId: thread.appThreadId ?? input.threadId,
          providerThreadId: thread.id,
          driver: ZM_DRIVER_KIND,
          detail: next.prompt ?? null,
          notification: {
            source: { kind: "system" },
            outcome: "updated",
            summary: `Turn in zm session ${zm?.address}`,
          },
        });
      });

      const finish = Effect.fnUntraced(function* (
        turn: ActiveTurn,
        status: "completed" | "interrupted" | "cancelled" | "failed",
        error?: unknown,
        disposition: "reusable" | "broken" = "reusable",
      ) {
        if (active !== turn) return;
        for (const zmItem of Array.from(turn.messages.keys()))
          yield* publishMessage(turn, zmItem, false);
        const toolEnd = status === "completed" ? "completed" : status;
        for (const tool of Array.from(turn.openTools.values()))
          yield* publishTool(turn, tool, toolEnd);
        for (const entry of Array.from(pending.values()))
          if (entry.turn === turn) yield* resolvePending(entry, "cancelled");
        const completedAt = yield* DateTime.now;
        turn.providerTurn = { ...turn.providerTurn, status, completedAt };
        yield* emitTurn(turn);
        active = undefined;
        yield* updateThread({
          status: disposition === "broken" ? "error" : ended ? thread!.status : "idle",
          // An attached thread's head is the last turn shown with none older still waiting.
          ...((attached ? external.length === 0 : status === "completed") && turn.zmTurn
            ? { nativeConversationHeadRef: nativeRef(`${zm?.address}/${turn.zmTurn}`) }
            : {}),
        });
        if (disposition === "reusable" && !ended) yield* updateSession("ready");
        if (status === "failed") {
          const failure = makeProviderFailure({
            class: disposition === "broken" ? "transport_error" : failureClass(errorKind(error)),
            message: errorText(error) ?? "The zm session's turn failed.",
            code: errorKind(error) ?? null,
          });
          const base = baseItem(
            turn,
            `failure:${turn.zmTurn ?? turn.providerTurn.id}`,
            completedAt,
          );
          yield* emit({
            type: "turn_item.updated",
            driver: ZM_DRIVER_KIND,
            turnItem: {
              ...base,
              nodeId: null,
              type: "error",
              status: "failed",
              title: failure.class === "usage_limit" ? "Usage limit reached" : null,
              completedAt,
              failure,
            },
          });
          yield* emit({
            type: "turn.terminal",
            driver: ZM_DRIVER_KIND,
            providerThreadId: turn.providerTurn.providerThreadId,
            providerTurnId: turn.providerTurn.id,
            runOrdinal: turn.input.runOrdinal,
            status,
            failure,
            failureItemOrdinal: base.ordinal,
            threadDisposition: disposition,
          });
        } else {
          yield* emit({
            type: "turn.terminal",
            driver: ZM_DRIVER_KIND,
            providerThreadId: turn.providerTurn.providerThreadId,
            providerTurnId: turn.providerTurn.id,
            runOrdinal: turn.input.runOrdinal,
            status,
            failure: null,
            threadDisposition: disposition,
          });
        }
        yield* Deferred.succeed(turn.done, undefined);
        yield* offerExternal();
      });

      const sendInterrupt = (turn: ActiveTurn) =>
        zmSessions
          .operate(zm!.address, {
            route: "interrupt",
            body: turn.zmTurn === undefined ? {} : { turn: turn.zmTurn },
          })
          .pipe(Effect.mapError(zmError("interrupt")));

      /** The turn an event belongs to: only the turn T3 started is rendered. */
      const ownerOf = (event: ZmAgentEvent) =>
        active !== undefined && event.turn !== undefined && event.turn === active.zmTurn
          ? active
          : undefined;

      const handle = Effect.fnUntraced(function* (event: ZmAgentEvent) {
        if (skipThrough !== undefined && event.turn !== undefined) {
          if (event.turn === skipThrough && event.type === "turn" && event.status !== "running")
            skipThrough = undefined;
          return;
        }
        if (event.type === "session") {
          const status = event.status;
          if (attached && event.capabilities)
            session = { ...session, capabilities: zmSessionCapabilities(event.capabilities) };
          if (
            !attached &&
            thread &&
            event.runtime_id &&
            thread.nativeThreadRef?.nativeId !== event.runtime_id
          )
            // The agent rides along: a runtime id resumes only its own agent's runtime.
            yield* updateThread({
              nativeThreadRef: nativeRef(event.runtime_id),
              nativeMetadata: {
                ...thread.nativeMetadata,
                modelSelection: { instanceId: options.instanceId, model: zm!.agent },
              },
            });
          if (status === "stopped" || status === "error") {
            ended = true;
            if (active)
              yield* finish(
                active,
                status === "stopped" ? "cancelled" : "failed",
                event.error,
                "broken",
              );
            yield* updateThread({ status: status === "stopped" ? "closed" : "error" });
            yield* updateSession(status, errorText(event.error) ?? null);
            return;
          }
          if (
            status === "starting" ||
            status === "ready" ||
            status === "running" ||
            status === "waiting"
          ) {
            if (status !== session.status) yield* updateSession(status);
          }
          return;
        }
        if (attached && event.turn !== undefined && ownerOf(event) === undefined) {
          const claimable =
            event.type === "turn" &&
            event.status === "running" &&
            active !== undefined &&
            active.zmTurn === undefined &&
            !external.some((entry) => entry.zmTurn === event.turn);
          if (!claimable) {
            let entry = external.find((candidate) => candidate.zmTurn === event.turn);
            if (entry === undefined) {
              entry = { zmTurn: event.turn, events: [], prompt: undefined };
              external.push(entry);
            }
            entry.events.push(event);
            if (event.type === "message" && event.role === "user" && entry.prompt === undefined)
              entry.prompt = nonEmpty(event.text);
            return yield* offerExternal();
          }
        }
        if (event.type === "turn") {
          if (event.status === "running") {
            const turn = active;
            if (!turn || turn.zmTurn !== undefined || event.turn === undefined) return;
            turn.zmTurn = event.turn;
            turn.providerTurn = {
              ...turn.providerTurn,
              nativeTurnRef: nativeRef(`${zm?.address}/${event.turn}`),
            };
            yield* emitTurn(turn);
            if (turn.interruptRequested)
              yield* sendInterrupt(turn).pipe(
                Effect.catch((cause) => Effect.logWarning("zm interrupt failed", cause)),
                Effect.forkIn(scope),
              );
            return;
          }
          const turn = ownerOf(event);
          if (!turn) return;
          const status =
            event.status === "completed" ||
            event.status === "interrupted" ||
            event.status === "cancelled" ||
            event.status === "failed"
              ? event.status
              : undefined;
          if (status) yield* finish(turn, status, event.error);
          return;
        }
        const turn = ownerOf(event);
        if (!turn) return;
        switch (event.type) {
          case "message": {
            if (event.role !== "assistant" || event.item === undefined) return;
            turn.messages.set(event.item, event.text ?? "");
            return yield* publishMessage(turn, event.item, event.status === "streaming");
          }
          case "message.delta": {
            if (event.item === undefined) return;
            turn.messages.set(
              event.item,
              (turn.messages.get(event.item) ?? "") + (event.text ?? ""),
            );
            return yield* publishMessage(turn, event.item, true);
          }
          case "reasoning": {
            if (event.item === undefined) return;
            const time = yield* DateTime.now;
            const base = baseItem(turn, event.item, time);
            const streaming = event.status === "streaming" || event.status === "running";
            return yield* publishItem(turn, base, "reasoning", {
              ...base,
              type: "reasoning",
              text: event.text ?? "",
              streaming,
              status: streaming ? "running" : "completed",
              title: null,
              completedAt: streaming ? null : time,
            });
          }
          case "tool":
            if (event.item === undefined) return;
            return yield* publishTool(turn, event);
          case "output": {
            if (event.item === undefined || !event.text) return;
            return yield* emit({
              type: "command_output.delta",
              driver: ZM_DRIVER_KIND,
              threadId: turn.input.threadId,
              itemId: idAllocator.derive.turnItemFromProviderItem({
                driver: ZM_DRIVER_KIND,
                nativeItemId: itemIdentity(event.item),
              }),
              chunk: event.text,
            });
          }
          case "approval":
            if (event.request === undefined) return;
            return yield* publishApproval(turn, event);
          case "usage": {
            const usage = event.usage;
            if (!usage) return;
            const used =
              usage.context_tokens ?? (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0);
            turn.providerTurn = {
              ...turn.providerTurn,
              tokenUsage: {
                usedTokens: Math.max(0, Math.round(used)),
                ...(usage.context_window ? { maxTokens: usage.context_window } : {}),
                ...(usage.input_tokens === undefined ? {} : { inputTokens: usage.input_tokens }),
                ...(usage.cached_input_tokens === undefined
                  ? {}
                  : { cachedInputTokens: usage.cached_input_tokens }),
                ...(usage.output_tokens === undefined ? {} : { outputTokens: usage.output_tokens }),
                ...(usage.reasoning_tokens === undefined
                  ? {}
                  : { reasoningOutputTokens: usage.reasoning_tokens }),
                updatedAt: event.at,
              },
            };
            return yield* emitTurn(turn);
          }
          case "plan":
            return yield* publishPlan(turn, event);
          case "notice":
            return yield* publishNotice(turn, event);
          default:
            return;
        }
      });

      /**
       * The stream ends with the session; a lost daemon breaks the thread instead. A session the
       * thread switched away from (another agent) is no longer heard.
       */
      const current = (address: string) => zm?.address === address;
      const pump = (address: string) =>
        zmSessions.events(address, 0).pipe(
          Stream.runForEach((event) =>
            permit.withPermits(1)(current(address) ? handle(event) : Effect.void),
          ),
          Effect.catch((cause: ZmSessionError | ProviderAdapter.ProviderAdapterV2Error) =>
            permit.withPermits(1)(
              Effect.gen(function* () {
                if (closed || !current(address)) return;
                ended = true;
                const detail = `Lost the zm session's event stream: ${cause.message}`;
                if (active) yield* finish(active, "failed", { message: detail }, "broken");
                yield* updateThread({ status: "error" });
                yield* updateSession("error", detail);
              }),
            ),
          ),
          Effect.ensuring(
            Effect.suspend(() => (current(address) ? Queue.end(events) : Effect.void)),
          ),
        );

      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          closed = true;
          if (zm && !ended && !attached)
            yield* zmSessions
              .operate(zm.address, { route: "stop", body: {} })
              .pipe(Effect.ignore, Effect.timeout("5 seconds"), Effect.ignore);
          yield* Queue.end(events);
        }),
      );

      const capsFor = (taskId: string) =>
        safeOutputs
          .forTask(taskId)
          .pipe(
            Effect.mapError((reason) =>
              protocolError(`Could not read the automation's safe-outputs: ${reason}`),
            ),
          );
      /** An older zm ignores `safe_outputs`; its answer then lacks them, so the run must not go on. */
      const refuseUncapped = Effect.fnUntraced(function* (created: ZmPipeSession) {
        if (caps === undefined || sameCaps(created.safe_outputs, caps)) return;
        yield* zmSessions.operate(created.address, { route: "stop", body: {} }).pipe(Effect.ignore);
        return yield* protocolError(
          "This zm daemon does not enforce the automation's safe-outputs; update zm",
        );
      });

      const register = Effect.fnUntraced(function* (
        args: ProviderAdapter.ProviderAdapterV2EnsureThreadInput,
      ) {
        if (closed || ended) return yield* protocolError("The zm session ended; reopen it");
        const existing = args.existingProviderThread;
        if (
          existing &&
          (existing.driver !== ZM_DRIVER_KIND || existing.providerInstanceId !== options.instanceId)
        )
          return yield* protocolError("The thread belongs to another provider instance");
        if (thread && thread.appThreadId === args.threadId) {
          // A run continuing a thread whose zm session is already live must not ride it uncapped.
          const wanted =
            args.scheduledTaskId === undefined ? undefined : yield* capsFor(args.scheduledTaskId);
          if (wanted !== undefined && !sameCaps(caps, wanted))
            return yield* protocolError(
              "This thread's zm session started without the automation's safe-outputs; stop the session and run the task again",
            );
          return thread;
        }
        if (thread) return yield* protocolError("A zm session holds one thread");
        const resume = existing?.nativeThreadRef?.nativeId ?? input.initialNativeThreadId;
        const bound = attachedAddress(resume);
        attached = bound !== undefined;
        // The head is `<address>/<last turn shown>`; the attach run leaves `<address>/`.
        const head = existing?.nativeConversationHeadRef?.nativeId;
        attachRunDone = bound !== undefined && head?.startsWith(`${bound}/`) === true;
        skipThrough = attachRunDone ? head!.slice(bound!.length + 1) || undefined : undefined;
        const startModel = attached
          ? args.modelSelection.model
          : zmResumeModel({
              model: args.modelSelection.model,
              resume,
              resumedModel: existing?.nativeMetadata?.modelSelection?.model,
            });
        if (args.scheduledTaskId !== undefined) {
          caps = yield* capsFor(args.scheduledTaskId);
          if (caps !== undefined && bound !== undefined)
            return yield* protocolError(
              "An attached zm session can't take the automation's safe-outputs; run the task in a new thread",
            );
        }
        // One id per start: a reopen of the same T3 session is a new start, never the old answer.
        const requestId = `${input.providerSessionId}/${DateTime.toEpochMillis(yield* DateTime.now)}`;
        const created: ZmPipeSession =
          bound !== undefined
            ? {
                address: bound,
                id: bound.slice(bound.lastIndexOf("/") + 1),
                machine: bound.slice(0, Math.max(0, bound.lastIndexOf("/"))),
                agent: parseZmModel(args.modelSelection.model).agent,
                state: "running",
                mode: "pipe",
              }
            : yield* zmSessions
                .create(
                  zmCreateSessionBody({
                    model: startModel,
                    cwd,
                    resume: resume ?? undefined,
                    approvals: options.settings.approvals,
                    machine: options.settings.machine,
                    requestId,
                    tools: options.settings.tools,
                    safeOutputs: caps,
                  }),
                )
                .pipe(
                  // A remote start answers 503 while its machine is still starting it; the same id
                  // then answers that start, never a second one.
                  Effect.retry({
                    while: (error) => error.status === 503 && options.settings.machine !== "",
                    schedule: Schedule.spaced("2 seconds"),
                    times: 3,
                  }),
                  Effect.mapError(zmError("session start")),
                );
        if (created.mode !== "pipe") {
          yield* zmSessions
            .operate(created.address, { route: "stop", body: {} })
            .pipe(Effect.ignore);
          return yield* protocolError(
            "This zm daemon has no structured sessions; update zm to a build with pipe mode",
          );
        }
        yield* refuseUncapped(created);
        zm = created;
        zmModel = parseZmModel(startModel).model;
        session = {
          ...session,
          capabilities:
            bound === undefined
              ? zmSessionCapabilities(created.capabilities ?? {})
              : session.capabilities,
        };
        yield* updateSession("ready");
        const createdAt = yield* DateTime.now;
        thread = existing
          ? {
              ...existing,
              providerSessionId: input.providerSessionId,
              status: "idle",
              updatedAt: createdAt,
            }
          : {
              id: idAllocator.derive.providerThread({
                driver: ZM_DRIVER_KIND,
                providerInstanceId: options.instanceId,
                nativeThreadId: created.address,
              }),
              driver: ZM_DRIVER_KIND,
              providerInstanceId: options.instanceId,
              providerSessionId: input.providerSessionId,
              appThreadId: args.threadId,
              ownerNodeId: null,
              nativeThreadRef: resume ? nativeRef(resume) : null,
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              createdAt,
              updatedAt: createdAt,
            };
        yield* emit({
          type: "provider_thread.updated",
          driver: ZM_DRIVER_KIND,
          providerThread: thread,
        });
        yield* Effect.forkIn(pump(created.address), scope);
        return thread;
      });

      const validThread = (candidate: OrchestrationV2ProviderThread) =>
        thread !== undefined && zm !== undefined && candidate.id === thread.id && !ended && !closed;

      /** A turn on another agent: a new zm session continuing from this one, which then stops. */
      const switchTo = Effect.fnUntraced(function* (turn: ActiveTurn, text: string) {
        const turnInput = turn.input;
        yield* permit.withPermits(1)(
          Effect.gen(function* () {
            active = turn;
            yield* emitTurn(turn);
            yield* updateThread({
              status: "active",
              firstRunOrdinal: thread!.firstRunOrdinal ?? turnInput.runOrdinal,
              lastRunOrdinal: turnInput.runOrdinal,
            });
            yield* updateSession("running");
          }),
        );
        const previous = zm!;
        const created = yield* zmSessions
          .create(
            zmCreateSessionBody({
              model: turnInput.modelSelection.model,
              cwd,
              approvals: options.settings.approvals,
              tools: options.settings.tools,
              safeOutputs: caps,
              continueFrom: previous.id,
              prompt: withOwnerQuestionRule(text),
            }),
          )
          .pipe(
            Effect.mapError(zmError("agent switch")),
            Effect.filterOrFail(
              (next) => next.mode === "pipe",
              () => protocolError("This zm daemon has no structured sessions; update zm"),
            ),
            Effect.tap(refuseUncapped),
            Effect.tapError((cause) =>
              permit.withPermits(1)(finish(turn, "failed", { message: cause.detail })),
            ),
          );
        yield* permit.withPermits(1)(
          Effect.sync(() => {
            zm = created;
            zmModel = parseZmModel(turnInput.modelSelection.model).model;
            ownerRuleSent = true;
            session = {
              ...session,
              capabilities: zmSessionCapabilities(created.capabilities ?? {}),
            };
          }),
        );
        yield* Effect.forkIn(pump(created.address), scope);
        yield* zmSessions
          .operate(previous.address, { route: "stop", body: {} })
          .pipe(Effect.ignore, Effect.timeout("5 seconds"), Effect.ignore);
      });

      const start = Effect.fnUntraced(function* (
        turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
      ) {
        const hosted =
          attached && (!attachRunDone || turnInput.message.creationSource === "provider");
        if (hosted) offered = false;
        // A hosted run replays turns already held, so a session that ended since still shows them.
        const reachable = hosted
          ? thread !== undefined && turnInput.providerThread.id === thread.id && !closed
          : validThread(turnInput.providerThread);
        if (!reachable)
          return yield* protocolError("The thread is not attached to this zm session");
        if (active)
          return yield* new ProviderAdapter.ProviderAdapterProtocolError({
            driver: ZM_DRIVER_KIND,
            detail: "zm already runs a turn; queue through the orchestrator",
            reason: "previous_turn_active",
          });
        if (turnInput.runtimePolicy.interactionMode === "plan")
          return yield* protocolError("zm sessions have no Plan mode");
        const choice = parseZmModel(turnInput.modelSelection.model);
        const switchAgent = choice.agent !== zm!.agent;
        if (switchAgent && (attached || hosted || options.settings.machine !== ""))
          return yield* protocolError(`This zm session runs ${zm!.agent}, not ${choice.agent}`);
        const text = yield* providerMessageTextWithAttachmentPaths({
          text: turnInput.message.text,
          attachments: turnInput.message.attachments,
          resolveAttachmentPath: providerHost.resolveAttachmentPath,
          resolveExtractedTextPath: providerHost.resolveExtractedTextPath,
        });
        const startedAt = yield* DateTime.now;
        const turn: ActiveTurn = {
          input: turnInput,
          providerTurn: {
            id: idAllocator.derive.providerTurn({
              driver: ZM_DRIVER_KIND,
              nativeTurnId: `${options.instanceId}:${zm!.address}:${turnInput.attemptId}`,
            }),
            providerThreadId: turnInput.providerThread.id,
            nodeId: turnInput.rootNodeId,
            runAttemptId: turnInput.attemptId,
            nativeTurnRef: null,
            ordinal: turnInput.providerTurnOrdinal,
            status: "running",
            startedAt,
            completedAt: null,
          },
          zmTurn: undefined,
          interruptRequested: false,
          ordinals: new Map(),
          started: new Map(),
          messages: new Map(),
          openTools: new Map(),
          done: yield* Deferred.make<void>(),
          nextOrdinal: turnInput.providerTurnOrdinal * 100 + 1,
        };
        if (hosted)
          return yield* permit.withPermits(1)(
            Effect.gen(function* () {
              active = turn;
              yield* emitTurn(turn);
              yield* updateThread({
                status: "active",
                firstRunOrdinal: thread!.firstRunOrdinal ?? turnInput.runOrdinal,
                lastRunOrdinal: turnInput.runOrdinal,
              });
              if (!ended) yield* updateSession("running");
              // The attach run only marks where the thread starts following the session.
              const replay = attachRunDone ? external.shift() : undefined;
              if (!attachRunDone) {
                attachRunDone = true;
                yield* updateThread({ nativeConversationHeadRef: nativeRef(`${zm!.address}/`) });
              }
              if (replay === undefined) return yield* finish(turn, "completed");
              turn.zmTurn = replay.zmTurn;
              turn.providerTurn = {
                ...turn.providerTurn,
                nativeTurnRef: nativeRef(`${zm!.address}/${replay.zmTurn}`),
              };
              yield* emitTurn(turn);
              for (const event of replay.events) yield* handle(event);
            }),
          );
        if (switchAgent) return yield* switchTo(turn, text);
        const switchModel = choice.model !== undefined && choice.model !== zmModel;
        const body: ZmTurnBody = {
          text: ownerRuleSent ? text : withOwnerQuestionRule(text),
          ...(switchModel ? { model: choice.model } : {}),
        };
        yield* permit.withPermits(1)(
          Effect.gen(function* () {
            active = turn;
            yield* emitTurn(turn);
            yield* updateThread({
              status: "active",
              firstRunOrdinal: thread!.firstRunOrdinal ?? turnInput.runOrdinal,
              lastRunOrdinal: turnInput.runOrdinal,
            });
            yield* updateSession("running");
          }),
        );
        yield* zmSessions.operate(zm!.address, { route: "turn", body }).pipe(
          Effect.mapError(zmError("turn")),
          Effect.tap(() =>
            Effect.sync(() => {
              if (body.text !== text) ownerRuleSent = true;
              if (switchModel) zmModel = choice.model;
            }),
          ),
          Effect.tapError((cause) =>
            permit.withPermits(1)(finish(turn, "failed", { message: cause.detail })),
          ),
        );
      });

      const runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime = {
        instanceId: options.instanceId,
        driver: ZM_DRIVER_KIND,
        providerSessionId: input.providerSessionId,
        get providerSession() {
          return session;
        },
        events: Stream.fromQueue(events),
        ensureThread: (args) =>
          register(args).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterEnsureThreadError({
                  driver: ZM_DRIVER_KIND,
                  threadId: args.threadId,
                  cause,
                }),
            ),
          ),
        resumeThread: (args) =>
          register({
            threadId: args.threadId ?? args.providerThread.appThreadId ?? input.threadId,
            modelSelection: args.modelSelection ?? input.modelSelection,
            runtimePolicy: args.runtimePolicy ?? input.runtimePolicy,
            existingProviderThread: args.providerThread,
            scheduledTaskId: args.scheduledTaskId,
          }).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterResumeThreadError({
                  driver: ZM_DRIVER_KIND,
                  providerSessionId: input.providerSessionId,
                  providerThreadId: args.providerThread.id,
                  cause,
                }),
            ),
          ),
        startTurn: (args) =>
          start(args).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterTurnStartError({
                  driver: ZM_DRIVER_KIND,
                  threadId: args.threadId,
                  providerThreadId: args.providerThread.id,
                  runId: args.runId,
                  cause,
                }),
            ),
          ),
        steerTurn: Effect.fn("ZmAdapter.steerTurn")(
          function* (args) {
            const turn = active;
            if (
              !turn ||
              turn.providerTurn.id !== args.providerTurnId ||
              !validThread(args.providerThread)
            )
              return yield* protocolError("This zm turn is no longer running");
            const text = yield* providerMessageTextWithAttachmentPaths({
              text: args.message.text,
              attachments: args.message.attachments,
              resolveAttachmentPath: providerHost.resolveAttachmentPath,
              resolveExtractedTextPath: providerHost.resolveExtractedTextPath,
            });
            yield* zmSessions
              .operate(zm!.address, {
                route: "turn",
                body: { text, steer: true, ...(turn.zmTurn ? { turn: turn.zmTurn } : {}) },
              })
              .pipe(Effect.mapError(zmError("steer")));
          },
          (effect, args) =>
            effect.pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterSteerRunError({
                    driver: ZM_DRIVER_KIND,
                    providerThreadId: args.providerThread.id,
                    providerTurnId: args.providerTurnId,
                    cause,
                  }),
              ),
            ),
        ),
        interruptTurn: Effect.fn("ZmAdapter.interruptTurn")(
          function* (args) {
            const turn = active;
            if (!turn || turn.providerTurn.id !== args.providerTurnId) return;
            // zm refuses an interrupt before its turn starts; send it once the turn is running.
            if (turn.zmTurn === undefined) turn.interruptRequested = true;
            else yield* sendInterrupt(turn);
            const timeoutMs = options.interruptTimeoutMs ?? 30_000;
            yield* Deferred.await(turn.done).pipe(
              Effect.timeoutOrElse({
                duration: timeoutMs,
                orElse: () =>
                  Effect.fail(
                    new ProviderAdapter.ProviderAdapterInterruptTimeoutError({
                      driver: ZM_DRIVER_KIND,
                      providerThreadId: args.providerThread.id,
                      providerTurnId: args.providerTurnId,
                      timeoutMs,
                    }),
                  ),
              }),
            );
          },
          (effect, args) =>
            effect.pipe(
              Effect.mapError((cause) =>
                cause._tag === "ProviderAdapterInterruptTimeoutError"
                  ? cause
                  : new ProviderAdapter.ProviderAdapterInterruptError({
                      driver: ZM_DRIVER_KIND,
                      providerThreadId: args.providerThread.id,
                      providerTurnId: args.providerTurnId,
                      cause,
                    }),
              ),
            ),
        ),
        respondToRuntimeRequest: Effect.fn("ZmAdapter.respondToRuntimeRequest")(
          function* (args) {
            const entry = pending.get(args.requestId);
            if (!entry || !zm) return yield* protocolError("This zm request is no longer pending");
            let body: ZmAnswerBody;
            if (entry.kind === "user_input") {
              const answer = Object.values(args.answers ?? {})
                .flatMap((value) =>
                  Array.isArray(value) ? value.map(String) : value == null ? [] : [String(value)],
                )
                .join("\n");
              if (!answer) return yield* protocolError("zm needs an answer to this question");
              body = { request: entry.zmRequest, decision: "accept", answer };
              entry.response = args.answers ? { answers: args.answers } : {};
            } else {
              if (args.decision === undefined)
                return yield* protocolError("zm needs a decision for this request");
              body = {
                request: entry.zmRequest,
                decision: ZM_DECISIONS[args.decision],
                ...(nonEmpty(args.feedback) ? { answer: args.feedback!.trim() } : {}),
              };
              entry.response = {
                decision: args.decision,
                ...(args.feedback ? { feedback: args.feedback } : {}),
              };
            }
            yield* zmSessions.operate(zm.address, { route: "answer", body }).pipe(
              Effect.mapError(zmError("answer")),
              Effect.tapError(() => Effect.sync(() => delete entry.response)),
            );
          },
          (effect, args) =>
            effect.pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterRuntimeRequestResponseError({
                    driver: ZM_DRIVER_KIND,
                    requestId: args.requestId,
                    cause,
                  }),
              ),
            ),
        ),
        readThreadSnapshot: (args) =>
          Effect.succeed({
            providerThread: thread ?? args.providerThread,
            providerTurns: [],
            messages: [],
            runtimeRequests: [...pending.values()].map((entry) => entry.request),
          }),
        rollbackThread: (args) =>
          Effect.fail(
            new ProviderAdapter.ProviderAdapterRollbackThreadError({
              driver: ZM_DRIVER_KIND,
              providerThreadId: args.providerThread.id,
              checkpointId: args.target.checkpointId,
              cause: "zm sessions cannot roll back their conversation yet (zm-eakh.3.5).",
            }),
          ),
        forkThread: (args) =>
          Effect.fail(
            new ProviderAdapter.ProviderAdapterForkThreadError({
              driver: ZM_DRIVER_KIND,
              providerThreadId: args.sourceProviderThread.id,
              cause: "zm sessions cannot fork natively yet (zm-eakh.3.5).",
            }),
          ),
      };
      return runtime;
    }),
  });
});
