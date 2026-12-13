import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ProviderInstanceId,
  ProviderSessionId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { ZmSettings } from "@t3tools/provider-zm/settings";
import {
  makeZmAdapterV2,
  zmCreateSessionBody,
  zmResumeModel,
  zmAttachedSessionRef,
  ZmSafeOutputs,
} from "@t3tools/provider-zm/testing";
import type { ZmCreatePipeSession, ZmSessionOperation } from "@t3tools/zm-client/sessions";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

it("starts on another machine only when the instance names one", () => {
  assert.deepEqual(zmCreateSessionBody({ model: "claude:opus", cwd: "/repo" }), {
    agent: "claude",
    cwd: "/repo",
    mode: "pipe",
    approvals: "ask",
    model: "opus",
  });
  assert.deepEqual(
    zmCreateSessionBody({
      model: "codex",
      cwd: "/repo",
      resume: "r1",
      approvals: "never",
      machine: " dev-05 ",
      requestId: "s1/1",
      tools: " Bash, Read ,, Bash(gh pr view:*) ",
    }),
    {
      agent: "codex",
      cwd: "/repo",
      mode: "pipe",
      approvals: "never",
      resume: "r1",
      machine: "dev-05",
      client_request_id: "s1/1",
      allowed_tools: ["Bash", "Read", "Bash(gh pr view:*)"],
    },
  );
  assert.notProperty(
    zmCreateSessionBody({ model: "codex", cwd: "/repo", machine: "", requestId: "s1/1" }),
    "client_request_id",
  );
  assert.notProperty(
    zmCreateSessionBody({ model: "codex", cwd: "/repo", tools: " , " }),
    "allowed_tools",
  );
});

it("reopens a thread switched to another agent on the agent its runtime id belongs to", () => {
  const reopen = (model: string, resumedModel: string | undefined, resume: string | null = "r1") =>
    zmResumeModel({ model, resume, resumedModel });
  assert.equal(reopen("codex", "claude"), "claude");
  assert.equal(reopen("claude:opus", "claude"), "claude:opus");
  assert.equal(reopen("codex", undefined), "codex");
  assert.equal(reopen("codex", "claude", null), "codex");
});

const ENABLED = Schema.decodeSync(ZmSettings)({ enabled: true });
const CAPS = { "bead-write": 20, "zm-ask": 1, "mail-send": 0 };

/**
 * One zm start for a thread, against a zm that echoes the caps it holds (none: an older zm), then
 * optionally a second run on the live thread, or a start on an attached session.
 */
const startThread = (input: {
  readonly scheduledTaskId?: string | undefined;
  readonly echo: "sent" | "none" | "zeros";
  readonly attach?: boolean;
  readonly thenTaskId?: string;
}) =>
  Effect.gen(function* () {
    const created: ZmCreatePipeSession[] = [];
    const operations: ZmSessionOperation[] = [];
    const instanceId = ProviderInstanceId.make("zm");
    const adapter = yield* makeZmAdapterV2({
      instanceId,
      settings: ENABLED,
      sessions: {
        create: (body) =>
          Effect.sync(() => {
            created.push(body);
            return {
              address: "m1/abc",
              id: "abc",
              machine: "m1",
              agent: "claude",
              state: "running",
              mode: "pipe",
              ...(input.echo !== "none" && body.safe_outputs
                ? {
                    safe_outputs:
                      input.echo === "sent"
                        ? body.safe_outputs
                        : { "bead-write": 0, "zm-ask": 0, "mail-send": 0 },
                  }
                : {}),
            };
          }),
        operate: (_session, operation) =>
          Effect.sync(() => {
            operations.push(operation);
            return { op: "stop", ok: true };
          }),
        events: () => Stream.never,
      },
    });
    const threadId = ThreadId.make("thread-safe-outputs");
    const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
      runtimeMode: "full-access",
      interactionMode: "default",
      cwd: "/repo",
    });
    const modelSelection = { instanceId, model: "claude:haiku" } as const;
    const runtime = yield* adapter.openSession({
      threadId,
      providerSessionId: ProviderSessionId.make("session-safe-outputs"),
      modelSelection,
      runtimePolicy,
      ...(input.attach ? { initialNativeThreadId: zmAttachedSessionRef("m1/abc") } : {}),
    });
    const ensure = (taskId: string | undefined) =>
      Effect.exit(
        runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
          ...(taskId === undefined ? {} : { scheduledTaskId: ScheduledTaskId.make(taskId) }),
        }),
      );
    const started = yield* ensure(input.scheduledTaskId);
    const continued = input.thenTaskId === undefined ? undefined : yield* ensure(input.thenTaskId);
    return { created, operations, started, continued };
  }).pipe(
    Effect.provideService(ZmSafeOutputs, {
      forTask: (taskId) =>
        taskId === "capped"
          ? Effect.succeed(CAPS)
          : taskId === "unreadable"
            ? Effect.fail("bad file")
            : Effect.undefined,
    }),
    Effect.provide(
      Layer.mergeAll(TestProviderHost.layer(), IdAllocator.layer).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
    Effect.scoped,
  );

it.effect("starts a scheduled run's zm session with its safe-outputs, and only then", () =>
  Effect.gen(function* () {
    const capped = yield* startThread({ scheduledTaskId: "capped", echo: "sent" });
    assert.equal(capped.started._tag, "Success");
    assert.deepEqual(capped.created[0]?.safe_outputs, CAPS);

    for (const scheduledTaskId of ["uncapped", undefined]) {
      const plain = yield* startThread({ scheduledTaskId, echo: "sent" });
      assert.equal(plain.started._tag, "Success");
      assert.notProperty(plain.created[0], "safe_outputs");
    }

    const unreadable = yield* startThread({ scheduledTaskId: "unreadable", echo: "sent" });
    assert.equal(unreadable.started._tag, "Failure");
    assert.lengthOf(unreadable.created, 0);
    // A run of the capped task on a thread whose live session it started rides those caps.
    const again = yield* startThread({
      scheduledTaskId: "capped",
      echo: "sent",
      thenTaskId: "capped",
    });
    assert.equal(again.continued?._tag, "Success");
    assert.lengthOf(again.created, 1);
  }),
);

it.effect("refuses a capped run zm would not hold to its caps, stopping a session it started", () =>
  Effect.gen(function* () {
    for (const echo of ["none", "zeros"] as const) {
      const old = yield* startThread({ scheduledTaskId: "capped", echo });
      assert.equal(old.started._tag, "Failure");
      assert.deepEqual(old.operations, [{ route: "stop", body: {} }]);
    }
    // An older zm still runs a run without caps.
    const plain = yield* startThread({ scheduledTaskId: "uncapped", echo: "none" });
    assert.equal(plain.started._tag, "Success");
    // Nor may a capped run ride a session that started uncapped, or one it attached to.
    const live = yield* startThread({ echo: "sent", thenTaskId: "capped" });
    assert.equal(live.continued?._tag, "Failure");
    const attached = yield* startThread({ scheduledTaskId: "capped", echo: "sent", attach: true });
    assert.equal(attached.started._tag, "Failure");
    const attachedPlain = yield* startThread({
      scheduledTaskId: "uncapped",
      echo: "sent",
      attach: true,
    });
    assert.equal(attachedPlain.started._tag, "Success");
  }),
);
