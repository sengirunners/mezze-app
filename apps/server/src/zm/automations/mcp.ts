/**
 * MCP tools for a scheduled task's file form. Saving one starts threads later, so it takes
 * schedule_task's access rule: modes no broader than the caller's, never from a linked caller.
 */
import {
  OrchestratorMcpFailure,
  type ProviderInteractionMode,
  type RuntimeMode,
  ScheduledTaskId,
} from "@t3tools/contracts";
import {
  AutomationDigest,
  AutomationHealth,
  AutomationRunOutcome,
  AutomationRunStatus,
  ZmAutomationPublishPlan,
  ZmAutomationTeamSetResult,
} from "@t3tools/zm-client/automations";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Yaml from "yaml";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { interactionModeRank, runtimeModeRank } from "../../mcp/delegatedTaskModes.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as Automations from "./Automations.ts";
import { publishFromThread } from "./publish.ts";
import * as Repair from "./repair.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ScheduledTaskService.ScheduledTaskService,
  ThreadManagementService.ThreadManagementService,
  SqlClient.SqlClient,
];

const FileResult = Schema.Struct({
  scheduledTaskId: ScheduledTaskId,
  file: Schema.String,
});

const GetScheduledTaskFileTool = Tool.make("get_scheduled_task_file", {
  description:
    "A scheduled task as a Markdown file: YAML frontmatter (gh aw fields: name, description, labels, on, action, engine, timeout-minutes, catch-up, digest, ...) and the prompt as body. Also its health, recent runs (an agent run's `outcome` is acted, noop or held once judged), `noopStreak` (runs in a row that found nothing; at 10 Z3 asks the owner, unless the file sets `noop: expected`) and newest digest (`digest: {every: <N> runs | <N>d}` asks for them).",
  parameters: Schema.Struct({ scheduledTaskId: ScheduledTaskId }),
  success: Schema.Struct({
    ...FileResult.fields,
    health: AutomationHealth,
    recentRuns: Schema.Array(
      Schema.Struct({
        status: AutomationRunStatus,
        startedAt: Schema.String,
        result: Schema.NullOr(Schema.String),
        outcome: Schema.NullOr(AutomationRunOutcome),
      }),
    ),
    noopStreak: Schema.Int,
    digest: Schema.NullOr(AutomationDigest),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Read a scheduled task's file")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const PutScheduledTaskFileTool = Tool.make("put_scheduled_task_file", {
  description:
    'Save a scheduled task from its file, as get_scheduled_task_file returns it. Omit `scheduledTaskId` to create; a new file without `project` uses yours, without `engine` runs Claude Sonnet. Where jobs are published to zm projects a new job needs `team: <project>` in its file or `visibility: "this_machine"`. `on.schedule` takes `daily around 05:00 America/Los_Angeles`, `weekly on monday at 9:00`, `every 2h` or cron.',
  parameters: Schema.Struct({
    scheduledTaskId: Schema.optional(ScheduledTaskId),
    file: Schema.String,
    visibility: Schema.optional(Schema.Literal("this_machine")),
  }),
  success: Schema.Struct({
    ...FileResult.fields,
    webhookUrl: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Save a scheduled task's file")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const AutomationPublishPlanTool = Tool.make("automation_publish_plan", {
  description:
    "Read-only: for each scheduled task (or the given ones), whether it is local, published to a zm project or kept here, its `team`, the project its folder suggests and why, what readers of that project would see, and who they are. Nothing is published by reading this; `set_automation_team` does that.",
  parameters: Schema.Struct({ scheduledTaskIds: Schema.optional(Schema.Array(ScheduledTaskId)) }),
  success: ZmAutomationPublishPlan,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Plan what would be published")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const SetAutomationTeamTool = Tool.make("set_automation_team", {
  description:
    "Set the zm project (`team`, a slug) that each scheduled task is published into, or null to keep it on this machine only. Names, schedules and full prompts become readable by that project's people, so read `automation_publish_plan` first. The project must be on this install's list; otherwise the task stays here and says why.",
  parameters: Schema.Struct({
    scheduledTaskIds: Schema.Array(ScheduledTaskId).check(Schema.isMinLength(1)),
    team: Schema.NullOr(Schema.String),
  }),
  success: ZmAutomationTeamSetResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Set a task's team project")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const RepairScheduledTaskTool = Tool.make("repair_scheduled_task", {
  description:
    "Repair a failing agent scheduled task: Sonnet reads its file and failing runs and may only fix a broken command, tighten scope, add a dedupe step or a cutoff in the prompt. Applied, the task is turned on and run once. Once per task per day; otherwise `reason` says why not.",
  parameters: Schema.Struct({ scheduledTaskId: ScheduledTaskId }),
  success: Schema.Struct({
    repaired: Schema.Boolean,
    kind: Schema.optional(Schema.String),
    why: Schema.optional(Schema.String),
    reason: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  // The repair's `claude -p` call.
  dependencies: [
    ...dependencies,
    ChildProcessSpawner.ChildProcessSpawner,
    FileSystem.FileSystem,
    Path.Path,
  ],
})
  .annotate(Tool.Title, "Repair a scheduled task")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const AutomationPublishTool = Tool.make("automation_publish", {
  description:
    "Only inside a scheduled automation's run, from its own thread: publish findings to the job's desk, the page teammates read. `blocks` maps a name (lowercase slug) to a block or to null, which removes that name; at most 12 names, 16 KiB a block. Every block has `type`, `title` (80 bytes) and `as_of` (RFC 3339), and may have `order`, `fresh_for` (`24h`) and `alert` ({level: warn|act, text}). Types: `stat` {value, unit?, target?}; `series` {points: [{t, v}] up to 400, unit?}; `table` {columns: [text] up to 8, rows: [[text|number]] up to 50}; `text` {markdown, 4 KiB}; `items` {items: [{title, url, at, kind: link|video|image, note?}]}. Publish results only, never secrets or a transcript. A job whose file says `share: off` keeps everything on this machine.",
  parameters: Schema.Struct({
    blocks: Schema.Record(Schema.String, Schema.NullOr(Schema.Unknown)),
  }),
  success: Schema.Struct({
    published: Schema.Boolean,
    keys: Schema.Array(Schema.String),
    note: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Publish to the job's desk")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ZmAutomationsToolkit = Toolkit.make(
  GetScheduledTaskFileTool,
  PutScheduledTaskFileTool,
  AutomationPublishPlanTool,
  SetAutomationTeamTool,
  RepairScheduledTaskTool,
  AutomationPublishTool,
);

const toFailure = (cause: unknown) =>
  new OrchestratorMcpFailure({
    code:
      typeof cause === "object" &&
      cause !== null &&
      "_tag" in cause &&
      cause._tag === "AutomationFileError"
        ? "invalid_request"
        : "orchestration_error",
    message:
      typeof cause === "object" && cause !== null && "message" in cause
        ? String(cause.message)
        : String(cause),
  });

/** The modes a file asks for, read ahead of the save so access can bound them. */
const fileModes = (
  file: string,
): { runtimeMode?: RuntimeMode; interactionMode?: ProviderInteractionMode } => {
  try {
    const frontmatter = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---/.exec(file)?.[1];
    const parsed: unknown = frontmatter === undefined ? undefined : Yaml.parse(frontmatter);
    if (typeof parsed !== "object" || parsed === null) return {};
    const record = parsed as Record<string, unknown>;
    const runtime = record["runtime-mode"];
    const interaction = record["interaction-mode"];
    return {
      ...(typeof runtime === "string" ? { runtimeMode: runtime as RuntimeMode } : {}),
      ...(typeof interaction === "string"
        ? { interactionMode: interaction as ProviderInteractionMode }
        : {}),
    };
  } catch {
    return {};
  }
};

const narrower = <A>(rank: (mode: A) => number, left: A, right: A | undefined) =>
  right !== undefined && rank(right) < rank(left) ? right : left;

export const layer = McpToolAccess.toLayer(
  ZmAutomationsToolkit,
  // Built once here, where the cloud environments' services are in reach; a handler is not.
  Effect.gen(function* () {
    const automations = yield* Automations.make;
    const repairing = yield* Automations.make.pipe(Effect.provide(Repair.layer));
    return {
      get_scheduled_task_file: McpToolAccess.reads(({ scheduledTaskId }) =>
        Effect.gen(function* () {
          const { text } = yield* automations.getFile(scheduledTaskId);
          const { automations: summaries } = yield* automations.list();
          const summary = summaries.find((entry) => entry.taskId === scheduledTaskId);
          return {
            scheduledTaskId,
            file: text,
            health: summary?.health ?? "healthy",
            recentRuns: (summary?.runs ?? []).map((run) => ({
              status: run.status,
              startedAt: run.startedAt,
              result: run.error ?? run.result,
              outcome: run.outcome ?? null,
            })),
            noopStreak: summary?.noopStreak ?? 0,
            digest: summary?.digest ?? null,
          };
        }).pipe(Effect.mapError(toFailure)),
      ),
      put_scheduled_task_file: McpToolAccess.startsThreads(
        ({ file }) => fileModes(file),
        ({ scheduledTaskId, file, visibility }, modes) =>
          Effect.gen(function* () {
            const scope = yield* McpInvocationContext.McpInvocationContext;
            const threads = yield* ThreadManagementService.ThreadManagementService;
            const callerThreadId = scope.thread?.threadId;
            const callerThread =
              callerThreadId === undefined ? null : yield* threads.getThreadShell(callerThreadId);
            const asked = fileModes(file);
            const saved = yield* automations.putFile(
              { taskId: scheduledTaskId, text: file },
              {
                origin: { createdBy: "agent", creationSource: "mcp" },
                defaults: callerThread === null ? undefined : { projectId: callerThread.projectId },
                visibility,
                check: Effect.fn("zm.automations.mcpCheck")(function* (fields, existing) {
                  if (
                    fields.threadId != null &&
                    fields.threadId !== existing?.threadId &&
                    fields.threadId !== callerThreadId
                  ) {
                    return yield* new OrchestratorMcpFailure({
                      code: "invalid_request",
                      message: "A task can bind only to its current thread or to yours.",
                    });
                  }
                  // Unnamed modes come from the caller, never broader than the task had.
                  const runtimeMode =
                    asked.runtimeMode ??
                    narrower(runtimeModeRank, modes.runtimeMode, existing?.runtimeMode);
                  const interactionMode =
                    asked.interactionMode ??
                    narrower(interactionModeRank, modes.interactionMode, existing?.interactionMode);
                  const bound =
                    fields.threadId == null
                      ? null
                      : yield* threads
                          .getThreadShell(fields.threadId)
                          .pipe(Effect.mapError(toFailure));
                  if (
                    bound != null &&
                    (runtimeModeRank(bound.runtimeMode) > runtimeModeRank(modes.runtimeMode) ||
                      interactionModeRank(bound.interactionMode) >
                        interactionModeRank(modes.interactionMode))
                  ) {
                    return yield* new OrchestratorMcpFailure({
                      code: "runtime_mode_escalation_denied",
                      message: "That task runs in a thread with broader modes than yours.",
                    });
                  }
                  return { ...fields, runtimeMode, interactionMode };
                }),
              },
            );
            // The caller may start this task's runs: its modes are within the caller's.
            return {
              scheduledTaskId: ScheduledTaskId.make(saved.taskId),
              file: saved.text,
              ...(saved.webhookUrl === null ? {} : { webhookUrl: saved.webhookUrl }),
            };
          }).pipe(Effect.mapError(toFailure)),
        { refused: "schedule tasks in this environment" },
      ),
      // The run is the caller's own thread's: no parameter names a task, so no run writes another's.
      automation_publish: McpToolAccess.actsAsCaller(({ blocks }) =>
        Effect.gen(function* () {
          const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
            Effect.flatMap((invocation) =>
              McpInvocationContext.requireThreadScope(invocation, "automation_publish"),
            ),
          );
          const outcome = yield* publishFromThread(scope.thread.threadId, blocks).pipe(
            Effect.mapError(toFailure),
          );
          if (outcome.published) return { published: true, keys: outcome.keys };
          if (outcome.reason === "no_run") {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message:
                "Only a scheduled automation's running run can publish, from its own thread.",
            });
          }
          if (outcome.reason === "not_shared") {
            return {
              published: false,
              keys: [],
              note: "This job's file says `share: off`, so nothing it publishes leaves this machine.",
            };
          }
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `The blocks do not fit the desk's schema: ${outcome.detail}.`,
          });
        }),
      ),
      automation_publish_plan: McpToolAccess.reads(({ scheduledTaskIds }) =>
        automations.plan(scheduledTaskIds).pipe(Effect.mapError(toFailure)),
      ),
      set_automation_team: McpToolAccess.writesEnvironment(({ scheduledTaskIds, team }) =>
        automations.setTeam(scheduledTaskIds, team).pipe(Effect.mapError(toFailure)),
      ),
      repair_scheduled_task: McpToolAccess.writesEnvironment(({ scheduledTaskId }) =>
        Effect.gen(function* () {
          const outcome = yield* repairing.repair(scheduledTaskId);
          return outcome.repaired
            ? { repaired: true, kind: outcome.kind, why: outcome.why }
            : { repaired: false, reason: outcome.reason };
        }).pipe(Effect.mapError(toFailure)),
      ),
    };
  }),
);
