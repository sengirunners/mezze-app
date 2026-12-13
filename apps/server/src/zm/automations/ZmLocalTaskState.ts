/**
 * `zm` mode's local task state: Z3's pause, its undo, the DST re-save and a run touch only this
 * machine's task. A pause leaves the record's `enabled` alone and marks the link `hold = auto`;
 * the projection keeps a held task off whatever the record says.
 */
import { ScheduledTaskId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as AutomationStore from "./AutomationStore.ts";
import * as RecordLinks from "./RecordLinks.ts";
import { type LocalTaskState, resaveCurrent } from "./LocalTaskState.ts";
import { type RecordStore, resumeTask } from "./ZmDefinitionStore.ts";

export const localTaskStateOf = (store: RecordStore): LocalTaskState["Service"] => ({
  autoPause: Effect.fn("zm.automations.local.zm.autoPause")(function* (taskId, at) {
    yield* store.lock.withPermits(1)(
      Effect.gen(function* () {
        yield* store.db(AutomationStore.markAutoPaused(taskId, at));
        yield* store.inner.setEnabled({ id: taskId, enabled: false });
        const link = yield* store.db(RecordLinks.readLink(taskId));
        // A resume approved in zm after this rev ends the pause (`resume_rev` past `hold_rev`).
        if (link !== null && link.hold !== "conflict" && link.hold !== "stop") {
          yield* store.db(
            RecordLinks.writeLink({ ...link, hold: "auto", holdRev: link.listedRev }),
          );
        }
      }),
    );
  }),

  resume: (taskId) => resumeTask(store, taskId),

  resaveSchedule: Effect.fn("zm.automations.local.zm.resaveSchedule")(
    function* (task, meta, schedule) {
      yield* store.lock.withPermits(1)(
        resaveCurrent(store.inner, store.db, { task, meta }, schedule),
      );
    },
  ),

  runNow: (taskId) => store.inner.runNow({ id: ScheduledTaskId.make(taskId) }),
});
