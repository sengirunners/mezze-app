/** `cloud_run_*`: an agent hands a task to a cloud sandbox, steers it and reads its result back. */
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { ZmCloudEnvironmentListed } from "@t3tools/zm-client/automations";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as RunTargets from "../automations/runTargets.ts";
import * as ThreadFolder from "../threadFolder.ts";
import * as CloudRuns from "./CloudRuns.ts";
import { CloudRunTarget, DiffSize, LiveState } from "./contract.ts";

const RunId = Schema.String.annotate({ description: "The runId cloud_run_launch returned." });

const Run = {
  runId: Schema.String,
  target: CloudRunTarget,
  environment: Schema.NullOr(Schema.String).annotate({
    description: "The cloud environment's name; null for the target's default one.",
  }),
  sessionUrl: Schema.String,
  repo: Schema.String,
};

const LaunchTool = Tool.make("cloud_run_launch", {
  description:
    "Hand a task to an agent in a cloud sandbox instead of this machine, seeded from this thread's GitHub repo: the branch as pushed (else the newest commit GitHub has), so push first if it needs your local commits; without GitHub access Claude uploads this checkout, up to 100 MB. The sandbox has no zm, bd or hub, and nobody answers its questions, so write a prompt that stands alone: the goal, the files to read, the checks to run. The run ends with its result: a Claude cloud run opens one pull request, a Codex cloud run finishes with a diff; read either back with cloud_run_status. Returns within seconds, once the session exists, with its link.",
  parameters: Schema.Struct({
    prompt: Schema.String.check(Schema.isMinLength(1)).annotate({
      description: "The whole task for the cloud agent.",
    }),
    target: Schema.optional(CloudRunTarget).annotate({
      description:
        "Where it runs, in the account's default environment; default claude-cloud. codex-cloud has no default environment, so a Codex cloud run takes `environment` instead; cursor-cloud answers why not.",
    }),
    environment: Schema.optional(Schema.String).annotate({
      description:
        "A cloud environment's name from cloud_run_environments, in place of target, when the user names one.",
    }),
    bead: Schema.optional(Schema.String).annotate({
      description: "A work item (e.g. zm-abc.1) to record the session link on.",
    }),
  }),
  success: Schema.Struct({
    ...Run,
    notice: Schema.NullOr(Schema.String).annotate({
      description: "What the target said about the launch, e.g. which commit the run starts from.",
    }),
    recorded: Schema.Boolean.annotate({
      description:
        "False: this server could not keep the run, so cloud_run_status will not find it.",
    }),
    recordedOnBead: Schema.Boolean,
  }),
  failure: OrchestratorMcpFailure,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Start a cloud run")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const StatusTool = Tool.make("cloud_run_status", {
  description:
    "Read a cloud run's state and result. pr-opened and done carry its pull request (URL, head SHA, and the run's summary from the body). ready means a Codex cloud run finished with a change: `diff` says how big, and cloud_run_diff reads it. Without either, `note` says what the state rests on.",
  parameters: Schema.Struct({ runId: RunId }),
  success: Schema.Struct({
    ...Run,
    state: Schema.Union([LiveState, Schema.Literals(["pr-opened", "done"])]),
    note: Schema.NullOr(Schema.String),
    diff: Schema.NullOr(DiffSize).annotate({
      description: "Files changed and lines added and removed, for a Codex cloud run.",
    }),
    pullRequest: Schema.NullOr(
      Schema.Struct({
        url: Schema.String,
        headSha: Schema.String,
        state: Schema.String,
        summary: Schema.String,
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Read a cloud run")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

/** The most of a diff handed to an agent; the session's page shows the whole. */
const DIFF_TOOL_CHARS = 60_000;

const DiffTool = Tool.make("cloud_run_diff", {
  description:
    "Read a Codex cloud run's change as a unified diff, the run's result, once cloud_run_status says ready. It only reads: nothing is applied to this checkout. A Claude cloud run's result is its pull request instead (cloud_run_status).",
  parameters: Schema.Struct({ runId: RunId }),
  success: Schema.Struct({
    runId: Schema.String,
    sessionUrl: Schema.String,
    diff: Schema.String.annotate({
      description: "A unified diff; a very long one is cut, with a note saying so.",
    }),
  }),
  failure: OrchestratorMcpFailure,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Read a cloud run's diff")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SendTool = Tool.make("cloud_run_send", {
  description:
    "Queue one more message to a running cloud run's session: a correction, an answer to what it was stuck on, a change of plan. It returns once the message is queued and does not wait for the run to answer; the reply is read on the session's page (sessionUrl), not here, and the run's result still arrives as its pull request (cloud_run_status). Fails when the session is archived or gone, or the target cannot take messages from a script. Send only what the run needs; it cannot see this thread.",
  parameters: Schema.Struct({
    runId: RunId,
    message: Schema.String.check(Schema.isMinLength(1)).annotate({
      description: "The whole message, as plain text.",
    }),
  }),
  success: Schema.Struct({
    runId: Schema.String,
    sessionUrl: Schema.String,
    note: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Message a cloud run")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const CancelTool = Tool.make("cloud_run_cancel", {
  description:
    "Stop a cloud run. A target that cannot be stopped by a script fails with how to stop it by hand.",
  parameters: Schema.Struct({ runId: RunId }),
  success: Schema.Struct({ runId: Schema.String }),
  failure: OrchestratorMcpFailure,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Stop a cloud run")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const EnvironmentsTool = Tool.make("cloud_run_environments", {
  description:
    "List the cloud environments the user named, which cloud_run_launch takes as environment: each name, its label, the target that runs it, the login that starts it (null: this server's own), and the vendor's environment id (null: that login's default). A Claude environment's `account` names the account it was added under (`label`), the one signed in now (`now`) and whether they match (`matches`). A launch into one that does not match is refused, so pick another; null means the check could not run, and no `account` means none was recorded: both launch as before.",
  // No `parameters`: the default empty parameters advertise the `type: object` MCP requires.
  success: Schema.Struct({
    environments: Schema.Array(ZmCloudEnvironmentListed),
  }),
  failure: OrchestratorMcpFailure,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "List cloud environments")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ZmCloudRunsToolkit = Toolkit.make(
  LaunchTool,
  StatusTool,
  DiffTool,
  SendTool,
  CancelTool,
  EnvironmentsTool,
);

const failure = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });

export const layer = McpToolAccess.toLayer(
  ZmCloudRunsToolkit,
  Effect.gen(function* () {
    const runs = yield* CloudRuns.make().pipe(Effect.provide(RunTargets.layer));
    const folderOf = yield* ThreadFolder.make();
    return {
      cloud_run_launch: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
            Effect.flatMap((invocation) =>
              McpInvocationContext.requireThreadScope(invocation, "cloud_run_launch"),
            ),
          );
          const cwd = yield* folderOf(scope.thread.threadId).pipe(
            Effect.orElseSucceed(() => undefined),
          );
          if (cwd === undefined) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "This thread has no folder to seed a cloud run from.",
            });
          }
          if (input.target !== undefined && input.environment !== undefined) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "Give target or environment, not both: an environment names its target.",
            });
          }
          return yield* runs
            .launch({
              cloud: input.environment ?? input.target ?? "claude-cloud",
              cwd,
              prompt: input.prompt,
              threadId: scope.thread.threadId,
              bead: input.bead ?? null,
            })
            .pipe(Effect.mapError(failure));
        }),
      ),
      cloud_run_status: McpToolAccess.readsAsCaller((input) =>
        runs.status(input.runId).pipe(Effect.mapError(failure)),
      ),
      cloud_run_diff: McpToolAccess.readsAsCaller((input) =>
        runs.diff(input.runId, DIFF_TOOL_CHARS).pipe(Effect.mapError(failure)),
      ),
      cloud_run_send: McpToolAccess.actsAsCaller((input) =>
        runs.send(input.runId, input.message).pipe(Effect.mapError(failure)),
      ),
      cloud_run_cancel: McpToolAccess.actsAsCaller((input) =>
        runs.cancel(input.runId).pipe(Effect.as({ runId: input.runId }), Effect.mapError(failure)),
      ),
      cloud_run_environments: McpToolAccess.readsAsCaller(() =>
        runs.environmentsChecked.pipe(
          Effect.map((environments) => ({ environments })),
          Effect.mapError(failure),
        ),
      ),
    };
  }),
);
