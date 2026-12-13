/**
 * `zm` mode's projection, on its own loop (the automations tick settles runs and must not wait on
 * zm): records copied one way into tasks, a body fetched only when `rev` moved. A tombstone deletes
 * the task; absence never deletes a record, except a spent one-time job's; a conflict never applies.
 */
import type { ScheduledTask } from "@t3tools/contracts";
import {
  contentOf,
  type ZmAutomationEnvelope,
  type ZmAutomationRecord,
} from "@t3tools/zm-client/automationRecords";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import * as AutomationStore from "./AutomationStore.ts";
import * as RecordLinks from "./RecordLinks.ts";
import type { RecordHealth } from "./RecordHealth.ts";
import { runImport } from "./RecordImport.ts";
import { ALREADY_LINKED, sendToZm } from "./RecordResolve.ts";
import { projectOf, taskProject } from "./StoreMode.ts";
import { type RecordStore, resumeTask, type SecretCarry, zmFailure } from "./ZmDefinitionStore.ts";

export const LOOK_EVERY = Duration.seconds(15);
const BACKOFF_FIRST_MS = 15_000;
const BACKOFF_MAX_MS = 15 * 60_000;

export interface ProjectionState {
  /** When zm last answered a look: the tasks are definitions as of then. */
  readonly asOf: string | null;
  readonly lastError: string | null;
}

const TEAMS_FROM_LINKS = "teams-from-links";

export const makeProjection = Effect.fn("zm.automations.projection.make")(function* (
  store: RecordStore,
  health: Pick<RecordHealth, "afterApply" | "tombstone">,
) {
  const state = yield* Ref.make<ProjectionState>({ asOf: null, lastError: null });
  // A failure that may pass (a busy database, zm mid-restart): retried, backing off to 15 min.
  const backoff = new Map<string, { readonly untilMs: number; readonly delayMs: number }>();

  const nowMs = DateTime.now.pipe(Effect.map(DateTime.toEpochMillis));
  // Every apply here, applied or refused, posts the task's health right after.
  const applyLocked = (...args: Parameters<RecordStore["applyLocked"]>) =>
    store.applyLocked(...args).pipe(Effect.tap(() => health.afterApply(args[0].task_id)));

  /** A job built here from a record made elsewhere is published where that record is. */
  const teamFromRecord = Effect.fn("zm.automations.projection.teamFromRecord")(function* (
    record: ZmAutomationRecord,
  ) {
    if ((yield* store.db(AutomationStore.readMeta(record.task_id))).meta.team !== null) return;
    yield* store.db(AutomationStore.setTeam(record.task_id, record.project));
  });

  /**
   * Before a job's `team` chose its project, every linked job had none: each names its link's
   * project once, so nothing is unpublished by the upgrade. A link from before links kept a
   * project waits for its import to find it; until every one is named, nothing is unpublished.
   * Lock held by the caller.
   */
  const teamsFromLinks = Effect.fn("zm.automations.projection.teamsFromLinks")(function* () {
    if (yield* store.db(RecordLinks.marked(TEAMS_FROM_LINKS))) return true;
    const metas = yield* store.db(AutomationStore.readAllMeta());
    const waiting: Array<string> = [];
    for (const link of yield* store.db(RecordLinks.readLinks())) {
      if ((metas.get(link.taskId)?.meta.team ?? null) !== null) continue;
      if (link.zmProject === "") {
        waiting.push(link.taskId);
        continue;
      }
      yield* store.db(AutomationStore.setTeam(link.taskId, link.zmProject));
    }
    if (waiting.length > 0) {
      yield* Effect.logWarning(
        "zm automations: nothing is unpublished until the import finds these old links' projects",
        { taskIds: waiting },
      );
      return false;
    }
    yield* store.db(RecordLinks.mark(TEAMS_FROM_LINKS, DateTime.formatIso(yield* DateTime.now)));
    return true;
  });

  const retryLater = (taskId: string, at: number) => {
    const delayMs = Math.min(
      (backoff.get(taskId)?.delayMs ?? BACKOFF_FIRST_MS / 2) * 2,
      BACKOFF_MAX_MS,
    );
    backoff.set(taskId, { untilMs: at + delayMs, delayMs });
  };

  /** A one-time job whose time has passed: it ran here, or it never can. */
  const spent = Effect.fn("zm.automations.projection.spent")(function* (
    record: ZmAutomationRecord,
    at: number,
  ) {
    const read = yield* store.compile(contentOf(record), true, null, null);
    return (
      read.ok && read.input.schedule.type === "once" && Date.parse(read.input.schedule.runAt) <= at
    );
  });

  /** One record onto its task, unless a hold or a refusal keeps it. Lock held by caller. */
  const settle = Effect.fn("zm.automations.projection.settle")(function* (
    envelope: ZmAutomationEnvelope,
    link: RecordLinks.Link | undefined,
    task: ScheduledTask | undefined,
    at: number,
  ) {
    if (link === undefined) {
      if (envelope.deleted != null) return;
      // A task here under that id that zm does not know is unlinked; a person links it.
      if (task !== undefined) return;
      // Made elsewhere (an approved create): the home builds it.
      const record = yield* store.getRecord(envelope.id, envelope.task_id);
      // Named before its link, so no crash leaves a linked job with no team.
      yield* teamFromRecord(record);
      yield* store.db(
        RecordLinks.writeLink(RecordLinks.newLink(envelope.task_id, envelope.id, record.project)),
      );
      yield* applyLocked(record);
      return;
    }
    // A held thread delete or move goes to zm first; applying the record now would undo it.
    if (link.stale || link.hold === "conflict" || link.pending !== null) return;
    if (envelope.deleted != null) {
      if (task !== undefined) yield* store.inner.delete({ id: task.id });
      yield* health.tombstone(link, envelope.rev);
      yield* store.db(RecordLinks.deleteLink(link.taskId));
      return;
    }
    let current = link;
    // An approved resume past the pause ends it; a record that says off stays off.
    if (
      current.hold === "auto" &&
      envelope.resume_rev != null &&
      current.holdRev !== null &&
      envelope.resume_rev > current.holdRev
    ) {
      yield* store.db(RecordLinks.writeLink({ ...current, hold: null, holdRev: null }));
      yield* store.db(AutomationStore.resetHealth(current.taskId));
      current = { ...current, hold: null, holdRev: null };
      if (envelope.rev === current.appliedRev && task !== undefined) {
        yield* store.inner.setEnabled({ id: task.id, enabled: envelope.enabled });
      }
    }
    const lost = task === undefined;
    const moved = envelope.rev !== current.appliedRev;
    // Upstream removes a one-time task once it ran; a rebuild of it would be refused as past.
    const maybeSpent = lost && !moved && envelope.enabled;
    if (!lost && !moved) {
      if (current.listedRev !== envelope.rev || current.threadId !== task.threadId) {
        yield* store.db(
          RecordLinks.writeLink({
            ...current,
            listedRev: envelope.rev,
            threadId: task.threadId,
          }),
        );
      }
      return;
    }
    // Refused once at this rev: not again until the rev moves or the secret is given.
    const refused = current.failedRev === envelope.rev;
    if (refused && !maybeSpent) return;
    if ((backoff.get(current.taskId)?.untilMs ?? 0) > at) return;
    const record = yield* store.getRecord(envelope.id, envelope.task_id);
    if (maybeSpent && (yield* spent(record, at))) {
      yield* Effect.logInfo(
        "zm automations: a one-time job past its time is gone here; tombstoning",
        {
          taskId: current.taskId,
          recordId: record.id,
        },
      );
      yield* store.hold(current.taskId, { delete: true });
      const pushed = yield* Effect.result(store.pushHeld(current.taskId));
      if (pushed._tag === "Failure") {
        yield* Effect.logInfo("zm automations: a spent one-time job's tombstone waits for zm", {
          taskId: current.taskId,
          reason: pushed.failure.message,
        });
      }
      return;
    }
    if (refused) {
      retryLater(current.taskId, at);
      return;
    }
    const applied = yield* Effect.result(applyLocked(record));
    if (applied._tag === "Failure") {
      retryLater(current.taskId, at);
      yield* Effect.logWarning("zm automations: could not apply a record; retrying", {
        taskId: current.taskId,
        reason: applied.failure.message,
      });
      return;
    }
    backoff.delete(current.taskId);
    if (applied.success._tag === "refused") {
      yield* Effect.logWarning("zm automations: a record can't be applied here", {
        taskId: current.taskId,
        rev: record.rev,
        reason: applied.success.error,
      });
    }
  });

  /**
   * Makes what is published in `project` match each job's `team`: a link whose job names another
   * project, or none, is unpublished (a move then publishes it there); a job naming `project`
   * with no link is published, once its import ran. A delisted project is only emptied.
   */
  const reconcile = Effect.fn("zm.automations.projection.reconcile")(function* (
    project: string,
    listed: boolean,
    mayUnpublish: boolean,
  ) {
    const at = yield* nowMs;
    const onList = yield* store.listed;
    const links = yield* store.db(RecordLinks.readLinks());
    const metas = yield* store.db(AutomationStore.readAllMeta());
    const teamOf = (taskId: string) => metas.get(taskId)?.meta ?? null;
    const linked = new Set(links.map((link) => link.taskId));
    /** Whether `link` is published here though its job's team names another project, or none. */
    const strayed = (
      link: RecordLinks.Link,
      meta: AutomationStore.AutomationMeta | null,
      list: { readonly projects: ReadonlyArray<string> },
    ) =>
      link.zmProject === project &&
      link.pending === null &&
      link.hold !== "conflict" &&
      // A stale link in a listed project waits for its import; a delisted one has none.
      !(link.stale && listed) &&
      projectOf(list, { id: link.taskId }, meta) !== project;
    for (const link of mayUnpublish ? links : []) {
      if (!strayed(link, teamOf(link.taskId), onList)) continue;
      // Decided again under the lock: a save may have named this project since.
      const taken = yield* Effect.result(
        store.lock.withPermits(1)(
          Effect.gen(function* () {
            const now = yield* store.db(RecordLinks.readLink(link.taskId));
            const { meta } = yield* store.db(AutomationStore.readMeta(link.taskId));
            if (now === null || !strayed(now, meta, yield* store.listed)) return;
            yield* store.hold(link.taskId, { unpublish: true });
            yield* store.pushHeld(link.taskId);
          }),
        ),
      );
      if (taken._tag === "Failure") {
        yield* Effect.logInfo("zm automations: taking a job back waits for zm", {
          taskId: link.taskId,
          reason: taken.failure.message,
        });
      }
    }
    if (!listed) return;
    for (const task of (yield* store.inner.list()).tasks) {
      if (linked.has(task.id)) continue;
      if (projectOf(onList, task, teamOf(task.id)) !== project) continue;
      if ((backoff.get(task.id)?.untilMs ?? 0) > at) continue;
      const sent = yield* Effect.result(sendToZm(store, health, task.id));
      // Linked since this look read the links: published, as wanted.
      if (sent._tag === "Failure" && sent.failure.message !== ALREADY_LINKED) {
        retryLater(task.id, at);
        yield* Effect.logWarning("zm automations: a job could not be published; retrying", {
          taskId: task.id,
          project,
          reason: sent.failure.message,
        });
      } else {
        backoff.delete(task.id);
      }
    }
  });

  /** One project's look: claim, push what is held, import if not done, then apply what moved. */
  const lookAt = Effect.fn("zm.automations.projection.lookAt")(function* (
    project: string,
    onList: boolean,
    mayUnpublish: boolean,
  ) {
    yield* store.claim.claim(project);
    if (!(yield* store.claim.mayWrite(project))) return "skipped" as const;
    const home = (yield* store.claim.install).home;
    if (home === null) return "skipped" as const;

    const list = yield* store.listed;
    for (const link of yield* store.db(RecordLinks.readLinks())) {
      // A link from before links kept a project counts as its task's, so a held delete still goes.
      if (taskProject(list, { id: link.taskId }, null, link) !== project) continue;
      if (link.pending === null && link.hold !== "stop") continue;
      if (link.stale && link.pending === null) continue;
      const pushed = yield* Effect.result(store.lock.withPermits(1)(store.pushHeld(link.taskId)));
      if (pushed._tag === "Failure") {
        yield* Effect.logInfo("zm automations: a held change waits for zm", {
          taskId: link.taskId,
          reason: pushed.failure.message,
        });
      }
    }

    if (!onList) {
      yield* reconcile(project, false, mayUnpublish);
      return "skipped" as const;
    }
    if ((yield* store.db(RecordLinks.importDone(project))) === null) {
      if ((yield* runImport(store, project)) === null) return "skipped" as const;
    }
    yield* reconcile(project, true, mayUnpublish);

    const mark = yield* store.unsureMark;
    const listed = yield* Effect.result(
      store.zm(store.records.list({ project, home, deleted: true })),
    );
    if (listed._tag === "Failure") return zmFailure(listed.failure);
    const at = yield* nowMs;
    yield* store.lock.withPermits(1)(
      Effect.gen(function* () {
        const links = yield* store.db(RecordLinks.readLinks());
        const byRecord = new Map(links.map((link) => [link.recordId, link]));
        const { tasks } = yield* store.inner.list();
        const byTask = new Map(tasks.map((task) => [task.id as string, task]));
        for (const envelope of listed.success.automations) {
          if (envelope.home !== home || envelope.kind !== "automation") continue;
          const link = byRecord.get(envelope.id);
          const outcome = yield* Effect.result(
            settle(envelope, link, byTask.get(link?.taskId ?? envelope.task_id), at),
          );
          if (outcome._tag === "Failure") {
            yield* Effect.logWarning("zm automations: a record look failed", {
              taskId: envelope.task_id,
              reason: outcome.failure.message,
            });
          }
        }
        yield* store.settleUnsure(
          project,
          mark,
          new Set(
            listed.success.automations
              .filter(
                (envelope) =>
                  envelope.home === home &&
                  envelope.kind === "automation" &&
                  envelope.deleted == null,
              )
              .map((envelope) => envelope.task_id),
          ),
        );
      }),
    );
    return "answered" as const;
  });

  /**
   * One look over every listed project, and every project a link is still in (so a delisted
   * project's jobs are taken back); one project's failure never stops another's.
   */
  const look = Effect.gen(function* () {
    if (store.settings.mode !== "zm") return;
    const named = yield* Effect.result(store.lock.withPermits(1)(teamsFromLinks()));
    // Unpublishing waits for it: without it every job from before `team` would be taken back.
    if (named._tag === "Failure") {
      yield* Effect.logWarning("zm automations: naming linked jobs' teams failed", {
        reason: named.failure.message,
      });
      yield* Ref.update(state, (s) => ({ ...s, lastError: named.failure.message }));
      return;
    }
    let answered = false;
    let lastError: string | null = null;
    const listed = yield* store.claim.projects;
    const linked = (yield* store.db(RecordLinks.readLinks()).pipe(Effect.orElseSucceed(() => [])))
      .map((link) => link.zmProject)
      .filter((project) => project !== "" && !listed.includes(project));
    for (const project of [...listed, ...new Set(linked)]) {
      const outcome = yield* Effect.result(
        lookAt(project, listed.includes(project), named.success),
      );
      if (outcome._tag === "Failure") {
        lastError = outcome.failure.message;
        yield* Effect.logWarning("zm automations: a projection look failed", {
          project,
          reason: outcome.failure.message,
        });
      } else if (outcome.success === "answered") {
        answered = true;
      } else if (outcome.success !== "skipped") {
        lastError = outcome.success;
      }
    }
    if (lastError !== null) {
      yield* Ref.update(state, (s) => ({ ...s, lastError }));
      return;
    }
    if (answered) {
      yield* Ref.set(state, { asOf: DateTime.formatIso(yield* DateTime.now), lastError: null });
    }
  }).pipe(Effect.withSpan("zm.automations.projection.look"));

  /** `zm.automationSecretSet`: a signed record with no task here applies with its secret. */
  const setSecret = Effect.fn("zm.automations.projection.setSecret")(function* (
    recordId: string,
    secret: SecretCarry,
  ) {
    const record = yield* store.getRecord(recordId, recordId);
    return yield* store.lock.withPermits(1)(
      Effect.gen(function* () {
        const link = yield* store.db(RecordLinks.readLink(record.task_id));
        if (link === null) {
          yield* teamFromRecord(record);
          yield* store.db(
            RecordLinks.writeLink(RecordLinks.newLink(record.task_id, record.id, record.project)),
          );
        }
        return yield* applyLocked(record, { secret });
      }),
    );
  });

  return {
    look,
    state: Ref.get(state),
    setSecret,
    resume: (taskId: string) => resumeTask(store, taskId),
  };
});

export type Projection = Effect.Success<ReturnType<typeof makeProjection>>;
