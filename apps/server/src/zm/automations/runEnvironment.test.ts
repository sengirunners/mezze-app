// oxlint-disable effecttsgo/node-builtin-import -- the fake CLI is a real process whose environment hooks inherit.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderSessionId, ScheduledTaskId, ThreadId } from "@t3tools/contracts";
import { ProviderEventLoggers } from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  ClaudeAgentSdkQueryRunner,
  layerQueryRunner,
} from "../../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as PortScanner from "../../preview/PortScanner.ts";
import { RUN_KIND_ENV, SCHEDULED_TASK_ENV } from "./runEnvironment.ts";

const runner = layerQueryRunner.pipe(
  Layer.provide(PortScanner.layerTest),
  Layer.provide(Layer.succeed(ProviderEventLoggers, { native: undefined, canonical: undefined })),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

// Not the host's: a test run inside a scheduled run would inherit its marker.
const cliEnvironment = { PATH: process.env.PATH ?? "" };

// The CLI writes what its hooks would see into a FIFO; its close is the end of the read.
const environmentSeenByCli = (scheduledTaskId: ScheduledTaskId | undefined) =>
  Effect.gen(function* () {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-run-env-"));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
    );
    const cli = NodePath.join(dir, "claude");
    NodeFS.writeFileSync(
      cli,
      `#!/bin/sh\nprintf '%s|%s' "$${RUN_KIND_ENV}" "$${SCHEDULED_TASK_ENV}" > "${dir}/env"\ncat > /dev/null\n`,
      { mode: 0o755 },
    );
    NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "env")]);
    const seen = new Promise<string>((resolve) => {
      let text = "";
      NodeFS.createReadStream(NodePath.join(dir, "env"), "utf8")
        .on("data", (chunk) => (text += chunk))
        .once("end", () => resolve(text));
    });
    const session = yield* (yield* ClaudeAgentSdkQueryRunner).open({
      threadId: ThreadId.make("thread-run-env"),
      providerSessionId: ProviderSessionId.make("session-run-env"),
      options: {
        sessionId: "native-session-run-env",
        model: "claude-sonnet-4-6",
        tools: [],
        permissionMode: "default",
        pathToClaudeCodeExecutable: cli,
        env: cliEnvironment,
      },
      scheduledTaskId,
    });
    const text = yield* Effect.promise(() => seen);
    yield* session.close;
    return text;
  }).pipe(Effect.scoped, Effect.provide(runner));

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "scheduled run environment",
  () => {
    it.effect("marks a Claude process a scheduled run starts, and only that one", () =>
      Effect.gen(function* () {
        assert.equal(
          yield* environmentSeenByCli(ScheduledTaskId.make("task-fleet")),
          "scheduled|task-fleet",
        );
        assert.equal(yield* environmentSeenByCli(undefined), "|");
      }),
    );
  },
);
