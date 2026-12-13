/**
 * A person's way out of what `zm.automationRecords` shows: a conflict's two files and its two
 * answers (keep local, take zm), and an unlinked task sent to zm. Each runs under the apply lock
 * and posts the task's health after.
 */
import { ScheduledTaskError, ScheduledTaskId } from "@t3tools/contracts";
import {
  type AutomationRecordContent,
  contentOf,
  type ZmAutomationRecord,
} from "@t3tools/zm-client/automationRecords";
import * as Effect from "effect/Effect";

import * as AutomationStore from "./AutomationStore.ts";
import * as RecordLinks from "./RecordLinks.ts";
import type { RecordHealth } from "./RecordHealth.ts";
import { agreedHash, fileOf, recordPatch, zmRefusal } from "./record.ts";
import { holdFor } from "./RecordImport.ts";
import {
  IMPORTING,
  NO_PROJECT,
  NOT_HOME,
  type RecordStore,
  zmFailure,
} from "./ZmDefinitionStore.ts";

export const NOT_IN_CONFLICT = "This task is not in conflict with zm.";
export const ALREADY_LINKED = "This task already has a zm record.";
const DELETED_HOLDS_ID =
  "zm holds a deleted record under this task's id, so it can't be sent again. Copy its file into a new automation instead.";
const TASK_GONE = "This task is no longer on this machine.";

type Health = Pick<RecordHealth, "afterApply" | "tombstone">;

const fail = (message: string, taskId: string) =>
  new ScheduledTaskError({ message, taskId: ScheduledTaskId.make(taskId) });

/** The record, deleted ones too; null once zm purged it. */
const readRecord = (store: RecordStore, recordId: string, taskId: string) =>
  store.zm(store.records.get(recordId)).pipe(
    Effect.map((record): ZmAutomationRecord | null => record),
    Effect.catchTags({ ZmAutomationNotFound: () => Effect.succeed(null) }),
    Effect.mapError((error) => fail(zmFailure(error), taskId)),
  );

/** The zm project a task's record is (or would be) in, once this install holds its home. */
const writableProject = Effect.fn("zm.automations.resolve.writableProject")(function* (
  store: RecordStore,
  taskId: string,
) {
  const project = yield* store.projectFor(taskId);
  if (project === null) return yield* fail(NO_PROJECT, taskId);
  if (!(yield* store.claim.mayWrite(project))) return yield* fail(NOT_HOME, taskId);
  return project;
});

const conflictLink = Effect.fn("zm.automations.resolve.conflictLink")(function* (
  store: RecordStore,
  taskId: string,
) {
  const link = yield* store.db(RecordLinks.readLink(taskId));
  if (link === null || link.hold !== "conflict") return yield* fail(NOT_IN_CONFLICT, taskId);
  return link;
});

/** PATCHes the record to `content`; once more from a fresh read if zm moved meanwhile. */
const pushContent = Effect.fn("zm.automations.resolve.pushContent")(function* (
  store: RecordStore,
  record: ZmAutomationRecord,
  content: AutomationRecordContent,
  taskId: string,
) {
  const install = yield* store.install;
  const once = (from: ZmAutomationRecord) => {
    const change = recordPatch(contentOf(from), content);
    return change === null
      ? Effect.succeed(from)
      : store.zm(store.records.patch(from.id, { ...change, rev: from.rev, install }));
  };
  const first = yield* Effect.result(once(record));
  if (first._tag === "Success") return first.success;
  if (first.failure._tag !== "ZmAutomationConflict") {
    return yield* fail(zmFailure(first.failure), taskId);
  }
  const fresh = yield* store.getRecord(record.id, taskId);
  return yield* once(fresh).pipe(Effect.mapError((error) => fail(zmFailure(error), taskId)));
});

/** Local and zm agree on `record` now: the link says so, with Z3's own pause kept. */
const linkAgreed = (
  store: RecordStore,
  link: RecordLinks.Link,
  record: ZmAutomationRecord,
  content: AutomationRecordContent,
  hold: RecordLinks.LinkHold | null,
  threadId: string | null,
) =>
  store.db(
    RecordLinks.writeLink({
      ...link,
      recordId: record.id,
      zmProject: record.project,
      listedRev: record.rev,
      appliedRev: record.rev,
      appliedEnabled: record.enabled,
      agreedHash: agreedHash(content),
      hold,
      holdRev: hold === null ? null : record.rev,
      threadId,
      stale: false,
      failedRev: null,
      failedError: null,
    }),
  );

/** A conflicted task's two files, as the file editor shows them. */
export const conflictVersions = Effect.fn("zm.automations.resolve.versions")(function* (
  store: RecordStore,
  taskId: string,
) {
  const link = yield* conflictLink(store, taskId);
  const task = yield* store.findTask(taskId);
  const row = yield* store.db(AutomationStore.readMeta(taskId));
  const record = yield* readRecord(store, link.recordId, taskId);
  const live = record !== null && record.deleted == null ? record : null;
  const local = task === null ? null : store.localContent(task, row, link.hold);
  // `team` is this machine's on both sides: taking zm keeps it (compileRecord).
  return {
    taskId,
    recordId: link.recordId,
    local: local === null ? null : fileOf(local, local.enabled, row.meta.team),
    zm: live === null ? null : fileOf(contentOf(live), live.enabled, row.meta.team),
    zmRev: live?.rev ?? null,
  };
});

/**
 * Keep local: zm's record becomes this machine's version. When zm deleted the record, the task
 * stays here unlinked and keeps firing.
 */
export const keepLocal = Effect.fn("zm.automations.resolve.keepLocal")(function* (
  store: RecordStore,
  health: Health,
  taskId: string,
) {
  yield* store.lock.withPermits(1)(
    Effect.gen(function* () {
      yield* writableProject(store, taskId);
      const link = yield* conflictLink(store, taskId);
      const task = yield* store.findTask(taskId);
      if (task === null) return yield* fail(TASK_GONE, taskId);
      const record = yield* readRecord(store, link.recordId, taskId);
      if (record === null || record.deleted != null) {
        yield* store.db(RecordLinks.deleteLink(taskId));
        return;
      }
      const row = yield* store.db(AutomationStore.readMeta(taskId));
      const hold = holdFor(task, row, true);
      const content = store.localContent(task, row, hold);
      const refusal = zmRefusal(content);
      if (refusal !== null) return yield* fail(refusal, taskId);
      const pushed = yield* pushContent(store, record, content, taskId);
      yield* linkAgreed(store, link, pushed, content, hold, task.threadId);
    }),
  );
  yield* health.afterApply(taskId);
});

/** Take zm: the record is applied over this machine's version; a deleted one deletes the task. */
export const takeZm = Effect.fn("zm.automations.resolve.takeZm")(function* (
  store: RecordStore,
  health: Health,
  taskId: string,
) {
  const outcome = yield* store.lock.withPermits(1)(
    Effect.gen(function* () {
      yield* writableProject(store, taskId);
      const link = yield* conflictLink(store, taskId);
      const record = yield* readRecord(store, link.recordId, taskId);
      if (record === null || record.deleted != null) {
        if ((yield* store.findTask(taskId)) !== null) {
          yield* store.inner.delete({ id: ScheduledTaskId.make(taskId) });
        }
        yield* store.db(RecordLinks.deleteLink(taskId));
        return { _tag: "deleted", link, rev: record?.rev ?? null } as const;
      }
      yield* store.db(RecordLinks.writeLink({ ...link, hold: null, holdRev: null }));
      return { _tag: "applied", result: yield* store.applyLocked(record) } as const;
    }),
  );
  if (outcome._tag === "deleted") {
    if (outcome.rev !== null) yield* health.tombstone(outcome.link, outcome.rev);
    return;
  }
  yield* health.afterApply(taskId);
  if (outcome.result._tag === "refused") return yield* fail(outcome.result.error, taskId);
});

/** Send to zm: a task with no record gets one, made from this machine's version. */
export const sendToZm = Effect.fn("zm.automations.resolve.sendToZm")(function* (
  store: RecordStore,
  health: Health,
  taskId: string,
) {
  yield* store.lock.withPermits(1)(
    Effect.gen(function* () {
      const project = yield* writableProject(store, taskId);
      if ((yield* store.db(RecordLinks.importDone(project))) === null) {
        return yield* fail(IMPORTING, taskId);
      }
      if ((yield* store.db(RecordLinks.readLink(taskId))) !== null) {
        return yield* fail(ALREADY_LINKED, taskId);
      }
      const task = yield* store.findTask(taskId);
      if (task === null) return yield* fail(TASK_GONE, taskId);
      const home = (yield* store.claim.install).home;
      if (home === null) return yield* fail(NOT_HOME, taskId);
      const row = yield* store.db(AutomationStore.readMeta(taskId));
      const hold = holdFor(task, row, true);
      const content = store.localContent(task, row, hold);
      const refusal = zmRefusal(content);
      if (refusal !== null) return yield* fail(refusal, taskId);
      const install = yield* store.install;
      const made = yield* Effect.result(
        store.zm(store.records.create({ ...content, project, home, taskId, install })),
      );
      let record: ZmAutomationRecord;
      if (made._tag === "Success") {
        record = made.success;
      } else if (made.failure._tag === "ZmAutomationConflict") {
        // A send that timed out after zm took it, or a record under this id: it is the one.
        const listed = yield* store
          .zm(store.records.list({ project, home, deleted: true }))
          .pipe(Effect.mapError((error) => fail(zmFailure(error), taskId)));
        const envelope = listed.automations.find((entry) => entry.task_id === taskId);
        if (envelope === undefined) return yield* fail(zmFailure(made.failure), taskId);
        if (envelope.deleted != null) return yield* fail(DELETED_HOLDS_ID, taskId);
        const found = yield* store.getRecord(envelope.id, taskId);
        record = yield* pushContent(store, found, content, taskId);
      } else {
        return yield* fail(zmFailure(made.failure), taskId);
      }
      yield* linkAgreed(
        store,
        RecordLinks.newLink(taskId, record.id, project),
        record,
        content,
        hold,
        task.threadId,
      );
    }),
  );
  yield* health.afterApply(taskId);
});
