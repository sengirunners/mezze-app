/**
 * Z3 automations (zm-eakh.16) over upstream's scheduled tasks: the list with health and recent
 * runs, a task's run history, and the loop that ends runs, pauses failing tasks and sweeps.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- One sync stat: does the project have a git checkout.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Joins the checkout path for that stat.
import * as NodePath from "node:path";
import { NEEDS_CONTEXT } from "@t3tools/zm-client/decisions";
import { sharedBlocks } from "@t3tools/zm-client/deskUrl";
import {
  CommandId,
  MessageId,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
  type OrchestratorMcpFailure,
  RunId,
  type ScheduledTask,
  type ScheduledTaskUpsertInput,
  ThreadId,
} from "@t3tools/contracts";
import {
  AUTO_PAUSE_AFTER_FAILURES,
  type AutomationDigest,
  type AutomationRunOutcome,
  type AutomationSummary,
  NOOP_STREAK_NOTIFY,
  RECENT_RUN_COUNT,
  ZmAutomationList,
  type ZmAutomationProjectsSetInput,
} from "@t3tools/zm-client/automations";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as SqlClient from "effect/sql/SqlClient";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as CloudRuns from "../cloudRuns/CloudRuns.ts";
import { CloudRunTarget } from "../cloudRuns/contract.ts";
import { forkParked } from "../../serverActivation.ts";
import {
  type AutomationFields,
  beadId,
  DIGEST_RUNS_MAX,
  displaySchedule,
  parseDigestEvery,
  readAutomationFile,
  sameSchedule,
  scheduleTextIsCurrent,
  writeAutomationFile,
} from "./automationFile.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import * as AutomationStore from "./AutomationStore.ts";
import * as DefinitionWrites from "./DefinitionWrites.ts";
import * as FixLane from "./fixLane.ts";
import * as LocalTaskState from "./LocalTaskState.ts";
import * as OutcomeJudge from "./outcomeJudge.ts";
import * as ReasonJudge from "./reasonJudge.ts";
import * as Repair from "./repair.ts";
import * as RunTargets from "./runTargets.ts";
import { ZmRunTargets } from "./runTargets.ts";
import { isOfflineError, isQuietItem } from "./offline.ts";
import {
  AutomationFileError,
  checkedTeam,
  publishPlan,
  setPublishProjects,
  teamChoiceRefusal,
} from "./publishPlan.ts";
import * as PublishLookups from "./publishLookups.ts";
import { ZmAutomationRecordStore } from "./ZmStoreScheduledTasks.ts";
import { compileSchedule } from "./schedule.ts";
import { type Relaunch, RelaunchError, settleRun } from "./settleRun.ts";
import { settleRunThread, stopExpiredRunTurns } from "./settleRunThread.ts";
import { sharedRunRow, shareableUrl, teamLink } from "./sharedRun.ts";

const LOOK_EVERY = "15 seconds";
const DIGEST_EVERY = "5 minutes";
const JUDGE_EVERY = "1 minute";
/** Runs the outcome judge reads per pass. */
const JUDGE_BATCH = 5;
/** Older runs are never judged, so the first start does not read a task's whole history. */
const JUDGE_LOOKBACK_MS = 24 * 60 * 60_000;
const encodeRow = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
/** Settled runs whose shared rows one pass builds; each failed one is a Haiku call. */
const SHARE_BATCH = 10;
/** How long a succeeded agent run's shared row waits for the outcome judge. */
const OUTCOME_WAIT_MS = 10 * 60_000;
const HEAL_EVERY = "30 seconds";
/** How often an open ask is read back from zm. */
const ASK_CHECK_MS = 5 * 60_000;
/** Enough history to see three failures past a few skips. */
const STREAK_WINDOW = 20;

const NOOP_BRIEF_A = [
  'Brief if the owner chose "Stop the repeat wakes":',
  "1. Read the job with get_scheduled_task_file and find what fires it.",
  "2. For a webhook, find the sender (a gate script or service) and make it post only when the state it watches changes. Hold on a change of state, never on a timer.",
  "3. For a schedule, lengthen it, or put a cheap `action: run` check in front that wakes the agent only when there is work.",
  "4. Watch the next runs: noopStreak in get_scheduled_task_file should fall, and real work must still wake the job.",
].join("\n");

const NOOP_BRIEF_B = [
  'Brief if the owner chose "It is meant to be quiet":',
  "1. Read the job with get_scheduled_task_file.",
  "2. Add `noop: expected` to its frontmatter and save it with put_scheduled_task_file. Change nothing else.",
  "3. Mezze then never asks about its no-ops again; removing the key re-arms the ask.",
].join("\n");

const summarize = (
  task: ScheduledTask,
  metaRow: AutomationStore.MetaRow | undefined,
  runs: ReadonlyArray<AutomationStore.StoredRun>,
  digest: AutomationDigest | undefined,
): AutomationSummary => {
  const meta = metaRow?.meta ?? AutomationStore.DEFAULT_META;
  const streak = AutomationStore.failureStreak(runs, metaRow?.healthResetAt ?? null);
  return {
    taskId: task.id,
    title: task.title,
    description: meta.description,
    labels: meta.labels,
    family: meta.family,
    desk: meta.desk,
    share: meta.share,
    team: meta.team,
    action: meta.action,
    scheduleText: displaySchedule(task, meta),
    target: meta.target,
    owner: meta.owner,
    health: AutomationStore.healthOf({
      enabled: task.enabled,
      failureStreak: streak,
      offline: AutomationStore.failingOffline(runs, metaRow?.healthResetAt ?? null),
    }),
    failureStreak: streak,
    noopStreak: AutomationStore.noopStreak(runs),
    autoPausedAt: task.enabled ? null : (metaRow?.autoPausedAt ?? null),
    incidentAt: streak > 0 ? (metaRow?.incidentAt ?? null) : null,
    digest: digest ?? null,
    fixThreadId: metaRow?.fixLane?.threadId ?? null,
    askId: metaRow?.askId ?? null,
    reportingTo: meta.signal !== null && metaRow?.signalClosed !== meta.signal ? meta.signal : null,
    heldBy: metaRow?.heldBy ?? null,
    runs: runs.slice(0, RECENT_RUN_COUNT).map(AutomationStore.publicRun),
  };
};

const FAILED: ReadonlySet<string> = new Set(["failed", "expired", "lost"]);
/** Work statuses of a bead nobody works on any more. */
const CLOSED_WORK: ReadonlySet<string> = new Set(["done", "closed"]);

/**
 * Why a task needs a person now, or null. A person's pause (or a finished one-time job) is not
 * trouble; a one-time job that failed and Z3's own pause are.
 */
const troubleOf = (
  task: Pick<ScheduledTask, "enabled" | "schedule" | "blockedByPolicy">,
  autoPausedAt: string | null,
  failureStreak: number,
): string | null => {
  if (!task.enabled && autoPausedAt !== null) {
    return `it failed ${timesInARow(Math.max(failureStreak, 1))} and Mezze paused it.`;
  }
  if (task.enabled && task.blockedByPolicy !== undefined) {
    return `a policy keeps it from running (${task.blockedByPolicy}).`;
  }
  if (failureStreak > 0 && (task.enabled || task.schedule.type === "once")) {
    return failureStreak === 1
      ? "its last run failed."
      : `it failed ${timesInARow(failureStreak)}.`;
  }
  return null;
};

/**
 * Green runs in a row that end a task's trouble: one success between failures is not a recovery,
 * so the card stays open (and zm counts the next failure on it) rather than being withdrawn and
 * filed again on every flake (zm-eakh.54.27).
 */
const RECOVERY_RUNS = 3;

/** How long a job that runs too rarely for RECOVERY_RUNS stays green before its card goes. */
const RARE_JOB_GREEN_MS = 3 * 24 * 60 * 60_000;

/**
 * Whether a task in no trouble now has truly recovered, so its card can go: a person turned it
 * off, a one-time job finished, its last RECOVERY_RUNS settled runs since the health reset
 * succeeded (fewer, with no failure among them, when its trouble was never a failed run), or a
 * job that runs rarely has stayed green for three days since its last failure.
 */
const recovered = (
  task: Pick<ScheduledTask, "enabled" | "schedule">,
  runs: ReadonlyArray<AutomationStore.StoredRun>,
  healthResetAt: string | null,
) => {
  if (!task.enabled || task.schedule.type === "once") return true;
  let green = 0;
  let newestGreen: string | undefined;
  for (const run of runs) {
    if (healthResetAt !== null && run.startedAt <= healthResetAt) break;
    if (run.status === "running" || run.status === "skipped") continue;
    if (run.status === "failed" && isOfflineError(run.error)) continue;
    if (FAILED.has(run.status)) {
      return (
        newestGreen !== undefined &&
        Date.parse(newestGreen) - Date.parse(run.startedAt) >= RARE_JOB_GREEN_MS
      );
    }
    newestGreen ??= run.startedAt;
    green += 1;
    if (green >= RECOVERY_RUNS) return true;
  }
  return true;
};

/** zm's cap on a repeat's `latest` line (cleanRepeat). */
const LATEST_MAX_BYTES = 300;

/** zm's repeat key syntax (3 to 120 letters, digits, `.`, `:`, `-`, `_`). */
const REPEAT_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,119}$/;

/** The repeat key of a task's card: the task's id as syntax; none when zm would not take it. */
const repeatKeyOf = (taskId: string): string | undefined => {
  const key = `automation:${taskId}`;
  return REPEAT_KEY.test(key) ? key : undefined;
};

/** The zone upstream's scheduler reads a time of day in (DateTime.withCurrentZoneLocal). */
const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** An `owner:` that names a bead (`harbor-921e5.4`, `bd:zm-yrms`), not a person or team. */
const ownerBead = beadId;
/** The title of the owner item Z3 files, and fix agents are told to file, for a task. */
const ownerTitle = (task: Pick<ScheduledTask, "title">) => `Automation: ${task.title}`;

/** Where the heal ask lives: show and withdraw must name the project the ask was filed in. */
const askProjectOf = (row: AutomationStore.MetaRow, cwd: string | null) =>
  RunTargets.zmProjectFor(ownerBead(row.meta.owner), cwd);

/**
 * Where the trouble began (its oldest failure in a row, else the policy or Z3's pause): a flip
 * to failing that gets one fix agent.
 */
const flipOf = (
  task: Pick<ScheduledTask, "enabled" | "blockedByPolicy">,
  autoPausedAt: string | null,
  failing: ReadonlyArray<AutomationStore.StoredRun>,
) =>
  failing.at(-1)?.startedAt ??
  (task.enabled && task.blockedByPolicy !== undefined
    ? `policy:${task.blockedByPolicy}`
    : `paused:${autoPausedAt ?? ""}`);

/** The flip's first error line with numbers masked, so the same failure on a later run matches. */
const failureKey = (failing: ReadonlyArray<AutomationStore.StoredRun>, trouble: string) => {
  const first = failing.at(-1);
  const text = first === undefined ? trouble : (first.error ?? first.result ?? first.status);
  const line = text.split("\n").find((part) => part.trim() !== "") ?? "";
  return line.trim().replace(/\d+/g, "#").slice(0, 200);
};

/** `labels: [advisory]`: a job that blocks no merge, so a person decides rather than agents. */
const isAdvisory = (labels: ReadonlyArray<string>) =>
  labels.some((label) => label.toLowerCase() === "advisory");

const FIX_TOPIC = "automation-fix";
/**
 * zm keeps an answered ask's item-and-topic slot, so each card Z3 files gets its own topic, from
 * when it was filed; one open card per job is the repeat key's job.
 */
const fixTopic = (nowMs: number) =>
  `${FIX_TOPIC}-${DateTime.formatIso(DateTime.makeUnsafe(nowMs)).slice(0, 19).replace(/[-:]/g, "").toLowerCase()}`;

const timesInARow = (failures: number) => (failures === 1 ? "once" : `${failures} times in a row`);

/**
 * When the day's fix agents could not fix a task, or none could start: a person decides. Z3
 * recommends another agent with their answer (a); choice `b` turns the job off on both cards.
 */
const stuckAsk = (input: {
  readonly taskId: string;
  readonly topic: string;
  readonly title: string;
  readonly work: string | null;
  readonly trouble: string | null;
  readonly tried: number;
  readonly repeat: boolean;
  readonly advisory: boolean;
}): RunTargets.NoteAsk => {
  const { title, tried } = input;
  const history = input.repeat
    ? "It fails the same way it did before a fix agent last worked on it. "
    : tried > 0
      ? `Mezze's fix agents tried ${tried === 1 ? "once" : `${tried} times`} in the last day and could not fix it. `
      : "Mezze could not start a fix agent for it. ";
  const context =
    `The automation ${title} ` +
    (input.advisory ? "is advisory: it blocks no merge, and it " : "") +
    `needs a person` +
    (input.trouble === null ? ". " : `: ${input.trouble} `) +
    history +
    "Their notes and failed runs are in Automations.";
  const repeatKey = repeatKeyOf(input.taskId);
  // zm takes at most LATEST_MAX_BYTES of it; a longer one goes unsent rather than refuse the card.
  const latestLine = input.trouble === null ? undefined : sentence(input.trouble);
  const latest =
    repeatKey && latestLine && new TextEncoder().encode(latestLine).length <= LATEST_MAX_BYTES
      ? latestLine
      : undefined;
  const base = {
    work: input.work,
    topic: input.topic,
    searched: "Nothing else covers this job.",
    // One card per broken job while it stays broken: zm counts each later failure on it.
    ...(repeatKey ? { repeatKey } : {}),
    ...(latest !== undefined ? { latest } : {}),
  };
  if (input.advisory) {
    return {
      ...base,
      title: `${title} keeps failing`,
      question: `${title} is advisory and still failing. Make it a signal, or pause it?`,
      context,
      choices: [
        "Make it a signal | It keeps running and reports its red on a bead, without asking | A real break there is only a bead comment",
        "Pause it | The job stays off until someone turns it on | Its check stops",
      ],
      recommend: "a",
      why: "A signal keeps the check's findings coming to a bead instead of hiding them.",
    };
  }
  return {
    ...base,
    title: `${title} needs a person`,
    question: `${title} is still broken. What should Mezze do?`,
    context,
    choices: [
      "Try again | Mezze starts another fix agent now, which reads your answer | Another agent run is spent",
      "Turn it off | The job stays off until someone turns it on | The job's work stops",
    ],
    recommend: "a",
    why:
      tried > 0 || input.repeat
        ? "The job's work is still needed; the next agent reads your answer and the earlier agents' notes."
        : "The job's work is still needed; say what is missing and an agent starts with your answer.",
  };
};

/** "its last run failed." as a line of its own: "Its last run failed." */
const sentence = (text: string) => {
  const line = text.trim();
  return `${line.charAt(0).toUpperCase()}${line.slice(1)}`;
};

const withoutRepeat = ({ repeatKey: _key, latest: _latest, ...ask }: RunTargets.NoteAsk) => ask;

export type RepairOutcome =
  | {
      readonly repaired: true;
      readonly kind: Repair.RepairProposal["kind"];
      readonly why: string;
      readonly oldPrompt: string;
      readonly newPrompt: string;
    }
  | { readonly repaired: false; readonly reason: string };

const refused = (reason: string): RepairOutcome => ({ repaired: false, reason });

/** Over any run target service; tests pass a fake. */
export const makeWith = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const targets = yield* ZmRunTargets;
  const model = yield* Effect.serviceOption(Repair.ZmAutomationModel);
  const outcomeJudge = yield* Effect.serviceOption(OutcomeJudge.ZmOutcomeJudge);
  const reasonJudge = yield* Effect.serviceOption(ReasonJudge.ZmReasonJudge);
  const threadLaunch = yield* Effect.serviceOption(ThreadLaunchService.ThreadLaunchService);
  const orchestrator = yield* Effect.serviceOption(Orchestrator.OrchestratorV2);
  const serverSettings = yield* Effect.serviceOption(ServerSettingsService);
  const cloudRuns = yield* Effect.serviceOption(CloudRuns.ZmCloudRuns);
  // Every task write goes through one of these; a store of record elsewhere provides its own.
  const providedDefinitions = yield* Effect.serviceOption(DefinitionWrites.DefinitionWrites);
  const definitions = Option.isSome(providedDefinitions)
    ? providedDefinitions.value
    : yield* DefinitionWrites.makeLocal;
  const providedLocal = yield* Effect.serviceOption(LocalTaskState.LocalTaskState);
  const local = Option.isSome(providedLocal)
    ? providedLocal.value
    : yield* LocalTaskState.makeLocal;
  const foundStore = yield* Effect.serviceOption(ZmAutomationRecordStore);
  /** The zm projects this server publishes into now; none when no store is wired (tests). */
  const listClaim = Option.isSome(foundStore) ? foundStore.value.claim : null;
  const publishProjects = listClaim?.projects ?? Effect.succeed<ReadonlyArray<string>>([]);
  const lookups = yield* Effect.serviceOption(PublishLookups.ZmPublishLookups);
  const askCheckedAt = new Map<string, number>();
  /** The newest failure a keyed re-ask was sent for, per task (countRepeat). */
  const repeatTried = new Map<string, string>();
  const askFailedAt = new Map<string, number>();
  /** Fix agents the network cut off, per task: when the first ended, the wait, the next try. */
  const laneOffline = new Map<
    string,
    { readonly firstAt: number; readonly waitMs: number; readonly retryAt: number }
  >();
  const ownerFailedAt = new Map<string, number>();
  /** What settleOwnerItem last read the owner item for, per task. */
  const ownerItemChecked = new Map<string, string>();
  const ownerItemFailedAt = new Map<string, number>();
  const linkChecked = new Map<string, { readonly at: number; readonly open: boolean }>();
  const withSql = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient | ZmRunTargets>) =>
    effect.pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.provideService(ZmRunTargets, targets),
      // Tests may leave cloud runs out; settleRun then leaves cloud rows to their timeout.
      Option.isSome(cloudRuns)
        ? Effect.provideService(CloudRuns.ZmCloudRuns, cloudRuns.value)
        : (same) => same,
    );
  yield* AutomationStore.ensureTables();
  yield* AutomationStore.stripRawReportResults(
    (run) => sharedRunRow(run, null, run.result)?.result ?? null,
  );
  yield* AutomationStore.stripUnshareableUrls(shareableUrl);
  yield* AutomationStore.stripUnshareableBlocks((blocks) => sharedBlocks(blocks).blocks);

  /** Rows for runs the hooks never saw: runs from before this brick, or a run that died early. */
  const reconcile = (tasks: ReadonlyArray<ScheduledTask>) =>
    Effect.forEach(
      tasks.filter(
        (task) =>
          task.lastRunAt !== null &&
          (task.lastRunStatus === "succeeded" || task.lastRunStatus === "failed"),
      ),
      (task) =>
        AutomationStore.insertRun({
          taskId: task.id,
          createdBy: task.createdBy,
          trigger: "unknown",
          status: task.lastRunStatus === "failed" ? "failed" : "succeeded",
          startedAt: task.lastRunAt ?? "",
          endedAt: task.updatedAt,
          error: task.lastRunError,
        }),
      { discard: true },
    );

  const list = Effect.fn("zm.automations.list")(function* () {
    const { tasks } = yield* scheduledTasks.list();
    yield* withSql(reconcile(tasks));
    const metas = yield* withSql(AutomationStore.readAllMeta());
    const recent = yield* withSql(AutomationStore.recentRuns(STREAK_WINDOW));
    const digests = yield* withSql(AutomationStore.latestDigests());
    return ZmAutomationList.make({
      automations: tasks.map((task) =>
        summarize(task, metas.get(task.id), recent.get(task.id) ?? [], digests.get(task.id)),
      ),
      timeZone: localZone(),
    });
  });

  const runs = Effect.fn("zm.automations.runs")(function* (taskId: string, limit: number) {
    const rows = yield* withSql(AutomationStore.listRuns(taskId, limit));
    return { runs: rows.map(AutomationStore.publicRun) };
  });

  const findTask = Effect.fn("zm.automations.findTask")(function* (taskId: string) {
    const { tasks } = yield* scheduledTasks.list();
    const task = tasks.find((candidate) => candidate.id === taskId);
    if (task === undefined)
      return yield* new AutomationFileError({ message: `No task ${taskId}.` });
    return task;
  });

  const getFile = Effect.fn("zm.automations.getFile")(function* (taskId: string) {
    const task = yield* findTask(taskId);
    const { meta } = yield* withSql(AutomationStore.readMeta(task.id));
    return { taskId: task.id, text: writeAutomationFile(task, meta) };
  });

  /** Reads the file before saving, so a caller can check what it would run (MCP mode limits). */
  const readFile = Effect.fn("zm.automations.readFile")(function* (
    input: { readonly taskId?: string | undefined; readonly text: string },
    defaults?: Pick<ScheduledTask, "projectId">,
  ) {
    const existing = input.taskId === undefined ? null : yield* findTask(input.taskId);
    // An unreadable environments file blocks only a file that names an environment, and says why.
    const names: Result.Result<ReadonlyArray<string>, { readonly message: string }> = Option.isSome(
      cloudRuns,
    )
      ? yield* Effect.result(cloudRuns.value.cloudNames)
      : Result.succeed(CloudRunTarget.literals);
    const read = readAutomationFile(input.text, {
      existing,
      defaults,
      localZone: localZone(),
      nowMs: DateTime.toEpochMillis(yield* DateTime.now),
      cloudNames: Result.isSuccess(names) ? names.success : CloudRunTarget.literals,
    });
    if (!read.ok) {
      const why = Result.isFailure(names) ? ` (${names.failure.message})` : "";
      return yield* new AutomationFileError({ message: `${read.error}${why}` });
    }
    return { existing, input: read.input, meta: read.meta };
  });

  /**
   * `caller` lets the MCP tool supply defaults and hold the task to its own modes. `secret` signs
   * the file's webhook signature (a person typing it into the editor); agents use `secret-ref`.
   */
  const putFile = Effect.fn("zm.automations.putFile")(function* (
    input: {
      readonly taskId?: string | undefined;
      readonly text: string;
      readonly secret?: string | undefined;
    },
    caller?: {
      readonly origin: Pick<ScheduledTaskUpsertInput, "createdBy" | "creationSource">;
      readonly defaults?: Pick<ScheduledTask, "projectId"> | undefined;
      /** The caller's choice to keep a new job on this machine, which a listed install asks for. */
      readonly visibility?: "this_machine" | undefined;
      readonly check: (
        fields: AutomationFields,
        existing: ScheduledTask | null,
      ) => Effect.Effect<AutomationFields, OrchestratorMcpFailure>;
    },
  ) {
    const read = yield* readFile(input, caller?.defaults);
    if (caller !== undefined && read.existing === null) {
      const refusal = teamChoiceRefusal({
        listed: yield* publishProjects,
        team: read.meta.team,
        thisMachine: caller.visibility === "this_machine",
      });
      if (refusal !== null) return yield* new AutomationFileError({ message: refusal });
    }
    const checked =
      caller === undefined ? read.input : yield* caller.check(read.input, read.existing);
    const fields = yield* withSecret(checked, input.secret);
    const task = yield* definitions.putFile({
      existing: read.existing,
      fields,
      meta: read.meta,
      origin: caller?.origin,
    });
    return {
      taskId: task.id,
      text: writeAutomationFile(task, read.meta),
      // A loader puts this in the hook list; a policy-blocked task takes no posts.
      webhookUrl: task.blockedByPolicy === undefined ? (task.webhook?.url ?? null) : null,
    };
  });

  const plan = Effect.fn("zm.automations.plan")(function* (
    taskIds: ReadonlyArray<string> | undefined,
  ) {
    const { tasks } = yield* scheduledTasks.list();
    const projects = yield* publishProjects;
    return yield* withSql(publishPlan({ tasks, taskIds, projects, lookups }));
  });

  /** Sets or clears `team` the way a file save does, so the look publishes, moves or takes it back. */
  const setTeam = Effect.fn("zm.automations.setTeam")(function* (
    taskIds: ReadonlyArray<string>,
    team: string | null,
    share?: "on" | "off",
  ) {
    const checked = yield* checkedTeam(team);
    const results = yield* Effect.forEach(taskIds, (taskId) =>
      Effect.gen(function* () {
        const task = yield* findTask(taskId);
        const { meta } = yield* withSql(AutomationStore.readMeta(task.id));
        yield* putFile({
          taskId,
          text: writeAutomationFile(task, { ...meta, team: checked, share: share ?? meta.share }),
        });
        return { taskId, ok: true };
      }).pipe(
        Effect.catch((cause: { readonly message: string }) =>
          Effect.succeed({ taskId, ok: false, error: cause.message }),
        ),
      ),
    );
    return { results };
  });

  const setProjects = (input: ZmAutomationProjectsSetInput) =>
    setPublishProjects(input, listClaim, lookups);

  const describe = Effect.fn("zm.automations.describe")(function* (
    taskId: string,
    description: string | null,
  ) {
    const task = yield* findTask(taskId);
    const text = description?.trim() ?? "";
    yield* definitions.describe(task.id, text === "" ? null : text);
    return {};
  });

  const withSecret = Effect.fn("zm.automations.withSecret")(function* (
    fields: AutomationFields,
    secret: string | undefined,
  ) {
    const value = secret?.trim() ?? "";
    if (value.length === 0) return fields;
    const { schedule } = fields;
    if (schedule.type !== "webhook" || schedule.signature == null) {
      return yield* new AutomationFileError({
        message: "The file has no webhook signature to use the secret with.",
      });
    }
    if (schedule.signature.secretRef !== undefined) {
      return yield* new AutomationFileError({
        message: "Give the signing secret or a `secret-ref`, not both.",
      });
    }
    return {
      ...fields,
      schedule: { ...schedule, signature: { ...schedule.signature, secret: value } },
    };
  });

  /** A time in another zone moves against the server's when either changes offset (DST). */
  const recompileZoned = Effect.fn("zm.automations.recompileZoned")(function* () {
    const metas = yield* withSql(AutomationStore.readAllMeta());
    const zoned = [...metas].filter(([, row]) => row.meta.scheduleTimezone !== null);
    if (zoned.length === 0) return;
    const { tasks } = yield* scheduledTasks.list();
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    for (const [taskId, { meta }] of zoned) {
      const task = tasks.find((candidate) => candidate.id === taskId);
      if (task === undefined || meta.scheduleText === null || !scheduleTextIsCurrent(task, meta)) {
        continue;
      }
      const compiled = compileSchedule(meta.scheduleText, {
        name: task.title,
        localZone: localZone(),
        nowMs,
      });
      if (!compiled.ok || sameSchedule(compiled.schedule, task.schedule)) continue;
      yield* local.resaveSchedule(task, meta, compiled.schedule);
    }
  });

  /** `engine-fallback`: the run's prompt in a fresh thread of its task, on the next engine. */
  const relaunch: Relaunch | null =
    threadLaunch._tag === "None"
      ? null
      : Effect.fn("zm.automations.relaunch")(
          function* (input) {
            const { tasks } = yield* scheduledTasks.list();
            const task = tasks.find((one) => one.id === input.taskId);
            if (task === undefined)
              return yield* new RelaunchError({ message: "The task is gone.", final: true });
            const key = `${input.runId}:${input.attempt}`;
            // Settled while it holds that turn last, so neither auto-resume nor an account switch
            // continues it beside the new engine; refused when a continuation came first.
            if (orchestrator._tag === "Some" && !input.from.archived) {
              // A rejected command id replays its rejection, so a refusal is final.
              yield* orchestrator.value
                .dispatch({
                  type: "thread.settle",
                  commandId: CommandId.make(`zm-automation-fallback-settle:${key}`),
                  threadId: ThreadId.make(input.from.threadId),
                  expectedLatestRunId: RunId.make(input.from.runId),
                })
                .pipe(
                  Effect.mapError(
                    (error) =>
                      new RelaunchError({
                        message: `the old thread could not be settled (${error.message})`,
                        final: true,
                      }),
                  ),
                );
            }
            const messageId = MessageId.make(`zm-automation-fallback-message:${key}`);
            const launched = yield* threadLaunch.value.launch({
              commandId: CommandId.make(`zm-automation-fallback:${key}`),
              projectId: task.projectId,
              title: task.title,
              modelSelection: input.engine,
              runtimeMode: task.runtimeMode,
              interactionMode: task.interactionMode,
              workspaceStrategy: task.workspaceStrategy,
              initialMessage: {
                messageId,
                scheduledTaskId: task.id,
                text: input.text,
                attachments: [],
              },
              createdBy: task.createdBy,
              creationSource: task.creationSource,
            });
            return { threadId: launched.threadId, messageId };
          },
          Effect.mapError((error) =>
            error._tag === "RelaunchError"
              ? error
              : new RelaunchError({ message: error.message, final: false }),
          ),
        );

  const settleAll = Effect.fn("zm.automations.settleAll")(function* () {
    const running = yield* AutomationStore.runningRuns();
    if (running.length === 0) return [];
    const metas = yield* AutomationStore.readAllMeta();
    const accountSwitching = Option.isSome(serverSettings)
      ? yield* serverSettings.value.getSettings.pipe(
          Effect.map((settings) => settings.fallbackToAvailableAccounts),
          Effect.orElseSucceed(() => false),
        )
      : false;
    const ended = yield* Effect.forEach(
      running,
      (run) =>
        settleRun(
          run,
          metas.get(run.taskId)?.meta ?? AutomationStore.DEFAULT_META,
          relaunch,
          accountSwitching,
        ),
      // One slow adapter must not hold the rest up.
      { concurrency: 4 },
    );
    return running.filter((_, index) => ended[index] === "succeeded");
  });

  /**
   * One Sonnet repair of an agent task's prompt from its failing runs, then turned on and run
   * once. Refuses (and changes nothing) past one repair a day, or when the fix is bigger.
   */
  const repair = Effect.fn("zm.automations.repair")(function* (taskId: string) {
    const task = yield* findTask(taskId);
    const { meta, repairedAt } = yield* withSql(AutomationStore.readMeta(task.id));
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    if (meta.action !== "agent") return refused("only an agent task's prompt can be repaired.");
    if (repairedAt !== null && nowMs - Date.parse(repairedAt) < Repair.REPAIR_COOLDOWN_MS) {
      return refused("it was already repaired in the last day and failed again.");
    }
    if (model._tag === "None") return refused("repairs are not available here.");
    const failing = (yield* withSql(AutomationStore.listRuns(task.id, STREAK_WINDOW)))
      .filter((run) => run.status === "failed" || run.status === "expired" || run.status === "lost")
      .slice(0, AUTO_PAUSE_AFTER_FAILURES);
    if (failing.length === 0) return refused("it has no failed runs to learn from.");
    const replies = yield* Effect.forEach(failing, (run) =>
      withSql(AutomationStore.finalReply(run)).pipe(
        Effect.map((text) => ({
          startedAt: run.startedAt,
          text: [text, run.error].filter((part) => part !== null).join("\n") || "(no reply)",
        })),
      ),
    );
    const proposed = yield* Effect.exit(
      model.value.propose(Repair.repairPrompt({ file: writeAutomationFile(task, meta), replies })),
    );
    if (proposed._tag === "Failure") return refused("the repair call failed.");
    const proposal = proposed.value;
    const newPrompt = proposal.prompt.trim();
    if (proposal.kind === "bigger" || newPrompt === "" || newPrompt === task.prompt.trim()) {
      return refused(proposal.why.trim() || "the fix needs more than a prompt edit.");
    }
    if (!(yield* definitions.ready(task.id))) {
      return refused("the automation store cannot take the new prompt now.");
    }
    // Stamped first, so a crash between here and the run cannot buy a second repair.
    yield* withSql(AutomationStore.markRepaired(task.id, DateTime.formatIso(yield* DateTime.now)));
    yield* definitions.editPrompt(task, newPrompt, { enable: true });
    yield* local.runNow(task.id);
    return {
      repaired: true,
      kind: proposal.kind,
      why: proposal.why,
      oldPrompt: task.prompt,
      newPrompt,
    } satisfies RepairOutcome;
  });

  /** Records a repair on the owner bead; a task Z3 did not repair gets a fix agent or an ask. */
  const recordRepair = Effect.fn("zm.automations.recordRepair")(function* (
    task: ScheduledTask,
    failures: number,
    work: string,
    outcome: Extract<RepairOutcome, { repaired: true }>,
  ) {
    yield* targets.workComment({
      work,
      body:
        `AGENT DECISION: Mezze repaired the automation ${task.title} (${outcome.kind}) after it ` +
        `failed ${timesInARow(failures)}, turned it back on and ran it once. ${outcome.why}\n\n` +
        `Old prompt:\n${outcome.oldPrompt}\n\nNew prompt:\n${outcome.newPrompt}`,
    });
  });

  /**
   * Opens an incident on a task's first failure and clears it on a success, and pauses tasks
   * whose newly ended runs make AUTO_PAUSE_AFTER_FAILURES failures in a row.
   */
  const applyHealth = Effect.fn("zm.automations.applyHealth")(function* () {
    const touched = yield* withSql(AutomationStore.takeUncountedTasks());
    if (touched.length === 0) return;
    const { tasks } = yield* scheduledTasks.list();
    const metas = yield* withSql(AutomationStore.readAllMeta());
    const recent = yield* withSql(AutomationStore.recentRuns(STREAK_WINDOW));
    for (const taskId of touched) {
      const task = tasks.find((candidate) => candidate.id === taskId);
      if (task === undefined) continue;
      const metaRow = metas.get(taskId);
      const failureStreak = AutomationStore.failureStreak(
        recent.get(taskId) ?? [],
        metaRow?.healthResetAt ?? null,
      );
      const incidentAt = metaRow?.incidentAt ?? null;
      if (failureStreak > 0 !== (incidentAt !== null)) {
        const at = failureStreak > 0 ? DateTime.formatIso(yield* DateTime.now) : null;
        yield* withSql(AutomationStore.setIncident(task.id, at));
      }
      const meta = metaRow?.meta ?? AutomationStore.DEFAULT_META;
      const repairedAt = metaRow?.repairedAt ?? null;
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      if (
        !AutomationStore.shouldAutoPause({
          enabled: task.enabled,
          action: meta.action,
          failureStreak,
          repairedRecently:
            repairedAt !== null && nowMs - Date.parse(repairedAt) < Repair.REPAIR_COOLDOWN_MS,
          signal: meta.signal !== null,
        })
      ) {
        continue;
      }
      yield* local.autoPause(task.id, DateTime.formatIso(yield* DateTime.now));
      yield* Effect.logInfo("zm automations: paused a task after failures in a row", {
        taskId: task.id,
        failureStreak,
      });
      // A fix agent at work on it makes the prompt-only repair moot.
      if (metaRow?.fixLane != null) continue;
      const outcome = yield* repair(task.id).pipe(
        Effect.catch((error) => Effect.succeed(refused(`the repair failed: ${error.message}`))),
      );
      yield* Effect.logInfo("zm automations: repair of a paused task", {
        taskId: task.id,
        repaired: outcome.repaired,
      });
      const work = ownerBead(meta.owner);
      if (work !== null && outcome.repaired) {
        // The run it starts says whether it worked, so a failed record is only logged.
        yield* recordRepair(task, failureStreak, work, outcome).pipe(
          Effect.catch((error) =>
            Effect.logWarning("zm automations: could not record a repair", {
              taskId: task.id,
              error: error.message,
            }),
          ),
        );
      }
    }
  });

  /** The task's checkout, so a fix agent works in a worktree of it when it is a repo. */
  const workspaceOf = Effect.fn("zm.automations.workspaceOf")(function* (task: ScheduledTask) {
    const [project] = yield* sql<{ readonly root: string }>`
      SELECT workspace_root AS root FROM projection_projects WHERE project_id = ${task.projectId}
    `;
    const root = project?.root ?? null;
    const strategy: OrchestrationV2ThreadLaunchWorkspaceStrategy =
      task.workspaceStrategy.type === "existing_worktree"
        ? task.workspaceStrategy
        : task.workspaceStrategy.type === "worktree"
          ? { type: "worktree", baseRef: task.workspaceStrategy.baseRef }
          : root !== null && NodeFS.existsSync(NodePath.join(root, ".git"))
            ? { type: "worktree", baseRef: "HEAD" }
            : { type: "root" };
    return { root, strategy };
  });

  /** The task's owner bead; one is filed (and written to its file) when the task names none. */
  const ensureOwner = Effect.fn("zm.automations.ensureOwner")(function* (
    task: ScheduledTask,
    root: string | null,
  ) {
    const { meta } = yield* withSql(AutomationStore.readMeta(task.id));
    const named = ownerBead(meta.owner);
    // A person or team named as owner stays; their asks go without an item.
    if (named !== null || meta.owner !== null) return named;
    // bd may have filed one and printed something else: never retry within the day.
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    if (nowMs - (ownerFailedAt.get(task.id) ?? -FixLane.DAY_MS) < FixLane.DAY_MS) return null;
    const filed = yield* Effect.exit(
      targets.fileWork({
        title: ownerTitle(task),
        body:
          `Owner item of the Mezze automation "${task.title}" (scheduled task ${task.id}). Mezze filed ` +
          "it when the job first needed a person; its fix agents and Decisions asks hang here.",
        cwd: root,
      }),
    );
    if (filed._tag === "Failure") {
      ownerFailedAt.set(task.id, nowMs);
      yield* Effect.logWarning("zm automations: could not file an owner bead", {
        taskId: task.id,
        cause: filed.cause,
      });
      return null;
    }
    yield* definitions.setOwner(task.id, filed.value);
    return filed.value;
  });

  /** Whether the lane's turn (or the rerun it started) is still going, else its last words. */
  const laneState = Effect.fn("zm.automations.laneState")(function* (
    taskId: string,
    lane: AutomationStore.FixLane,
    nowMs: number,
  ) {
    const age = nowMs - Date.parse(lane.startedAt);
    const rerun = (yield* withSql(AutomationStore.runningRuns(taskId))).some(
      (run) => run.startedAt >= lane.startedAt,
    );
    if (rerun) return { busy: true } as const;
    // The thread's latest turn: the agent may go on past the one its first message started.
    const [projected] = yield* sql<{ readonly run_id: string; readonly status: string }>`
      SELECT runs.run_id, runs.status FROM orchestration_v2_projection_runs AS runs
      JOIN orchestration_v2_projection_threads AS threads ON threads.thread_id = runs.thread_id
      WHERE runs.thread_id = ${lane.threadId} AND threads.deleted_at IS NULL
        AND EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs AS first
          WHERE first.thread_id = runs.thread_id AND first.ordinal <= runs.ordinal
            AND json_extract(first.payload_json, '$.userMessageId') = ${lane.messageId}
        )
      ORDER BY runs.ordinal DESC LIMIT 1
    `;
    if (projected === undefined) {
      return age < FixLane.FIX_LANE_START_MS
        ? ({ busy: true } as const)
        : ({ busy: false, reply: null } as const);
    }
    const ended = projected.status === "completed" || FixLane.LANE_ENDED.has(projected.status);
    if (!ended) {
      return age > FixLane.FIX_LANE_MAX_MS
        ? ({ busy: false, reply: null, offline: false } as const)
        : ({ busy: true } as const);
    }
    const [last] = yield* sql<{ readonly text: string | null }>`
      SELECT json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages
      WHERE run_id = ${projected.run_id} AND role = 'assistant'
      ORDER BY created_at DESC, message_id DESC LIMIT 1
    `;
    const reply = projected.status === "completed" ? (last?.text ?? null) : null;
    if (FixLane.readLaneEnd(reply).kind !== "none") {
      return { busy: false, reply, offline: false } as const;
    }
    const [failure] = yield* sql<{ readonly message: string | null }>`
      SELECT json_extract(items.payload_json, '$.failure.message') AS message
      FROM orchestration_v2_projection_turn_items AS items
      JOIN orchestration_v2_projection_runs AS runs ON runs.run_id = items.run_id
      WHERE items.run_id = ${projected.run_id} AND items.type = 'error'
        AND items.status = 'failed'
        AND items.node_id IS json_extract(runs.payload_json, '$.rootNodeId')
      ORDER BY items.updated_at DESC, items.ordinal DESC LIMIT 1
    `;
    if (isOfflineError(failure?.message)) return { busy: false, reply, offline: true } as const;
    // Claude Code says an unreachable API in a reply of its own: only a turn that did nothing else.
    if (!isOfflineError(last?.text)) return { busy: false, reply, offline: false } as const;
    const items = yield* sql<{
      readonly type: string;
      readonly text: string | null;
      readonly input: string | null;
    }>`
      SELECT type, json_extract(payload_json, '$.text') AS text,
        json_extract(payload_json, '$.input') AS input
      FROM orchestration_v2_projection_turn_items WHERE run_id = ${projected.run_id}
    `;
    return { busy: false, reply, offline: items.every(isQuietItem) } as const;
  });

  const failingRuns = Effect.fn("zm.automations.failingRuns")(function* (taskId: string) {
    const failing = (yield* withSql(AutomationStore.listRuns(taskId, STREAK_WINDOW)))
      .filter((run) => FAILED.has(run.status))
      .slice(0, AUTO_PAUSE_AFTER_FAILURES);
    return yield* Effect.forEach(failing, (run) =>
      withSql(AutomationStore.finalReply(run)).pipe(
        Effect.map((text): FixLane.FailingRun => ({
          startedAt: run.startedAt,
          status: run.status,
          threadId: run.threadId,
          text: [text, run.error].filter((part) => part !== null).join("\n") || "(no reply)",
        })),
      ),
    );
  });

  /** Starts a fix agent on the task; false when none could start here. */
  const startLane = Effect.fn("zm.automations.startLane")(function* (input: {
    readonly task: ScheduledTask;
    readonly row: AutomationStore.MetaRow;
    readonly trouble: string;
    readonly work: string | null;
    readonly strategy: OrchestrationV2ThreadLaunchWorkspaceStrategy;
    readonly recentStarts: ReadonlyArray<string>;
    readonly flip: { readonly at: string; readonly key: string };
  }) {
    if (threadLaunch._tag === "None") return false;
    const { task, row } = input;
    const at = DateTime.formatIso(yield* DateTime.now);
    const key = `${task.id}:${Date.parse(at)}`;
    const messageId = MessageId.make(`zm-automation-fix-message:${key}`);
    const { meta } = yield* withSql(AutomationStore.readMeta(task.id));
    const text = FixLane.fixLanePrompt({
      title: task.title,
      taskId: task.id,
      file: writeAutomationFile(task, meta),
      trouble: input.trouble,
      ownerBead: input.work,
      failing: yield* failingRuns(task.id),
      answeredAsk: row.answeredAskId,
      earlierAgents: input.recentStarts.length,
    });
    yield* withSql(
      AutomationStore.recordFixAttempt(task.id, [...input.recentStarts, at], input.flip),
    );
    const launched = yield* Effect.exit(
      threadLaunch.value.launch({
        commandId: CommandId.make(`zm-automation-fix:${key}`),
        projectId: task.projectId,
        title: `Fix ${task.title}`,
        modelSelection: FixLane.FIX_MODEL,
        runtimeMode: "full-access",
        interactionMode: "default",
        workspaceStrategy: input.strategy,
        initialMessage: { messageId, text, attachments: [] },
        createdBy: "system",
        creationSource: "server",
      }),
    );
    if (launched._tag === "Failure") {
      yield* Effect.logWarning("zm automations: could not start a fix agent", {
        taskId: task.id,
        cause: launched.cause,
      });
      return false;
    }
    yield* withSql(
      AutomationStore.startFixLane(task.id, {
        threadId: launched.value.threadId,
        messageId,
        startedAt: at,
        answeredAskId: row.answeredAskId,
      }),
    );
    yield* Effect.logInfo("zm automations: started a fix agent", {
      taskId: task.id,
      threadId: launched.value.threadId,
    });
    return true;
  });

  /** Takes an ask back once nothing needs it; zm keeps a withdrawn card off Decisions. */
  const withdrawAsk = Effect.fn("zm.automations.withdrawAsk")(function* (
    taskId: string,
    row: AutomationStore.MetaRow,
    askId: string,
    cwd: string | null,
  ) {
    yield* Effect.ignore(targets.askWithdraw({ id: askId, project: askProjectOf(row, cwd), cwd }));
    yield* withSql(AutomationStore.setAsk(taskId, null));
  });

  /** The trouble is over by a decision: the task stays off and its failures stop counting. */
  const retire = Effect.fn("zm.automations.retire")(function* (
    task: ScheduledTask,
    row: AutomationStore.MetaRow,
    cwd: string | null,
  ) {
    yield* definitions.retire(task);
    if (row.askId !== null) yield* withdrawAsk(task.id, row, row.askId, cwd);
    yield* withSql(AutomationStore.closeIncident(task.id));
  });

  /**
   * Z3's own owner item (zm-yqbm): closed once the job has recovered, so one-off flakes do not
   * pile up open; reopened when it fails again. Only an unheld item titled as Z3 files it; a
   * person's chosen owner is never touched. Read once per recovery and once per failed run; a
   * zm that cannot answer is asked again after ASK_CHECK_MS.
   */
  const settleOwnerItem = Effect.fn("zm.automations.settleOwnerItem")(function* (
    task: ScheduledTask,
    bead: string | null,
    runs: ReadonlyArray<AutomationStore.StoredRun>,
    to: "open" | "done",
    nowMs: number,
  ) {
    const newest = runs.find((run) => run.status !== "running" && run.status !== "skipped");
    if (bead === null || newest === undefined) return;
    const mark = to === "done" ? `done:${bead}` : `open:${newest.id}`;
    if (ownerItemChecked.get(task.id) === mark) return;
    if (nowMs - (ownerItemFailedAt.get(task.id) ?? -ASK_CHECK_MS) < ASK_CHECK_MS) return;
    const failed = Effect.sync(() => ownerItemFailedAt.set(task.id, nowMs));
    const { root } = yield* workspaceOf(task);
    const shown = yield* Effect.exit(targets.workShow({ work: bead, cwd: root }));
    if (shown._tag === "Failure") {
      // An item zm does not know is gone: nothing to move.
      if (RunTargets.isNotFound(RunTargets.zmErrorOf(shown.cause))) {
        ownerItemChecked.set(task.id, mark);
      } else yield* failed;
      return;
    }
    const { status, title } = shown.value;
    const moves =
      title === ownerTitle(task) && (to === "done" ? status === "open" : CLOSED_WORK.has(status));
    if (!moves) {
      ownerItemChecked.set(task.id, mark);
      return;
    }
    const set = yield* Effect.exit(targets.workSetStatus({ work: bead, status: to, cwd: root }));
    if (set._tag === "Failure") {
      yield* Effect.logWarning("zm automations: could not move an owner item", {
        taskId: task.id,
        bead,
        to,
        cause: set.cause,
      });
      return yield* failed;
    }
    ownerItemChecked.set(task.id, mark);
    linkChecked.delete(`${task.id}:${bead}`);
    const body =
      to === "done"
        ? `Mezze: the automation ${task.title} passed its last runs (${runs
            .filter((run) => run.status === "succeeded")
            .slice(0, RECOVERY_RUNS)
            .map((run) => `${run.id} at ${run.startedAt}`)
            .join(", ")}), so this item is closed. Mezze reopens it if the job fails again.`
        : `REOPENED: the automation ${task.title} failed again (run ${newest.id} at ${newest.startedAt}).`;
    yield* Effect.ignore(targets.workComment({ work: bead, body }));
  });

  /** Whether a bead is still open; read from zm at most every ASK_CHECK_MS per task. */
  const beadOpen = Effect.fn("zm.automations.beadOpen")(function* (
    taskId: string,
    bead: string,
    cwd: string | null,
    nowMs: number,
  ) {
    const key = `${taskId}:${bead}`;
    const known = linkChecked.get(key);
    if (known !== undefined && nowMs - known.at < ASK_CHECK_MS) return known.open;
    const shown = yield* Effect.exit(targets.workShow({ work: bead, cwd }));
    // An unreadable bead keeps its last answer (open at first); one zm does not know is gone.
    const open =
      shown._tag === "Success"
        ? !CLOSED_WORK.has(shown.value.status)
        : !RunTargets.isNotFound(RunTargets.zmErrorOf(shown.cause)) && (known?.open ?? true);
    linkChecked.set(key, { at: nowMs, open });
    return open;
  });

  /**
   * A failure since zm last counted one on the task's open card: asking again with the card's
   * repeat key files nothing, and zm counts it (`repeat.seen`) with the failure in plain words.
   * Only for a card that carries this task's key, so an older card is never doubled.
   */
  const countRepeat = Effect.fn("zm.automations.countRepeat")(function* (
    task: ScheduledTask,
    row: AutomationStore.MetaRow,
    shown: RunTargets.AskAnswer,
    failing: ReadonlyArray<AutomationStore.StoredRun>,
    trouble: string,
    root: string | null,
  ) {
    const key = repeatKeyOf(task.id);
    const newest = failing[0]?.startedAt;
    const since = shown.repeat?.last_seen ?? shown.created;
    if (key === undefined || shown.repeat?.key !== key || newest === undefined) return;
    if (since === undefined || !(Date.parse(newest) > Date.parse(since))) return;
    // One try per failure, counted or not: a key zm does not match here never refiles each pass.
    if (repeatTried.get(task.id) === newest) return;
    repeatTried.set(task.id, newest);
    const work = ownerBead(row.meta.owner);
    const again = (cardWork: string | null, cardTrouble: string | null) => ({
      ...stuckAsk({
        taskId: task.id,
        // The open card's own topic: if it closed meanwhile, zm refuses this instead of filing.
        topic: shown.topic ?? FIX_TOPIC,
        title: task.title,
        work: cardWork,
        trouble: cardTrouble,
        tried: 0,
        repeat: false,
        advisory: isAdvisory(row.meta.labels),
      }),
      cwd: root,
      // Every form lives in the owner item's project, as when the card was filed.
      project: RunTargets.zmProjectFor(work, root),
    });
    // The same forms the card was filed in, so the re-ask reaches it wherever it lives.
    const tries = [
      again(work, trouble),
      again(work, null),
      ...(work === null ? [] : [again(null, null)]),
    ];
    yield* Effect.firstSuccessOf(
      tries.map((one) => Effect.suspend(() => targets.askNote(one))),
    ).pipe(
      // zm files a fresh card when ours closed meanwhile, or lives where the key does not reach:
      // take that one back, so the job never has two; the next pass reads ours.
      Effect.flatMap((counted) =>
        counted.id === row.askId
          ? Effect.void
          : Effect.ignore(
              targets.askWithdraw({ id: counted.id, project: tries[0]!.project, cwd: root }),
            ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("zm automations: could not count a repeat on a card", {
          taskId: task.id,
          cause,
        }),
      ),
    );
  });

  /**
   * The card of a task in no trouble now: an answer given meanwhile is acted on (Z3's own `b`
   * turns the job off; any other is kept for the next failure until the job recovers), and a
   * card still open goes once
   * the job has truly recovered (zm-eakh.54.27). Read every ASK_CHECK_MS, and at recovery.
   */
  const settleCard = Effect.fn("zm.automations.settleCard")(function* (
    task: ScheduledTask,
    row: AutomationStore.MetaRow,
    askId: string,
    isRecovered: boolean,
    root: string | null,
    nowMs: number,
  ) {
    if (!isRecovered && nowMs - (askCheckedAt.get(task.id) ?? 0) < ASK_CHECK_MS) return;
    askCheckedAt.set(task.id, nowMs);
    const shown = yield* Effect.exit(
      targets.askShow({ id: askId, project: askProjectOf(row, root), cwd: root }),
    );
    if (shown._tag === "Failure") {
      if (RunTargets.isNotFound(RunTargets.zmErrorOf(shown.cause))) {
        yield* withSql(AutomationStore.setAsk(task.id, null));
      }
      return;
    }
    const decision = shown.value.decision?.decision ?? null;
    const status = shown.value.status ?? (decision === null ? "open" : "answered");
    if (status === "open") {
      if (isRecovered) yield* withdrawAsk(task.id, row, askId, root);
      return;
    }
    // Answered: nothing to take back.
    if (row.askByZ3 && decision === "b") return yield* retire(task, { ...row, askId: null }, root);
    // Not recovered yet: the answer waits for the next failure's fix agent, as in trouble. Once
    // recovered, it is about trouble that has passed and is not kept, so it never starts an agent
    // past the day's budget months on.
    const answered =
      !isRecovered && status !== "withdrawn" && decision !== NEEDS_CONTEXT
        ? askId
        : row.answeredAskId;
    yield* withSql(AutomationStore.setAsk(task.id, null, { answered }));
  });

  const healTask = Effect.fn("zm.automations.healTask")(function* (
    task: ScheduledTask,
    stored: AutomationStore.MetaRow,
    runs: ReadonlyArray<AutomationStore.StoredRun>,
    nowMs: number,
  ) {
    let row = stored;
    const failing = AutomationStore.failingStreak(runs, row.healthResetAt);
    const streak = failing.length;
    const autoPausedAt = task.enabled ? null : row.autoPausedAt;
    const trouble = troubleOf(task, autoPausedAt, streak);
    if (trouble === null) {
      laneOffline.delete(task.id);
      if (
        task.enabled &&
        streak === 0 &&
        row.fixLane === null &&
        row.askId === null &&
        row.heldBy === null &&
        recovered(task, runs, row.healthResetAt)
      ) {
        yield* settleOwnerItem(task, ownerBead(row.meta.owner), runs, "done", nowMs);
      }
      if (
        row.askId === null &&
        streak === 0 &&
        row.fixLane === null &&
        row.heldBy === null &&
        row.answeredAskId === null
      ) {
        return;
      }
      const isRecovered = recovered(task, runs, row.healthResetAt);
      // An answer kept while the job was green goes once it has recovered (zm-eakh.54.27).
      if (row.askId === null && row.answeredAskId !== null && isRecovered) {
        yield* withSql(AutomationStore.forgetAnswer(task.id));
      }
      const { root } = yield* workspaceOf(task);
      // A person paused a failing job: its old failures no longer count.
      if (!task.enabled && task.schedule.type !== "once" && streak > 0) {
        yield* retire(task, row, root);
      } else if (row.askId !== null) {
        yield* settleCard(task, row, row.askId, isRecovered, root, nowMs);
      }
      if (row.heldBy !== null && streak === 0) {
        yield* withSql(AutomationStore.setHeldBy(task.id, null));
      }
      if (row.fixLane !== null && !(yield* laneState(task.id, row.fixLane, nowMs)).busy) {
        yield* withSql(AutomationStore.endFixLane(task.id));
      }
      return;
    }
    const { root, strategy } = yield* workspaceOf(task);
    if (row.fixLane !== null) {
      const state = yield* laneState(task.id, row.fixLane, nowMs);
      if (state.busy) return;
      yield* withSql(AutomationStore.endFixLane(task.id));
      const cutOff = laneOffline.get(task.id);
      if (state.offline && nowMs - (cutOff?.firstAt ?? nowMs) < FixLane.OFFLINE_GIVE_UP_MS) {
        // An outage is not the agent's verdict: its start goes back, the next waits it out.
        const startedAt = row.fixLane.startedAt;
        yield* withSql(
          AutomationStore.refundFixAttempt(
            task.id,
            row.fixStarts.filter((at) => at !== startedAt),
            row.fixLane.answeredAskId,
          ),
        );
        const waitMs =
          cutOff === undefined
            ? FixLane.OFFLINE_RETRY_FIRST_MS
            : Math.min(cutOff.waitMs * 2, FixLane.OFFLINE_RETRY_MAX_MS);
        laneOffline.set(task.id, {
          firstAt: cutOff?.firstAt ?? nowMs,
          waitMs,
          retryAt: nowMs + waitMs,
        });
        return;
      }
      // Past the give-up window the entry stays, so a later cut-off opens no new window.
      if (!state.offline) laneOffline.delete(task.id);
      const end = FixLane.readLaneEnd(state.reply);
      if (end.kind === "retired") return yield* retire(task, row, root);
      if (end.kind === "asked") {
        yield* withSql(AutomationStore.setAsk(task.id, end.askId));
        askCheckedAt.set(task.id, nowMs);
        return;
      }
      if (end.kind === "held") return yield* withSql(AutomationStore.setHeldBy(task.id, end.bead));
      if (end.kind === "reporting") {
        // The agent sets `signal` in the file; this covers one that only said so.
        const { meta } = yield* withSql(AutomationStore.readMeta(task.id));
        if (meta.signal === null) yield* definitions.setSignal(task.id, end.bead);
        return;
      }
      if (end.kind === "fixed") {
        if (autoPausedAt !== null && streak === 0) {
          // Its rerun succeeded while paused: the job runs again.
          return yield* local.resume(task.id);
        }
        const reran = runs.some((run) => run.startedAt >= row.fixLane!.startedAt);
        // The agent says it fixed it but ran nothing: one run of the fixed job decides.
        if (!reran && (yield* Effect.exit(local.runNow(task.id)))._tag === "Success") {
          return;
        }
      }
    } else if (row.askId === null && runs.some((run) => run.status === "running")) {
      // A run is going (a repair's or a fix's rerun, say): its result decides.
      return;
    }
    const flip = flipOf(task, autoPausedAt, failing);
    const key = failureKey(failing, trouble);
    // A policy is a person's to change; an agent could only ask.
    const blocked = task.enabled && task.blockedByPolicy !== undefined;
    const signal = row.meta.signal;
    if (!blocked && signal !== null) {
      const open = yield* beadOpen(task.id, signal, root, nowMs);
      if (open === (row.signalClosed === signal)) {
        yield* withSql(AutomationStore.setSignalClosed(task.id, open ? null : signal));
        if (!open) row = { ...row, healFlip: null };
      }
      if (open) {
        if (row.healFlip === flip) return;
        // Marked first: a failed comment is not retried every pass.
        yield* withSql(AutomationStore.markFlip(task.id, flip));
        const url = teamLink(failing.at(-1)?.url);
        yield* Effect.ignore(
          targets.workComment({
            work: signal,
            body:
              `REPORT: the automation ${task.title} went red (${trouble}) ${key}` +
              (url === null ? "" : `\n${url}`),
          }),
        );
        return;
      }
    }
    if (!blocked && row.heldBy !== null) {
      if (yield* beadOpen(task.id, row.heldBy, root, nowMs)) return;
      // Its holder is done and the job still fails: a fresh flip for an agent to check.
      yield* withSql(AutomationStore.setHeldBy(task.id, null));
      row = { ...row, heldBy: null, healFlip: null, healKey: null };
    }
    let answered = row.answeredAskId;
    if (row.askId !== null) {
      if (nowMs - (askCheckedAt.get(task.id) ?? 0) < ASK_CHECK_MS) return;
      askCheckedAt.set(task.id, nowMs);
      const shown = yield* Effect.exit(
        targets.askShow({ id: row.askId, project: askProjectOf(row, root), cwd: root }),
      );
      if (shown._tag === "Failure") {
        if (!RunTargets.isNotFound(RunTargets.zmErrorOf(shown.cause))) return;
        yield* withSql(AutomationStore.setAsk(task.id, null));
      } else {
        const decision = shown.value.decision?.decision ?? null;
        const status = shown.value.status ?? (decision === null ? "open" : "answered");
        if (status === "open") {
          if (row.askByZ3) yield* countRepeat(task, row, shown.value, failing, trouble, root);
          return;
        }
        // Z3's own card: `b` turns the job off, which needs no agent.
        if (row.askByZ3 && decision === "b") return yield* retire(task, row, root);
        // A card sent back for more context is no answer: the fix lane has nothing to act on.
        if (status !== "withdrawn" && decision !== NEEDS_CONTEXT) answered = row.askId;
        yield* withSql(AutomationStore.setAsk(task.id, null, { answered }));
      }
    }
    if (nowMs - (askFailedAt.get(task.id) ?? -ASK_CHECK_MS) < ASK_CHECK_MS) return;
    if (nowMs < (laneOffline.get(task.id)?.retryAt ?? 0)) return;
    const work = yield* ensureOwner(task, root);
    yield* settleOwnerItem(task, work, runs, "open", nowMs);
    const recentStarts = row.fixStarts.filter((at) => nowMs - Date.parse(at) < FixLane.DAY_MS);
    // Agents keep at it until the day's budget is spent (automations fix what
    // needs no person; they do not hand it back after one try). A flip that already had an agent
    // gets the next one once a run fails after that agent started, so its fix was tried and did
    // not hold; the same failure coming back is another agent's, not a person's.
    const repeat = row.healFlip !== flip && row.healKey === key;
    const lastStart = row.fixStarts.at(-1);
    const failedSinceLastAgent =
      lastStart !== undefined && failing.some((run) => run.startedAt >= lastStart);
    const taken = row.healFlip === flip && !failedSinceLastAgent;
    const mayStart =
      !blocked &&
      (answered !== null || (!taken && recentStarts.length < FixLane.FIX_LANES_PER_DAY));
    if (
      mayStart &&
      (yield* startLane({
        task,
        row: { ...row, answeredAskId: answered },
        trouble,
        work,
        strategy,
        recentStarts,
        flip: { at: flip, key },
      }))
    ) {
      return;
    }
    const topic = fixTopic(nowMs);
    const card = (cardWork: string | null, cardTrouble: string | null) =>
      stuckAsk({
        taskId: task.id,
        topic,
        title: task.title,
        work: cardWork,
        trouble: cardTrouble,
        tried: recentStarts.length,
        repeat,
        advisory: isAdvisory(row.meta.labels),
      });
    // zm keeps ids and paths off a card a person reads, and may refuse the item: fall back. A zm
    // from before repeat keys refuses the flag: the last tries go without it.
    const keyed = [
      card(work, trouble),
      card(work, null),
      ...(work === null ? [] : [card(null, null)]),
    ];
    const cards = [
      ...keyed,
      ...(keyed[0]?.repeatKey === undefined ? [] : keyed.map(withoutRepeat)),
    ].map((one) => ({ ...one, cwd: root, project: RunTargets.zmProjectFor(work, root) }));
    const asked = yield* Effect.exit(
      Effect.firstSuccessOf(cards.map((one) => Effect.suspend(() => targets.askNote(one)))),
    );
    if (asked._tag === "Failure") {
      askFailedAt.set(task.id, nowMs);
      yield* Effect.logWarning("zm automations: could not ask about a task in trouble", {
        taskId: task.id,
        cause: asked.cause,
      });
      return;
    }
    yield* withSql(AutomationStore.setAsk(task.id, asked.value.id, { byZ3: true }));
    askCheckedAt.set(task.id, nowMs);
  });

  /**
   * Nothing sits in Needs you unattended (zm-eakh.16.35): a flip to failing gets a fix agent, and
   * another each time a run fails after the last one started, up to the day's budget; then one
   * ask on its owner bead; a `signal` job reports on its bead, and a failure a live bead
   * holds waits for it (zm-eakh.16.36). An answered ask starts an agent that reads the answer.
   */
  const heal = Effect.fn("zm.automations.heal")(function* () {
    const { tasks } = yield* scheduledTasks.list();
    const metas = yield* withSql(AutomationStore.readAllMeta());
    const recent = yield* withSql(AutomationStore.recentRuns(STREAK_WINDOW));
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    for (const task of tasks) {
      const row = metas.get(task.id) ?? AutomationStore.EMPTY_META_ROW;
      // One task's trouble must not hold up the rest.
      yield* healTask(task, row, recent.get(task.id) ?? [], nowMs).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("zm automations: could not heal a task", { taskId: task.id, cause }),
        ),
      );
    }
  });

  /** A digest's suggestions for a person, on the owner bead. */
  const askDigest = Effect.fn("zm.automations.askDigest")(function* (
    task: ScheduledTask,
    work: string,
    suggestions: ReadonlyArray<string>,
  ) {
    const card = (listed: boolean): RunTargets.NoteAsk => ({
      work,
      topic: "automation-digest",
      title: `Suggestions for ${task.title}`,
      question: `Act on the digest's suggestions for ${task.title}?`,
      context:
        `The automation ${task.title} wrote its digest and has suggestions Mezze will not apply ` +
        `on its own. ${listed ? suggestions.map((line, index) => `${index + 1}. ${line}`).join(" ") : "They are in the digest on the item."}`,
      choices: [
        "Act on them | Someone changes the job as suggested | Takes a person's time",
        "Leave the job as it is | Nothing changes | The suggestions wait for the next digest",
      ],
      recommend: "b",
      why: "Suggestions are optional; the job keeps running as it is.",
      searched: "Nothing else covers this digest.",
    });
    const asked = yield* Effect.exit(targets.askNote(card(true)));
    // zm keeps ids and paths off a card a person reads; a suggestion may carry one.
    if (asked._tag === "Failure") yield* targets.askNote(card(false));
  });

  /** One digest of the runs since the last; a tuner-limited prompt edit is applied. */
  const writeDigest = Effect.fn("zm.automations.writeDigest")(function* (
    task: ScheduledTask,
    metaRow: AutomationStore.MetaRow,
    runs: ReadonlyArray<AutomationStore.StoredRun>,
  ) {
    if (model._tag === "None") return;
    const { meta, repairedAt } = metaRow;
    const replies = yield* Effect.forEach(runs, (run) =>
      withSql(AutomationStore.finalReply(run)).pipe(
        Effect.map((text) => ({
          startedAt: run.startedAt,
          status: run.status,
          text: text ?? run.result ?? run.error ?? "(no reply)",
        })),
      ),
    );
    const script = meta.action !== "agent";
    const answer = yield* model.value.digest(
      Repair.digestPrompt({ file: writeAutomationFile(task, meta), replies, script }),
    );
    const now = yield* DateTime.now;
    const digest: AutomationDigest = {
      at: DateTime.formatIso(now),
      runs: runs.length,
      failures: runs.filter((run) => run.status !== "succeeded").length,
      noOps: Math.min(Math.max(answer.noOps, 0), runs.length),
      changed: answer.changed.trim(),
      suggestions: answer.suggestions
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 3),
    };
    yield* withSql(AutomationStore.insertDigest(task.id, digest));
    const edit = answer.promptEdit;
    const newPrompt = edit.prompt.trim();
    const wantsEdit =
      !script && edit.kind !== "bigger" && newPrompt !== "" && newPrompt !== task.prompt.trim();
    const mayEdit =
      wantsEdit &&
      (repairedAt === null ||
        DateTime.toEpochMillis(now) - Date.parse(repairedAt) >= Repair.REPAIR_COOLDOWN_MS) &&
      (yield* definitions.ready(task.id));
    if (mayEdit) {
      yield* withSql(AutomationStore.markRepaired(task.id, digest.at));
      yield* definitions.editPrompt(task, newPrompt);
    }
    const work = ownerBead(meta.owner);
    if (work === null) return;
    const counts = `${digest.runs} runs, ${digest.failures} failed, ${digest.noOps} found nothing`;
    const record = mayEdit
      ? `\n\nZ3 edited the prompt (${edit.kind}): ${edit.why}\n\nOld prompt:\n${task.prompt}\n\nNew prompt:\n${newPrompt}`
      : "";
    yield* targets.workComment({
      work,
      body:
        `DIGEST of ${task.title} (${counts}): ${digest.changed}` +
        digest.suggestions.map((line, index) => `\n${index + 1}. ${line}`).join("") +
        record,
    });
    const forPerson = [
      ...digest.suggestions,
      ...(wantsEdit && !mayEdit ? [`Edit the prompt: ${edit.why}`] : []),
    ];
    if (forPerson.length > 0) yield* askDigest(task, work, forPerson);
  });

  /** Writes the digests now due: `<N> runs` since the last, or `<N>d` with a run since. */
  const digestDue = Effect.fn("zm.automations.digestDue")(function* () {
    const metas = yield* withSql(AutomationStore.readAllMeta());
    const wanted = [...metas].filter(([, row]) => row.meta.digest !== null);
    if (wanted.length === 0) return;
    const { tasks } = yield* scheduledTasks.list();
    const latest = yield* withSql(AutomationStore.latestDigests());
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    for (const [taskId, row] of wanted) {
      const task = tasks.find((candidate) => candidate.id === taskId);
      const every = parseDigestEvery(row.meta.digest ?? "");
      if (task === undefined || every === null) continue;
      const since = latest.get(taskId)?.at ?? null;
      const runs = yield* withSql(AutomationStore.runsEndedSince(taskId, since, DIGEST_RUNS_MAX));
      const oldest = runs.at(-1);
      if (oldest === undefined) continue;
      const due =
        "runs" in every
          ? runs.length >= every.runs
          : nowMs - Date.parse(since ?? oldest.endedAt ?? oldest.startedAt) >=
            every.days * 24 * 60 * 60_000;
      if (!due) continue;
      yield* writeDigest(task, row, runs).pipe(
        Effect.catch((error) =>
          Effect.logWarning("zm automations: could not write a digest", {
            taskId,
            error: error.message,
          }),
        ),
      );
    }
  });

  /**
   * The tenth no-op in a row: one comment on the owner bead with an agent's brief, and one ask.
   * It never pauses or repairs the job: a wasteful trigger is not a broken prompt.
   */
  const noticeNoops = Effect.fn("zm.automations.noticeNoops")(function* (
    task: ScheduledTask,
    outcome: AutomationRunOutcome,
  ) {
    const { meta, noopNotifiedAt } = yield* withSql(AutomationStore.readMeta(task.id));
    if (outcome === "acted") {
      if (noopNotifiedAt !== null) yield* withSql(AutomationStore.setNoopNotified(task.id, null));
      return;
    }
    if (outcome !== "noop" || noopNotifiedAt !== null || AutomationStore.noopExpected(meta)) return;
    const runs = yield* withSql(AutomationStore.streakRuns(task.id, STREAK_WINDOW));
    const streak = AutomationStore.noopStreak(runs);
    if (streak < NOOP_STREAK_NOTIFY) return;
    // Stamped first, so a failed comment or ask is never filed twice.
    yield* withSql(
      AutomationStore.setNoopNotified(task.id, DateTime.formatIso(yield* DateTime.now)),
    );
    const { root } = yield* workspaceOf(task);
    // The ask is the point: a failed owner bead or comment must not stop it.
    const owner = yield* Effect.exit(ensureOwner(task, root));
    const work = owner._tag === "Success" ? owner.value : null;
    const trigger =
      task.schedule.type === "webhook"
        ? "a webhook"
        : (displaySchedule(task, meta) ?? "its schedule");
    const latest = runs
      .filter((run) => run.outcome === "noop")
      .slice(0, 5)
      .map((run) => run.result ?? "(no reply)");
    if (work !== null) {
      yield* targets
        .workComment({
          work,
          body:
            `NO-OP STREAK: the automation ${task.title} (scheduled task ${task.id}, fired by ` +
            `${trigger}) ran ${streak} times in a row and found nothing to do each time. ` +
            "Mezze asked the owner what to do; their answer lands here as OWNER DECISION.\n\n" +
            `Latest results:\n${latest.map((line) => `- ${line}`).join("\n")}\n\n` +
            `${NOOP_BRIEF_A}\n\n${NOOP_BRIEF_B}`,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("zm automations: could not comment a no-op streak", {
              taskId: task.id,
              cause,
            }),
          ),
        );
    }
    // One ask per streak; a dated topic keeps a later streak from colliding with an open ask.
    const topic = `automation-noop-${DateTime.formatIso(yield* DateTime.now)
      .slice(0, 10)
      .replaceAll("-", "")}`;
    const card = (listed: boolean): RunTargets.NoteAsk => ({
      work,
      cwd: root,
      topic,
      title: `${task.title} keeps finding nothing`,
      question: `${task.title} ran ${streak} times in a row and found nothing. Stop the repeat wakes?`,
      context:
        `The automation ${task.title} is fired by ${trigger}. Its last ${streak} runs each ` +
        "looked and found nothing to do, and each run costs an agent turn. " +
        (listed
          ? `Its latest results: ${latest.map((line, index) => `${index + 1}. ${line}`).join(" ")} `
          : "Its latest results are on the item. ") +
        "Mezze will not pause it or ask again until a run does something.",
      choices: [
        "Stop the repeat wakes | An agent finds what fires the job and makes it fire only when something changed | One agent run; the job may then wake less often",
        "It is meant to be quiet | An agent marks the job `noop: expected` so Mezze stops asking | The job keeps waking as often as now",
      ],
      recommend: "a",
      why: "Each run that finds nothing still costs an agent turn; the job should wake when something changed.",
      searched: "Nothing else covers this job.",
    });
    const asked = yield* Effect.exit(targets.askNote(card(true)));
    // zm keeps ids and paths off a card a person reads; a result line may carry one.
    if (asked._tag === "Failure") yield* targets.askNote(card(false));
  });

  /** Judges a few agent runs' outcomes, then notices a run of no-ops. Never on the settle path. */
  const judgeOutcomes = Effect.fn("zm.automations.judgeOutcomes")(function* () {
    if (outcomeJudge._tag === "None") return;
    const since = DateTime.formatIso(
      DateTime.subtract(yield* DateTime.now, { milliseconds: JUDGE_LOOKBACK_MS }),
    );
    const pending = yield* withSql(AutomationStore.unjudgedRuns(since, JUDGE_BATCH));
    if (pending.length === 0) return;
    const { tasks } = yield* scheduledTasks.list();
    for (const run of pending) {
      const task = tasks.find((candidate) => candidate.id === run.taskId);
      const reply = task === undefined ? null : yield* withSql(AutomationStore.finalReply(run));
      // A deleted task, or a run that ended with no reply, has nothing to judge.
      if (task === undefined || reply === null) {
        yield* withSql(AutomationStore.setOutcome(run.id, "held"));
        continue;
      }
      const { outcome, line } = yield* outcomeJudge.value.judge({ title: task.title, reply });
      yield* withSql(AutomationStore.setOutcome(run.id, outcome, line));
      yield* noticeNoops(task, outcome).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("zm automations: could not report a no-op streak", {
            taskId: task.id,
            cause,
          }),
        ),
      );
    }
  });

  /**
   * Builds the shared rows of a few settled runs and queues them for their desks (zm-7amz.5.6):
   * a failed run's reason and a report's result are the judge's sentence, or none. Never on the
   * settle path.
   */
  const shareRuns = Effect.fn("zm.automations.shareRuns")(function* () {
    const now = yield* DateTime.now;
    const since = DateTime.formatIso(DateTime.subtract(now, { milliseconds: JUDGE_LOOKBACK_MS }));
    const holdUnjudgedSince =
      outcomeJudge._tag === "None"
        ? null
        : DateTime.formatIso(DateTime.subtract(now, { milliseconds: OUTCOME_WAIT_MS }));
    const pending = yield* withSql(
      AutomationStore.unsharedRuns({ since, holdUnjudgedSince, limit: SHARE_BATCH }),
    );
    if (pending.length === 0) return;
    const { tasks } = yield* scheduledTasks.list();
    for (const run of pending) {
      // A run that fails now stays unmarked for the next pass; the runs behind it still go.
      yield* shareRun(run, tasks).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("zm automations: could not share a run", { runId: run.id, cause }),
        ),
      );
    }
  });

  const shareRun = Effect.fn("zm.automations.shareRun")(function* (
    run: AutomationStore.StoredRun,
    tasks: ReadonlyArray<ScheduledTask>,
  ) {
    // Only a shared job's failure is worth a model call; queueSharedRun checks sharing again.
    const share = yield* withSql(AutomationStore.readShare(run.taskId));
    const title = tasks.find((task) => task.id === run.taskId)?.title ?? "";
    const judge = share === "on" && reasonJudge._tag === "Some" ? reasonJudge.value : null;
    const reason =
      judge !== null && run.status === "failed" && run.error !== null
        ? yield* judge.judge({ title, error: run.error })
        : null;
    // A reporting job's summary can be a raw log line, so only the judge's sentence about it goes.
    const reportResult =
      judge !== null &&
      run.trigger === "report" &&
      (run.status === "succeeded" || run.status === "skipped") &&
      run.result !== null
        ? yield* judge.describe({ title, status: run.status, summary: run.result })
        : null;
    const row = sharedRunRow(run, reason, reportResult);
    const mark = yield* withSql(
      AutomationStore.queueSharedRun({
        run,
        rowJson: row === null ? null : encodeRow(row),
        at: DateTime.formatIso(yield* DateTime.now),
      }),
    );
    if (mark === "invalid") {
      yield* Effect.logWarning("zm automations: a run's shared row did not pass the desk's check", {
        runId: run.id,
      });
    }
  });

  /** Returns the runs that just succeeded. */
  const tick = Effect.fn("zm.automations.tick")(function* () {
    const succeeded = yield* withSql(settleAll());
    yield* applyHealth();
    yield* withSql(AutomationStore.sweep());
    yield* recompileZoned();
    return succeeded;
  });

  return {
    list,
    runs,
    getFile,
    putFile,
    plan,
    setTeam,
    setProjects,
    describe,
    repair,
    digestDue,
    judgeOutcomes,
    shareRuns,
    heal,
    tick,
  };
});

/**
 * For the file tools and RPCs; the loop in `layer` is what starts and settles runs. It reads the
 * saved cloud environments, so `target: cloud:<name>` saves for a name added there.
 */
export const make = Effect.gen(function* () {
  const cloudRuns = yield* CloudRuns.make().pipe(
    Effect.provideService(ZmRunTargets, RunTargets.unavailable),
  );
  const lookups = yield* PublishLookups.makeLive();
  return yield* makeWith.pipe(
    Effect.provideService(CloudRuns.ZmCloudRuns, cloudRuns),
    Effect.provideService(ZmRunTargets, RunTargets.unavailable),
    Effect.provideService(PublishLookups.ZmPublishLookups, lookups),
  );
});

export type Automations = Effect.Success<typeof make>;

/**
 * Ends runs, applies health and sweeps on a loop beside the server. A run that succeeded settles
 * its thread out of the sidebar's active list when nothing there needs the user.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const automations = yield* makeWith;
    yield* forkParked(
      automations.tick().pipe(
        Effect.flatMap((succeeded) =>
          Effect.forEach(succeeded, (run) => settleRunThread(run), {
            discard: true,
            concurrency: "unbounded",
          }),
        ),
        Effect.ignoreCause({ log: true }),
        Effect.andThen(stopExpiredRunTurns().pipe(Effect.ignoreCause({ log: true }))),
        Effect.repeat(Schedule.spaced(LOOK_EVERY)),
      ),
    );
    // Apart from the tick: it calls zm and starts agents, which must not hold runs from settling.
    yield* forkParked(
      automations
        .heal()
        .pipe(Effect.ignoreCause({ log: true }), Effect.repeat(Schedule.spaced(HEAL_EVERY))),
    );
    // Apart from the tick, so a slow Sonnet call never holds runs from settling.
    yield* forkParked(
      automations
        .digestDue()
        .pipe(Effect.ignoreCause({ log: true }), Effect.repeat(Schedule.spaced(DIGEST_EVERY))),
    );
    // Apart from the tick for the same reason: each pass makes up to JUDGE_BATCH Haiku calls.
    yield* forkParked(
      automations
        .judgeOutcomes()
        .pipe(Effect.ignoreCause({ log: true }), Effect.repeat(Schedule.spaced(JUDGE_EVERY))),
    );
    // Apart from the tick too: a pass makes up to SHARE_BATCH Haiku calls.
    yield* forkParked(
      automations
        .shareRuns()
        .pipe(Effect.ignoreCause({ log: true }), Effect.repeat(Schedule.spaced(JUDGE_EVERY))),
    );
  }),
).pipe(
  Layer.provide(CloudRuns.layer),
  Layer.provide(RunTargets.layer),
  Layer.provide(Repair.layer),
  Layer.provide(OutcomeJudge.layer),
  Layer.provide(ReasonJudge.layer),
  Layer.provide(ProjectionStore.layer),
);
