/**
 * Opens a zm structured session T3 did not start as a thread (zm-eakh.4.2). The thread is
 * imported with the session's address, so provider-zm follows that session instead of starting
 * one; its first message only marks where the thread starts following. Also reads what a
 * thread's own zm session still owes, for the end-of-turn panel.
 */
import { CommandId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { ZM_WS_METHODS } from "@t3tools/zm-client/rpc";
import {
  isZmNotFound,
  owedForThreadSession,
  ZmLiveSessions,
  ZmOwed,
  type ZmOwedInput,
} from "@t3tools/zm-client/owed";
import { ZmError, ZmSessionShow, type ZmSessionOpenThreadInput } from "@t3tools/zm-client/schema";
import { runZmJson } from "@t3tools/zm-client/server";
import {
  ZM_DRIVER_KIND,
  zmAttachedAddress,
  zmAttachedSessionRef,
} from "@t3tools/provider-zm/server";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import { makeZmHandWsHandlers } from "../hands/wsHandlers.ts";
import { makeZmSecretRequestWsHandlers } from "../secretRequests/wsHandlers.ts";

const failed = (message: string) => new ZmError({ reason: "command_failed", message });

export const makeZmSessionWsHandlers = Effect.fn("zm.sessions.makeWsHandlers")(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const random = yield* SecureRandom.SecureRandom;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const provide = Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner);

  const openThread = Effect.fn("zm.sessions.openThread")(function* (
    input: ZmSessionOpenThreadInput,
  ) {
    const instance = (yield* providers.getProviders).find(
      (provider) => provider.driver === ZM_DRIVER_KIND && provider.enabled,
    );
    if (instance === undefined) return yield* failed("Turn on the zm provider in Settings first.");
    const nativeId = zmAttachedSessionRef(input.address);
    const threadId = IdAllocator.deriveThreadFromProviderThread({
      driver: ZM_DRIVER_KIND,
      providerInstanceId: ProviderInstanceId.make(instance.instanceId),
      nativeThreadId: nativeId,
    });
    const existing = yield* engine.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    if (existing !== null) return { threadId };
    const { thread } = yield* engine
      .getThreadRecords(ThreadId.make(input.threadId), [])
      .pipe(Effect.mapError(() => failed(`Could not read thread ${input.threadId}.`)));
    yield* threadLaunch
      .launch({
        commandId: CommandId.make(yield* random.uuidV4()),
        threadId,
        projectId: thread.projectId,
        title: `${input.agent} · ${input.address}`,
        modelSelection: {
          instanceId: ProviderInstanceId.make(instance.instanceId),
          model: input.agent,
        },
        runtimeMode: "approval-required",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        initialMessage: { text: `Follow zm session ${input.address}`, attachments: [] },
        importedNativeThread: { ref: { driver: ZM_DRIVER_KIND, nativeId, strength: "strong" } },
        createdBy: "user",
        creationSource: "web",
      })
      .pipe(Effect.mapError((cause) => failed(`Could not open the thread: ${cause.message}`)));
    return { threadId };
  });

  const owed = Effect.fn("zm.sessions.owed")(function* (input: ZmOwedInput) {
    const records = yield* engine
      .getThreadRecords(ThreadId.make(input.threadId), ["providerThreads"])
      .pipe(Effect.mapError(() => failed(`Could not read thread ${input.threadId}.`)));
    const ref = records.providerThreads.find(
      (entry) => entry.id === records.thread.activeProviderThreadId,
    )?.nativeThreadRef;
    const nativeId = ref?.nativeId;
    const list = yield* owedForThreadSession({
      nativeId: nativeId ?? undefined,
      attachedAddress: zmAttachedAddress(nativeId),
      liveSessions: runZmJson(["ls", "--json"], ZmLiveSessions).pipe(provide),
      allSessions:
        ref?.driver === ZM_DRIVER_KIND
          ? runZmJson(["ls", "--all", "--json"], ZmLiveSessions).pipe(provide)
          : undefined,
      showSession: (name) =>
        runZmJson(["session", "show", name, "--json"], ZmSessionShow).pipe(
          provide,
          // No session by that name: the thread has none zm knows.
          Effect.catchIf(isZmNotFound, () => Effect.undefined),
        ),
      owed: (args) => runZmJson(args, ZmOwed).pipe(provide),
    }).pipe(
      // Z3 runs without zm; then nothing is owed that it could show.
      Effect.catchIf(
        (error) => error.reason === "not_installed",
        () => Effect.undefined,
      ),
    );
    return list ?? null;
  });

  return {
    // Spread here, not in ws.ts, so this read adds no upstream seam line.
    ...(yield* makeZmSecretRequestWsHandlers()),
    ...(yield* makeZmHandWsHandlers()),
    [ZM_WS_METHODS.owed]: (input: ZmOwedInput) => owed(input),
    [ZM_WS_METHODS.sessionOpenThread]: (input: ZmSessionOpenThreadInput) => openThread(input),
  };
});
