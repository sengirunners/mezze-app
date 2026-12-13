/** `remote_run`: an agent runs a command, such as a test suite, on a Crabbox lease. */
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadFolder from "../threadFolder.ts";
import * as RemoteRuns from "./RemoteRuns.ts";

const Positive = Schema.Number.check(Schema.isGreaterThan(0));

const RemoteRunTool = Tool.make("remote_run", {
  description:
    "Run a shell command, such as a test suite or build, on a leased remote machine (through Crabbox) instead of this machine. Syncs this thread's git checkout as it is now (uncommitted and untracked files too; ignored files such as node_modules are not copied, so install dependencies in the command, e.g. `vp i && vp test run src/foo.test.ts`), runs the command in the same folder, and returns its exit code and the end of its output; the full output is at `logPath`. The lease stays warm for follow-up runs from this checkout unless `keepWarm` is false. Blocks until the command ends.",
  parameters: Schema.Struct({
    command: Schema.String.check(Schema.isMinLength(1)).annotate({
      description:
        "The shell command, run with `sh -c` from this thread's folder on the remote machine.",
    }),
    provider: Schema.optional(Schema.String).annotate({
      description:
        "A Crabbox provider, e.g. hetzner or aws; default: the one Crabbox's config picks.",
    }),
    class: Schema.optional(Schema.String).annotate({
      description: "A Crabbox machine class, e.g. standard or beast; default: Crabbox's.",
    }),
    arch: Schema.optional(Schema.String).annotate({ description: "e.g. x86_64 or arm64." }),
    maxMinutes: Schema.optional(Positive.check(Schema.isLessThanOrEqualTo(240))).annotate({
      description: "Command time limit; default 30.",
    }),
    keepWarm: Schema.optional(Schema.Boolean).annotate({
      description:
        "Keep the lease for the next run until it idles; default true. False ends it now.",
    }),
  }),
  success: Schema.Struct({
    exitCode: Schema.Number,
    output: Schema.String,
    outputTruncated: Schema.Boolean,
    logPath: Schema.String,
    provider: Schema.String,
    leaseId: Schema.String,
    slug: Schema.String,
    reusedLease: Schema.Boolean,
    leaseEnded: Schema.Boolean,
  }),
  failure: OrchestratorMcpFailure,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Run a command on a remote runner")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ZmRunnersToolkit = Toolkit.make(RemoteRunTool);

export const layer = McpToolAccess.toLayer(
  ZmRunnersToolkit,
  Effect.gen(function* () {
    const runs = yield* RemoteRuns.make();
    const cwdOf = yield* ThreadFolder.make();
    return {
      remote_run: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
            Effect.flatMap((invocation) =>
              McpInvocationContext.requireThreadScope(invocation, "remote_run"),
            ),
          );
          const cwd = yield* cwdOf(scope.thread.threadId).pipe(
            Effect.orElseSucceed(() => undefined),
          );
          if (cwd === undefined) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "This thread has no folder to sync.",
            });
          }
          return yield* runs
            .run({
              cwd,
              command: input.command,
              provider: input.provider,
              machineClass: input.class,
              arch: input.arch,
              maxMinutes: input.maxMinutes ?? 30,
              keepWarm: input.keepWarm ?? true,
            })
            .pipe(
              Effect.mapError(
                (error) =>
                  new OrchestratorMcpFailure({
                    code: "orchestration_error",
                    message: error.message,
                  }),
              ),
            );
        }),
      ),
    };
  }),
);
