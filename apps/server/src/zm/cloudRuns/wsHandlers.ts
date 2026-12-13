import { ProjectId } from "@t3tools/contracts";
import type {
  ZmCloudEnvironment,
  ZmCloudEnvironmentCaptureInput,
  ZmCloudEnvironmentRelabelInput,
  ZmCloudEnvironmentRemoveInput,
  ZmCloudRun,
  ZmCloudRunDiffInput,
  ZmCloudRunLaunchInput,
  ZmCloudRunSendInput,
  ZmCloudRunsInput,
  ZmCloudRunStatusInput,
} from "@t3tools/zm-client/automations";
import { ZM_WS_METHODS } from "@t3tools/zm-client/rpc";
import { ZmError } from "@t3tools/zm-client/schema";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as RunTargets from "../automations/runTargets.ts";
import * as CloudRuns from "./CloudRuns.ts";
import { ZmCloudReach } from "./reach.ts";

/** Each status read asks GitHub for the run's pull request, so the list stays short. */
const CLOUD_RUNS_SHOWN = 10;
/** A diff is shown as text; a longer one is cut, and the task's page shows the whole. */
const DIFF_SHOWN_CHARS = 200_000;

const toZmError = (error: { readonly message: string }) =>
  new ZmError({ reason: "command_failed", message: error.message });

/** A run as clients read it, naming its environment by label while the environment exists. */
const toZmCloudRun = (
  run: CloudRuns.RecentRun,
  environments: ReadonlyArray<{ readonly name: string; readonly label: string }>,
): ZmCloudRun => ({
  runId: run.runId,
  target: run.target,
  environment:
    run.environment === null
      ? null
      : {
          name: run.environment,
          label:
            environments.find((environment) => environment.name === run.environment)?.label ??
            run.environment,
        },
  sessionUrl: run.sessionUrl,
  repo: run.repo,
  launchedAt: run.launchedAt,
  state: run.state,
  note: run.note,
  pullRequest:
    run.pullRequest === null
      ? null
      : {
          url: run.pullRequest.url,
          state: run.pullRequest.state,
          summary: run.pullRequest.summary,
        },
  diff: run.diff,
});

/** The `zm.cloud*` RPCs (spread into makeZmAutomationWsHandlers). */
export const makeZmCloudRunWsHandlers = Effect.fn("zm.cloudRuns.makeWsHandlers")(function* () {
  const cloudRuns = yield* CloudRuns.make().pipe(Effect.provide(RunTargets.layer));
  const projects = yield* ProjectStore.ProjectStoreV2;
  // Claude Code asks before it starts in a folder it was not told to trust; the project a person
  // used last is where they most likely accepted that.
  const trustedFolder = projects.list().pipe(
    Effect.map(
      (rows) =>
        rows
          .filter((row) => row.deletedAt === null && row.archivedAt === null)
          .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]?.workspaceRoot ??
        process.cwd(),
    ),
    Effect.mapError(toZmError),
  );
  // The server's shared cache; a server built without it (handler tests) lists no logins.
  const reach = yield* Effect.serviceOption(ZmCloudReach);
  // An unreadable environments file still lists the runs, by environment name.
  const labels = cloudRuns.environments.pipe(Effect.orElseSucceed(() => []));
  return {
    [ZM_WS_METHODS.cloudRuns]: (input: ZmCloudRunsInput) =>
      Effect.all([cloudRuns.recent(CLOUD_RUNS_SHOWN, input.repo), labels]).pipe(
        Effect.map(([runs, environments]) => ({
          runs: runs.map((run) => toZmCloudRun(run, environments)),
        })),
        Effect.mapError(toZmError),
      ),
    [ZM_WS_METHODS.cloudRunStatus]: (input: ZmCloudRunStatusInput) =>
      Effect.all([cloudRuns.status(input.runId), labels]).pipe(
        Effect.map(([run, environments]) => toZmCloudRun(run, environments)),
        Effect.mapError(toZmError),
      ),
    [ZM_WS_METHODS.cloudRunLaunch]: Effect.fn("zm.cloudRuns.wsLaunch")(function* (
      input: ZmCloudRunLaunchInput,
    ) {
      const project = yield* projects
        .get(ProjectId.make(input.projectId))
        .pipe(Effect.mapError(toZmError));
      if (Option.isNone(project)) {
        return yield* new ZmError({
          reason: "command_failed",
          message: `No project ${input.projectId} on this server.`,
        });
      }
      const run = yield* cloudRuns
        .launch({
          cloud: input.environment,
          cwd: project.value.workspaceRoot,
          prompt: input.prompt,
          threadId: null,
          bead: null,
        })
        .pipe(Effect.mapError(toZmError));
      return { runId: run.runId, sessionUrl: run.sessionUrl, notice: run.notice };
    }),
    [ZM_WS_METHODS.cloudRunSend]: (input: ZmCloudRunSendInput) =>
      cloudRuns.send(input.runId, input.message).pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.cloudRunDiff]: (input: ZmCloudRunDiffInput) =>
      cloudRuns.diff(input.runId, DIFF_SHOWN_CHARS).pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.cloudEnvironments]: (_input: {}) =>
      Effect.all({
        environments: cloudRuns.environmentsChecked,
        adapters: cloudRuns.environmentAdapters,
      }).pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.cloudReach]: (_input: {}) =>
      Option.isNone(reach)
        ? Effect.succeed({ logins: [] })
        : cloudRuns.listers.pipe(
            Effect.flatMap((listers) => reach.value.read({ listers, cwd: trustedFolder })),
            Effect.map((logins) => ({
              logins: logins.map(({ environments, ...login }) => ({
                ...login,
                environments: environments.map(({ name, id }) => ({ name, environmentId: id })),
              })),
            })),
          ),
    [ZM_WS_METHODS.cloudEnvironmentAdd]: (input: ZmCloudEnvironment) =>
      cloudRuns.addEnvironment(input).pipe(Effect.as({}), Effect.mapError(toZmError)),
    [ZM_WS_METHODS.cloudEnvironmentCapture]: (input: ZmCloudEnvironmentCaptureInput) =>
      cloudRuns.captureEnvironment(input).pipe(
        Effect.map((environmentId) => ({ environmentId })),
        Effect.mapError(toZmError),
      ),
    [ZM_WS_METHODS.cloudEnvironmentDiscover]: Effect.fn("zm.cloudRuns.wsDiscover")(function* (
      input: ZmCloudEnvironmentCaptureInput,
    ) {
      const environments = yield* cloudRuns
        .discoverEnvironments({ ...input, cwd: yield* trustedFolder })
        .pipe(Effect.mapError(toZmError));
      return {
        environments: environments.map(({ name, id }) => ({ name, environmentId: id })),
      };
    }),
    [ZM_WS_METHODS.cloudEnvironmentRelabel]: (input: ZmCloudEnvironmentRelabelInput) =>
      cloudRuns.relabelEnvironment(input).pipe(Effect.as({}), Effect.mapError(toZmError)),
    [ZM_WS_METHODS.cloudEnvironmentRemove]: (input: ZmCloudEnvironmentRemoveInput) =>
      cloudRuns.removeEnvironment(input.name).pipe(Effect.as({}), Effect.mapError(toZmError)),
  };
});
