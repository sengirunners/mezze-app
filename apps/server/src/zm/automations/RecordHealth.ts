/**
 * Each linked task's health on its record, with the install id: after each apply, on a change of
 * state, apply_error, secret, hook_changed or applied_rev, every 15 minutes, and last for a
 * tombstone. Never per run, never a run's text. A `409` (claim lost) claims again, stopping firing.
 */
import type { ScheduledTask } from "@t3tools/contracts";
import type {
  ZmAutomationConflict,
  ZmAutomationHealth,
  ZmAutomationNotFound,
} from "@t3tools/zm-client/automationRecords";
import type { ZmError } from "@t3tools/zm-client/schema";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";

import * as AutomationStore from "./AutomationStore.ts";
import * as RecordLinks from "./RecordLinks.ts";
import { ZM_CALL_TIMEOUT } from "./HomeClaim.ts";
import { type RecordStore, SECRET_MISSING } from "./ZmDefinitionStore.ts";

const HEARTBEAT_EVERY = Duration.minutes(15);
/** How often the posted keys are compared with the tasks: a change goes out within this. */
const CHECK_EVERY = Duration.seconds(15);
const STREAK_WINDOW = 20;
const APPLY_ERROR_MAX_BYTES = 300;

export type PostHealth = (
  id: string,
  health: ZmAutomationHealth,
) => Effect.Effect<void, ZmAutomationConflict | ZmAutomationNotFound | ZmError>;

export interface RecordHealthState {
  /** When zm last took a post. */
  readonly lastPostAt: string | null;
  readonly lastError: string | null;
  /** When zm last answered `409` (the claim was lost), and the install claimed again. */
  readonly claimLostAt: string | null;
}

const encoder = new TextEncoder();

/** At most `max` bytes of UTF-8, cut on a character. */
const clipBytes = (text: string, max: number) => {
  if (encoder.encode(text).length <= max) return text;
  let out = "";
  let bytes = 0;
  for (const char of text) {
    const size = encoder.encode(char).length;
    if (bytes + size > max) break;
    out += char;
    bytes += size;
  }
  return out;
};

const secretOf = (
  link: RecordLinks.Link,
  task: ScheduledTask | undefined,
): ZmAutomationHealth["secret"] => {
  if (task === undefined) return link.failedError === SECRET_MISSING ? "missing" : undefined;
  if (task.schedule.type !== "webhook") return undefined;
  if (task.schedule.signature === null) return "none";
  return task.webhook?.hasSecret === true ? "set" : "missing";
};

/**
 * One task's summary. It reads the task's run times and status word, never `lastRunError` or a
 * run's text; `apply_error` is why a record could not be applied here, not a run's error.
 */
const healthOf = (input: {
  readonly install: string;
  readonly link: RecordLinks.Link;
  readonly task: ScheduledTask | undefined;
  readonly meta: AutomationStore.MetaRow;
  /** The task's newest runs, newest first. */
  readonly runs: ReadonlyArray<AutomationStore.StoredRun>;
  readonly hookChanged: boolean;
  readonly asOf: string;
}): ZmAutomationHealth => {
  const { link, task, meta, runs } = input;
  const streak = task === undefined ? 0 : AutomationStore.failureStreak(runs, meta.healthResetAt);
  const state: ZmAutomationHealth["state"] =
    link.hold === "conflict"
      ? "conflict"
      : task === undefined || link.failedRev !== null
        ? "unapplied"
        : AutomationStore.healthOf({
            enabled: task.enabled,
            failureStreak: streak,
            offline: AutomationStore.failingOffline(runs, meta.healthResetAt),
          });
  const secret = secretOf(link, task);
  return {
    install: input.install,
    state,
    applied_rev: link.appliedRev,
    ...(link.failedError === null || link.failedError === ""
      ? {}
      : { apply_error: clipBytes(link.failedError, APPLY_ERROR_MAX_BYTES) }),
    ...(streak > 0 ? { failure_streak: streak } : {}),
    ...(secret === undefined ? {} : { secret }),
    ...(input.hookChanged ? { hook_changed: true } : {}),
    ...(task?.lastRunAt == null
      ? {}
      : { last_run_at: task.lastRunAt, last_run_status: task.lastRunStatus }),
    ...(task?.nextRunAt == null ? {} : { next_run_at: task.nextRunAt }),
    as_of: input.asOf,
  };
};

/** What a change post is for: the listed keys, and `applied_rev` (an apply). */
const changeKey = (health: ZmAutomationHealth) =>
  JSON.stringify([
    health.state,
    health.apply_error ?? null,
    health.secret ?? null,
    health.hook_changed === true,
    health.applied_rev,
  ]);

type Sent = "ok" | "failed" | "lost";

export const makeRecordHealth = Effect.fn("zm.automations.recordHealth.make")(function* (
  store: RecordStore,
  post: PostHealth,
) {
  const state = yield* Ref.make<RecordHealthState>({
    lastPostAt: null,
    lastError: null,
    claimLostAt: null,
  });
  /** Each record's last posted change key. */
  const posted = new Map<string, string>();
  /** Each record's webhook path as last seen, and whether it moved (a rebuilt row's new URL). */
  const hooks = new Map<string, { readonly path: string; readonly changed: boolean }>();
  const lastBeat = yield* Ref.make<number | null>(null);

  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  /** Whether the record's public URL moved since this server first saw it. Sticky. */
  const hookChanged = (recordId: string, task: ScheduledTask | undefined) => {
    const path = task?.webhook?.path;
    const before = hooks.get(recordId);
    if (path === undefined) return before?.changed ?? false;
    const changed = (before?.changed ?? false) || (before !== undefined && before.path !== path);
    hooks.set(recordId, { path, changed });
    return changed;
  };

  const send = Effect.fn("zm.automations.recordHealth.send")(function* (
    link: Pick<RecordLinks.Link, "recordId" | "zmProject">,
    health: ZmAutomationHealth,
  ) {
    const { recordId } = link;
    const answer = yield* Effect.result(
      post(recordId, health).pipe(Effect.timeout(ZM_CALL_TIMEOUT)),
    );
    if (answer._tag === "Success") {
      posted.set(recordId, changeKey(health));
      yield* Ref.update(state, (s) => ({ ...s, lastPostAt: health.as_of, lastError: null }));
      return "ok" as Sent;
    }
    const failure = answer.failure;
    if (failure._tag === "ZmAutomationConflict") {
      // The claim moved on: claim again now, so a refused install stops firing within this post.
      yield* Ref.update(state, (s) => ({ ...s, claimLostAt: health.as_of, lastError: null }));
      yield* Effect.logWarning(
        "zm automations: zm says this install lost the home; claiming again",
        {
          recordId,
          project: link.zmProject,
          why: failure.message,
        },
      );
      yield* store.claim.claim(link.zmProject);
      return "lost" as Sent;
    }
    const reason = String(failure.message);
    yield* Ref.update(state, (s) => ({ ...s, lastError: reason }));
    yield* Effect.logInfo("zm automations: a health post did not go through", { recordId, reason });
    return "failed" as Sent;
  });

  /** The install id, or null when this install may not post (it does not hold that home). */
  const holder = Effect.fn("zm.automations.recordHealth.holder")(function* (project: string) {
    if (store.settings.mode !== "zm") return null;
    if (!(yield* store.claim.mayWrite(project))) return null;
    const install = (yield* store.claim.install).id;
    return install === "" ? null : install;
  });

  /** Every linked task: all of them on a heartbeat, else those whose change key moved. */
  const round = Effect.fn("zm.automations.recordHealth.round")(function* (heartbeat: boolean) {
    if (store.settings.mode !== "zm") return;
    const links = (yield* store.db(RecordLinks.readLinks())).filter((link) => !link.stale);
    if (links.length === 0) return;
    const { tasks } = yield* store.inner.list();
    const byTask = new Map(tasks.map((task) => [task.id as string, task]));
    const metas = yield* store.db(AutomationStore.readAllMeta());
    const runs = yield* store.db(AutomationStore.recentRuns(STREAK_WINDOW));
    const asOf = yield* nowIso;
    // Asked once per project a round; a project whose claim zm says moved posts no more.
    const holders = new Map<string, string | null>();
    for (const link of links) {
      if (!holders.has(link.zmProject)) {
        holders.set(link.zmProject, yield* holder(link.zmProject));
      }
      const install = holders.get(link.zmProject) ?? null;
      if (install === null) continue;
      const task = byTask.get(link.taskId);
      const health = healthOf({
        install,
        link,
        task,
        meta: metas.get(link.taskId) ?? AutomationStore.EMPTY_META_ROW,
        runs: runs.get(link.taskId) ?? [],
        hookChanged: hookChanged(link.recordId, task),
        asOf,
      });
      if (!heartbeat && posted.get(link.recordId) === changeKey(health)) continue;
      if ((yield* send(link, health)) === "lost") holders.set(link.zmProject, null);
    }
  });

  const quietly =
    <E>(what: string) =>
    (effect: Effect.Effect<void, E>) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(`zm automations: ${what} failed`, { cause: String(cause) }),
        ),
      );

  /** Right after an apply (applied or refused): the task's health, whatever changed. */
  const afterApply = Effect.fn("zm.automations.recordHealth.afterApply")(function* (
    taskId: string,
  ) {
    const link = yield* store.db(RecordLinks.readLink(taskId));
    if (link === null || link.stale) return;
    const install = yield* holder(link.zmProject);
    if (install === null) return;
    const { tasks } = yield* store.inner.list();
    const task = tasks.find((candidate) => candidate.id === taskId);
    const health = healthOf({
      install,
      link,
      task,
      meta: yield* store.db(AutomationStore.readMeta(taskId)),
      runs: yield* store.db(AutomationStore.listRuns(taskId, STREAK_WINDOW)),
      hookChanged: hookChanged(link.recordId, task),
      asOf: yield* nowIso,
    });
    yield* send(link, health);
  }, quietly("a health post after an apply"));

  /**
   * A tombstone's last post, once its task is gone and before its link row goes: the delete is
   * applied at the tombstone's rev, so zm may count down to dropping it.
   */
  const tombstone = Effect.fn("zm.automations.recordHealth.tombstone")(function* (
    link: RecordLinks.Link,
    rev: number,
  ) {
    const install = yield* holder(link.zmProject);
    if (install === null) return;
    yield* send(link, {
      install,
      state: "paused",
      applied_rev: rev,
      as_of: yield* nowIso,
    });
    posted.delete(link.recordId);
    hooks.delete(link.recordId);
  }, quietly("a tombstone's last health post"));

  /** One check: a heartbeat when 15 minutes have passed since the last, else changes only. */
  const tick = Effect.gen(function* () {
    const at = DateTime.toEpochMillis(yield* DateTime.now);
    const last = yield* Ref.get(lastBeat);
    const beat = last === null || at - last >= Duration.toMillis(HEARTBEAT_EVERY);
    if (beat) yield* Ref.set(lastBeat, at);
    yield* round(beat);
  }).pipe(quietly("a health check"), Effect.withSpan("zm.automations.recordHealth.tick"));

  return {
    afterApply,
    tombstone,
    tick,
    loop: tick.pipe(Effect.repeat(Schedule.spaced(CHECK_EVERY)), Effect.asVoid),
    state: Ref.get(state),
  };
});

export type RecordHealth = Effect.Success<ReturnType<typeof makeRecordHealth>>;
