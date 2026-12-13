/**
 * The switch to `zm` mode: the home imports its own tasks by task id into each listed project,
 * resumably, writing that project's marker last. Local goes over zm only when this install linked the task, zm has not moved and
 * local has, so a copy from a backup (no links) changes no record. A rollback marks links stale.
 */
import type { ScheduledTask } from "@t3tools/contracts";
import {
  contentOf,
  type ZmAutomationEnvelope,
  type ZmAutomationRecord,
} from "@t3tools/zm-client/automationRecords";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as AutomationStore from "./AutomationStore.ts";
import * as RecordLinks from "./RecordLinks.ts";
import { agreedHash, recordPatch, zmRefusal } from "./record.ts";
import { taskProject } from "./StoreMode.ts";
import { type RecordStore, zmFailure } from "./ZmDefinitionStore.ts";

export interface ImportReport {
  readonly created: ReadonlyArray<string>;
  readonly linked: ReadonlyArray<string>;
  /** Linked with zm's version to apply; local differed. */
  readonly zmWins: ReadonlyArray<string>;
  readonly localWins: ReadonlyArray<string>;
  readonly conflicts: ReadonlyArray<string>;
  readonly deleted: ReadonlyArray<string>;
  /** Stale links whose task is gone while the record lives: a person deletes the record. */
  readonly orphans: ReadonlyArray<string>;
  /** Tasks zm would refuse as records; they keep firing, unlinked. */
  readonly unlinked: ReadonlyArray<string>;
}

/**
 * Z3's own pause, wherever a link is made or kept: a task paused while zm was not the store (a
 * rollback) is neither a change nor turned back on.
 */
export const holdFor = (
  task: ScheduledTask,
  row: AutomationStore.MetaRow,
  recordEnabled: boolean,
) => (!task.enabled && row.autoPausedAt !== null && recordEnabled ? ("auto" as const) : null);

/** zm's answers that refuse the record itself (malformed, too large, invalid). */
const RECORD_REFUSALS = new Set<unknown>([400, 413, 422]);

/**
 * zm's refusal of one record, not of every write (its route missing, a timeout, the claim, a
 * 5xx that a later import retries).
 */
const refusedAlone = (error: { readonly _tag: string; readonly status?: unknown }) =>
  error._tag === "ZmError" && RECORD_REFUSALS.has(error.status);

/**
 * Runs one project's import under the apply lock: the tasks whose project it is, and the links
 * into it. Null (to run again next look) when zm can't be read.
 */
export const runImport = Effect.fn("zm.automations.import")(function* (
  store: RecordStore,
  project: string,
) {
  return yield* store.lock
    .withPermits(1)(
      Effect.gen(function* () {
        const home = (yield* store.claim.install).home;
        if (home === null) return null;
        const install = yield* store.install;
        const listed = yield* store.zm(store.records.list({ project, home, deleted: true }));
        const byTask = new Map<string, ZmAutomationEnvelope>();
        const byId = new Map<string, ZmAutomationEnvelope>();
        for (const envelope of listed.automations) {
          byId.set(envelope.id, envelope);
          if (envelope.home === home) byTask.set(envelope.task_id, envelope);
        }
        const links = new Map(
          (yield* store.db(RecordLinks.readLinks())).map((link) => [link.taskId, link]),
        );
        // A link from before links kept a project: its record may be in another listed one, whose
        // import (run or not yet) then takes it up.
        const movedElsewhere = Effect.fnUntraced(function* (old: RecordLinks.Link) {
          if (old.zmProject !== "") return false;
          const found = yield* store
            .zm(store.records.get(old.recordId))
            .pipe(Effect.catchTags({ ZmAutomationNotFound: () => Effect.succeed(null) }));
          if (found === null || found.project === project) return false;
          if (!(yield* store.claim.projects).includes(found.project)) {
            // Never made again here, and never written there: it waits, stale, for the list.
            yield* Effect.logWarning("zm automations: a task's record is in an unlisted project", {
              taskId: old.taskId,
              project: found.project,
            });
            return true;
          }
          const moved = { ...old, zmProject: found.project };
          yield* store.db(RecordLinks.writeLink(moved));
          yield* store.db(RecordLinks.clearImportDone(found.project));
          links.set(old.taskId, moved);
          return true;
        });
        const { tasks } = yield* store.inner.list();
        const list = yield* store.listed;
        const report = {
          created: [] as string[],
          linked: [] as string[],
          zmWins: [] as string[],
          localWins: [] as string[],
          conflicts: [] as string[],
          deleted: [] as string[],
          orphans: [] as string[],
          unlinked: [] as string[],
        };

        const link = (
          task: ScheduledTask,
          record: Pick<ZmAutomationRecord, "id" | "rev" | "enabled">,
          row: AutomationStore.MetaRow,
          values: { readonly appliedRev: number; readonly agreedHash: string | null },
        ) =>
          store.db(
            RecordLinks.writeLink({
              ...(links.get(task.id) ?? RecordLinks.newLink(task.id, record.id, project)),
              recordId: record.id,
              zmProject: project,
              listedRev: record.rev,
              appliedRev: values.appliedRev,
              appliedEnabled: record.enabled,
              agreedHash: values.agreedHash,
              hold: holdFor(task, row, record.enabled),
              holdRev: holdFor(task, row, record.enabled) === null ? null : record.rev,
              threadId: task.threadId,
              stale: false,
              failedRev: null,
              failedError: null,
            }),
          );

        const create = Effect.fn("zm.automations.import.create")(function* (
          task: ScheduledTask,
          row: AutomationStore.MetaRow,
        ) {
          const content = store.localContent(task, row, holdFor(task, row, true));
          // A task zm would refuse stays unlinked (and firing) rather than stall every other.
          const refusal = zmRefusal(content);
          if (refusal !== null) {
            yield* Effect.logWarning(
              "zm automations: a task can't be a zm record; it stays unlinked",
              {
                taskId: task.id,
                reason: refusal,
              },
            );
            report.unlinked.push(task.id);
            return;
          }
          const made = yield* Effect.result(
            store.zm(
              store.records.create({
                ...content,
                project,
                home,
                taskId: task.id,
                install,
              }),
            ),
          );
          if (made._tag === "Failure" && refusedAlone(made.failure)) {
            // zm refused this one record (a rule Z3 does not mirror): it stays unlinked alone.
            yield* Effect.logWarning(
              "zm automations: zm refused a task's record; it stays unlinked",
              {
                taskId: task.id,
                reason: zmFailure(made.failure),
              },
            );
            report.unlinked.push(task.id);
            return;
          }
          // Killed after the create last time: the record is there, under this task id.
          const record =
            made._tag === "Success"
              ? made.success
              : made.failure._tag === "ZmAutomationConflict"
                ? yield* store.zm(store.records.list({ project, home })).pipe(
                    Effect.flatMap((again) => {
                      const found = again.automations.find((entry) => entry.task_id === task.id);
                      return found === undefined
                        ? Effect.fail(made.failure)
                        : store.zm(store.records.get(found.id));
                    }),
                  )
                : yield* made.failure;
          yield* link(task, record, row, {
            appliedRev: record.rev,
            agreedHash: agreedHash(content),
          });
          report.created.push(task.id);
        });

        for (const task of tasks) {
          const row = yield* store.db(AutomationStore.readMeta(task.id));
          const existing = links.get(task.id);
          // Another project's task, linked or not, is that project's import.
          if (taskProject(list, task, row.meta, existing ?? null) !== project) continue;
          const envelope =
            existing === undefined ? byTask.get(task.id) : byId.get(existing.recordId);
          if (existing === undefined) {
            if (envelope === undefined) {
              yield* create(task, row);
              continue;
            }
            if (envelope.deleted != null) {
              yield* Effect.logWarning(
                "zm automations: a deleted record holds this task's id; the task stays unlinked",
                { taskId: task.id },
              );
              continue;
            }
            const record = yield* store.zm(store.records.get(envelope.id));
            const local = agreedHash(
              store.localContent(task, row, holdFor(task, row, record.enabled)),
            );
            if (agreedHash(contentOf(record)) === local) {
              yield* link(task, record, row, { appliedRev: record.rev, agreedHash: local });
              report.linked.push(task.id);
            } else {
              // zm wins: applied rev 0, so the projection applies the record over this task.
              yield* link(task, record, row, { appliedRev: 0, agreedHash: null });
              report.zmWins.push(task.id);
            }
            continue;
          }
          if (!existing.stale) continue;
          if (envelope === undefined && (yield* movedElsewhere(existing))) continue;
          if (envelope === undefined) {
            // Purged in zm: made again, as a task never linked.
            yield* store.db(RecordLinks.deleteLink(task.id));
            links.delete(task.id);
            yield* create(task, row);
            continue;
          }
          const recordEnabled = envelope.enabled;
          const local = agreedHash(
            store.localContent(task, row, holdFor(task, row, recordEnabled)),
          );
          const unchanged = existing.agreedHash === local;
          const conflict = () =>
            store
              .db(
                RecordLinks.writeLink({
                  ...existing,
                  zmProject: project,
                  stale: false,
                  hold: "conflict",
                }),
              )
              .pipe(Effect.tap(() => Effect.sync(() => report.conflicts.push(task.id))));
          if (envelope.deleted != null) {
            if (!unchanged) {
              yield* conflict();
              continue;
            }
            yield* store.inner.delete({ id: task.id });
            yield* store.db(RecordLinks.deleteLink(task.id));
            report.deleted.push(task.id);
            continue;
          }
          if (envelope.rev === existing.appliedRev) {
            if (unchanged) {
              yield* link(task, envelope, row, {
                appliedRev: existing.appliedRev,
                agreedHash: local,
              });
              report.linked.push(task.id);
              continue;
            }
            // Local wins: this install linked it, zm has not moved since, local has.
            const record = yield* store.zm(store.records.get(envelope.id));
            const change = recordPatch(
              contentOf(record),
              store.localContent(task, row, holdFor(task, row, record.enabled)),
            );
            const patched =
              change === null
                ? record
                : yield* store.zm(
                    store.records.patch(record.id, { ...change, rev: record.rev, install }),
                  );
            yield* link(task, patched, row, { appliedRev: patched.rev, agreedHash: local });
            report.localWins.push(task.id);
            continue;
          }
          if (unchanged) {
            // zm's edit applies through the projection as usual.
            yield* link(task, envelope, row, {
              appliedRev: existing.appliedRev,
              agreedHash: local,
            });
            report.linked.push(task.id);
            continue;
          }
          // zm already holds this local version (a local-wins push whose link was never
          // written): the two agree, so nothing conflicts.
          const record = yield* store.zm(store.records.get(envelope.id));
          if (agreedHash(contentOf(record)) === local) {
            yield* link(task, record, row, { appliedRev: record.rev, agreedHash: local });
            report.linked.push(task.id);
            continue;
          }
          yield* conflict();
        }

        // Stale links whose task is gone: never rebuilt; a live record waits for a person.
        const present = new Set<string>(tasks.map((task) => task.id));
        for (const stale of links.values()) {
          if (!stale.stale || present.has(stale.taskId)) continue;
          if (taskProject(list, { id: stale.taskId }, null, stale) !== project) continue;
          const envelope = byId.get(stale.recordId);
          if (envelope === undefined && (yield* movedElsewhere(stale))) continue;
          if (envelope === undefined || envelope.deleted != null) {
            yield* store.db(RecordLinks.deleteLink(stale.taskId));
          } else {
            report.orphans.push(stale.taskId);
          }
        }

        yield* store.db(
          RecordLinks.markImportDone(project, DateTime.formatIso(yield* DateTime.now)),
        );
        yield* Effect.logInfo("zm automations: imported this home's tasks into zm", {
          project,
          created: report.created.length,
          linked: report.linked.length,
          zmWins: report.zmWins,
          localWins: report.localWins,
          conflicts: report.conflicts,
          deleted: report.deleted,
          orphans: report.orphans,
          unlinked: report.unlinked,
        });
        return report satisfies ImportReport;
      }),
    )
    .pipe(
      Effect.catch((error) =>
        Effect.logWarning("zm automations: the import stopped; it resumes on the next look", {
          project,
          reason:
            "_tag" in error && error._tag === "ScheduledTaskError"
              ? error.message
              : zmFailure(error),
        }).pipe(Effect.as(null)),
      ),
    );
});

/**
 * A rollback to `z3`, done locally whatever zm says: every link stale and no marker, so the next
 * `zm` start runs the import over them. Returns the links whose record moved past what was
 * applied (zm edits this home will not apply), for the log.
 */
export const rollBack = Effect.fn("zm.automations.rollBack")(function* () {
  const links = yield* RecordLinks.readLinks();
  const hadMarker = yield* RecordLinks.anyImportDone();
  if (links.length === 0 && !hadMarker) return [];
  yield* RecordLinks.rollBackLinks();
  yield* Effect.logWarning(
    "zm automations: Z3_AUTOMATION_STORE is z3 again; zm records are no longer applied here",
    { links: links.length },
  );
  return links;
});

/** Records zm moved past what this home applied, once zm answers after a rollback. */
export const unappliedSince = (
  links: ReadonlyArray<RecordLinks.Link>,
  envelopes: ReadonlyArray<ZmAutomationEnvelope>,
) => {
  const byId = new Map(envelopes.map((envelope) => [envelope.id, envelope]));
  return links.flatMap((link) => {
    const envelope = byId.get(link.recordId);
    return envelope !== undefined && envelope.rev > link.appliedRev
      ? [{ taskId: link.taskId, recordId: link.recordId, rev: envelope.rev }]
      : [];
  });
};
