import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  type OrchestrationV2ServerCommand,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../mcp/McpToolAccess.testkit.ts";
import { OrchestratorCommandRejectedError } from "../../orchestration-v2/Orchestrator.ts";
import * as PeerForwarding from "../../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../../orchestration-v2/ThreadSearch.ts";

const threadId = ThreadId.make("handoff-coordinator");
const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("handoff-environment"),
  requestNamespace: "handoff-session",
  thread: {
    threadId,
    providerSessionId: "handoff-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
};
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "handoff", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "handoff", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const failureOf = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text" ? JSON.parse(text.text) : undefined;
};

const handOff = (
  provenance: Pick<
    ReturnType<typeof McpToolAccessTestkit.liveThreadShell>,
    "createdBy" | "creationSource"
  >,
  args: Record<string, unknown>,
  options: {
    readonly callerThreadId?: ThreadId;
    readonly fails?: "send" | "settle";
  } = {},
) => {
  const shell = { ...McpToolAccessTestkit.liveThreadShell(threadId), ...provenance };
  const rejected = (commandType: string) =>
    new OrchestratorCommandRejectedError({
      commandId: CommandId.make(`handoff-${commandType}`),
      commandType,
      cause: `${commandType} refused`,
    });
  const callerScope =
    options.callerThreadId === undefined
      ? scope
      : { ...scope, thread: { ...scope.thread!, threadId: options.callerThreadId } };
  const projection = McpToolAccessTestkit.idleThreadProjection(shell);
  const calls: Array<{ readonly kind: string; readonly input: unknown }> = [];
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const result = yield* server
      .callTool({ name: "t3_thread_transfer", arguments: args })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, callerScope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    return { result, calls };
  }).pipe(
    Effect.provide(
      McpHttpServer.layerThreadToolkit.pipe(
        Layer.provide(Layer.mock(ThreadSearch.ThreadSearch)({})),
        Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
        Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
        Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
        Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
        Layer.provide(Layer.mock(ProviderRegistry.ProviderRegistry)({})),
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (id: ThreadId) =>
              Effect.succeed(
                id === threadId
                  ? shell
                  : { ...McpToolAccessTestkit.liveThreadShell(id), ...provenance },
              ),
            getProjectThreadRecords: () => Effect.succeed(projection),
            dispatch: (command: OrchestrationV2ServerCommand) => {
              calls.push({ kind: "dispatch", input: command });
              return Effect.succeed({ sequence: 3, storedEvents: [] });
            },
            sendToThread: (input) => {
              calls.push({ kind: "send", input });
              return options.fails === "send"
                ? Effect.fail(rejected("thread.message.send"))
                : Effect.succeed({} as never);
            },
            settleThread: (input) => {
              calls.push({ kind: "settle", input });
              return options.fails === "settle"
                ? Effect.fail(rejected("thread.settle"))
                : Effect.succeed({ settlesWhenTurnEnds: true } as const);
            },
          }),
        ),
      ),
    ),
  );
};

it.effect("an agent-started thread hands off to a fresh fork seeded with its state", () =>
  Effect.gen(function* () {
    const { result, calls } = yield* handOff(
      { createdBy: "agent", creationSource: "mcp" },
      { action: "fork", seedText: "HANDOFF STATE\ngoal: ship it" },
    );
    expect(result.isError).toBe(false);
    const [fork, send, settle] = calls;
    expect(fork).toMatchObject({
      kind: "dispatch",
      input: { type: "thread.fork", sourceThreadId: threadId, freshContext: true },
    });
    const targetThreadId = (fork!.input as { readonly targetThreadId: ThreadId }).targetThreadId;
    expect(result.structuredContent).toMatchObject({ targetThreadId });
    expect(send).toMatchObject({
      kind: "send",
      input: { threadId: targetThreadId, senderThreadId: threadId, createdBy: "agent" },
    });
    expect((send!.input as { readonly text: string }).text).toContain(
      "HANDOFF STATE\ngoal: ship it",
    );
    expect(settle).toMatchObject({ kind: "settle", input: { threadId, byOwnAgent: true } });
    expect(calls).toHaveLength(3);
  }),
);

it.effect.each([
  ["a person's own thread", { createdBy: "user", creationSource: "web" }, "fork"],
  ["a merge-back", { createdBy: "agent", creationSource: "mcp" }, "merge_back"],
] as const)("refuses to hand off %s", ([, provenance, action]) =>
  Effect.gen(function* () {
    const { result, calls } = yield* handOff(provenance, {
      action,
      seedText: "HANDOFF STATE",
      targetThreadId: "other-thread",
    });
    expect(failureOf(result)).toMatchObject({ code: "invalid_request" });
    expect(calls).toEqual([]);
  }),
);

it.effect("refuses a hand-off asked for by another thread", () =>
  Effect.gen(function* () {
    const { result, calls } = yield* handOff(
      { createdBy: "agent", creationSource: "mcp" },
      { action: "fork", seedText: "HANDOFF STATE", threadId },
      { callerThreadId: ThreadId.make("sibling-coordinator") },
    );
    expect(failureOf(result)).toMatchObject({ code: "invalid_request" });
    expect(calls).toEqual([]);
  }),
);

it.effect.each([
  ["send", "send it the seed instead of forking again", 2],
  ["settle", "do not fork again", 3],
] as const)(
  "a failed %s after the fork names the fork so the agent does not fork again",
  ([fails, says, callCount]) =>
    Effect.gen(function* () {
      const { result, calls } = yield* handOff(
        { createdBy: "agent", creationSource: "mcp" },
        { action: "fork", seedText: "HANDOFF STATE" },
        { fails },
      );
      const targetThreadId = (calls[0]!.input as { readonly targetThreadId: ThreadId })
        .targetThreadId;
      const failure = failureOf(result);
      expect(failure.message).toContain(targetThreadId);
      expect(failure.message).toContain(says);
      expect(calls).toHaveLength(callCount);
    }),
);
