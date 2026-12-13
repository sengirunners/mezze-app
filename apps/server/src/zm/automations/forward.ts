/**
 * Sends each shared job's waiting run rows and feed patches to its zm record (plan 2.3, S2-D) on
 * its own loop. Only `zm` mode starts it and it sends only while this install holds the home; a
 * `share: off` file unshares once, and zm's 409 sharing-off writes `share: off` into the file.
 */
import type { FeedPost, RunsPost } from "@t3tools/zm-client/deskBlocks";
import { DESK_LIMITS, validateFeedPost, validateRun } from "@t3tools/zm-client/deskBlocks";
import { sharedBlocks } from "@t3tools/zm-client/deskUrl";
import type { ZmAutomationRecords } from "@t3tools/zm-client/automationRecords";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as AutomationStore from "./AutomationStore.ts";
import * as RecordLinks from "./RecordLinks.ts";
import { ZM_CALL_TIMEOUT } from "./HomeClaim.ts";
import { sharedRunRow } from "./sharedRun.ts";

/** At most one runs post and one feed post per job per pass, never on the 15 s settle tick. */
export const FORWARD_EVERY = "1 minute";
/** Patches one feed post may merge, at most; keys never repeat within a post. */
const PATCHES_PER_POST = 20;
/** Matches the store's cap on waiting patches. */
const PENDING_LOOKED_AT = 200;
const RETRY_FIRST_MS = 60_000;
const RETRY_MAX_MS = 30 * 60_000;

export type ForwardRecords = Pick<
  ZmAutomationRecords,
  "get" | "putRuns" | "putFeed" | "share" | "unshare"
>;

export interface ForwardIo {
  /** False while this install does not hold that project's home: nothing of it is sent. */
  readonly mayWrite: (project: string) => Effect.Effect<boolean>;
  readonly install: Effect.Effect<string>;
  readonly records: ForwardRecords;
  /** Writes `share: off` into the job's file, a definition write through zm like any other. */
  readonly turnOff: (taskId: string) => Effect.Effect<void, { readonly message: string }>;
}

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const replaces = (block: unknown) =>
  block === null || (isObject(block) && block["type"] !== "stat" && block["type"] !== "items");

/** Exponential from a minute, capped at half an hour. */
const retryDelayMs = (failures: number) =>
  Math.min(RETRY_FIRST_MS * 2 ** Math.max(0, failures - 1), RETRY_MAX_MS);

type Failure = {
  readonly _tag: string;
  readonly message?: unknown;
  readonly status?: unknown;
  readonly path?: unknown;
};

/** How a failed zm call ends this job's turn (`task`) or the whole pass (`stop`). */
type Refused =
  | { readonly _tag: "conflict" }
  | { readonly _tag: "gone" }
  | { readonly _tag: "rejected"; readonly path: string }
  | { readonly _tag: "task" }
  | { readonly _tag: "slow" }
  | { readonly _tag: "stop" };

const classify = (error: Failure): Refused => {
  if (error._tag === "ZmAutomationConflict") return { _tag: "conflict" };
  if (error._tag === "ZmAutomationNotFound") return { _tag: "gone" };
  if (error._tag === "TimeoutError") return { _tag: "slow" };
  if (error._tag === "ZmAutomationRejected") {
    return { _tag: "rejected", path: typeof error.path === "string" ? error.path : "" };
  }
  if (error._tag === "ZmError" && "reason" in error) {
    const { reason } = error as { readonly reason: unknown };
    if (reason === "timed_out") return { _tag: "slow" };
    if (reason === "not_installed") return { _tag: "stop" };
    // No HTTP answer at all: the daemon's socket is missing or refused.
    if (reason === "command_failed" && error.status === undefined) return { _tag: "stop" };
    // 403: not the home's own daemon. Nothing this install sends would be taken.
    if (error.status === 403) return { _tag: "stop" };
  }
  return { _tag: "task" };
};

export const makeForwarder = Effect.fn("zm.automations.makeForwarder")(function* (io: ForwardIo) {
  const passRetryAt = yield* Ref.make(0);
  /** The job that stopped the last pass: the next pass starts after it, so it starves none. */
  const stoppedAt = yield* Ref.make<string | null>(null);
  /** A share or unshare that failed waits too; a data post's backoff never holds a switch. */
  const switchRetryAt = new Map<string, { readonly at: number; readonly failures: number }>();
  const passFailures = yield* Ref.make(0);

  /**
   * Whether zm answered anything this pass, and the timeouts since its last answer: one slow
   * record is its own job's failure; two in a row with no answer between is zm, and stops it.
   */
  const passState = { answered: false, timeouts: 0 };
  const call = <A, E extends Failure, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.timeout(ZM_CALL_TIMEOUT),
      Effect.result,
      Effect.tap((result) =>
        Effect.sync(() => {
          const refused = result._tag === "Success" ? null : classify(result.failure)._tag;
          if (refused === "slow") {
            passState.timeouts += 1;
          } else if (refused !== "stop") {
            passState.answered = true;
            passState.timeouts = 0;
          }
        }),
      ),
    );
  const judge = (error: Failure): Refused => {
    const refused = classify(error);
    if (refused._tag !== "slow") return refused;
    return passState.timeouts >= 2 ? { _tag: "stop" } : { _tag: "task" };
  };

  /**
   * Why zm answered 409: the record's switch, a tombstone, or neither (the claim, so the pass
   * stops). A read that fails only for this record makes this job wait, not every job.
   */
  const readSwitch = Effect.fn("zm.automations.forward.readSwitch")(function* (recordId: string) {
    const read = yield* call(io.records.get(recordId));
    if (read._tag === "Failure") {
      const refused = judge(read.failure)._tag;
      return refused === "gone"
        ? ("gone" as const)
        : refused === "stop"
          ? ("stop" as const)
          : ("task" as const);
    }
    if (read.success.deleted != null) return "gone" as const;
    if (read.success.sharing?.state === "off") {
      const at = read.success.sharing.at;
      const parsed = at === undefined ? Option.none() : DateTime.make(at);
      return { offAt: Option.isSome(parsed) ? DateTime.formatIso(parsed.value) : null };
    }
    return "stop" as const;
  });
  const why409 = (recordId: string) =>
    readSwitch(recordId).pipe(Effect.map((why) => (typeof why === "string" ? why : "off")));

  const nowParts = Effect.map(DateTime.now, (now) => ({
    ms: DateTime.toEpochMillis(now),
    iso: DateTime.formatIso(now),
  }));

  const backoff = (
    state: AutomationStore.ForwardState,
    ms: number,
  ): AutomationStore.ForwardState => {
    const failures = state.failures + 1;
    return {
      ...state,
      failures,
      retryAt: DateTime.formatIso(DateTime.makeUnsafe(ms + retryDelayMs(failures))),
    };
  };

  /**
   * zm turned sharing off: nothing waiting goes, runs that ended since then stay home, and the
   * file is brought to say so.
   */
  const sharingOffAtZm = Effect.fn("zm.automations.forward.sharingOffAtZm")(function* (
    taskId: string,
    state: AutomationStore.ForwardState,
    offAt: string,
  ) {
    yield* AutomationStore.markZmUnshared(taskId, state, offAt);
    yield* Effect.logInfo("zm automations: zm says sharing is off; this job stops sending", {
      taskId,
    });
    return { ...state, zmSharing: "off" as const };
  });

  /** Rebuilds the newest settled runs' rows for a desk zm holds nothing of yet. */
  const backfill = Effect.fn("zm.automations.forward.backfill")(function* (
    taskId: string,
    at: string,
  ) {
    const runs = yield* AutomationStore.backfillRuns(taskId, DESK_LIMITS.runsPerPost);
    const rows = runs.flatMap((run) => {
      // No judge here: a failure's reason and a report's result are left out, not judged per row.
      const row = sharedRunRow(run, null);
      return row === null ? [] : [{ runId: run.id, rowJson: encodeJson(row) }];
    });
    yield* AutomationStore.queueBackfill({ taskId, rows, at });
  });

  /** The feed zm held when sharing went off, queued as one patch for its return. */
  const requeueFeed = Effect.fn("zm.automations.forward.requeueFeed")(function* (
    taskId: string,
    feedJson: string | null,
    at: string,
  ) {
    if (feedJson === null) return;
    const stored = decodeJson(feedJson);
    if (Option.isNone(stored) || !isObject(stored.value)) return;
    // A patch already waiting is newer than this copy; it goes after it, so its keys stay its.
    const newer = new Set<string>();
    for (const patch of yield* AutomationStore.pendingBlocksOf(taskId, PENDING_LOOKED_AT)) {
      const value = decodeJson(patch.blocksJson);
      if (Option.isSome(value) && isObject(value.value)) {
        for (const key of Object.keys(value.value)) newer.add(key);
      }
    }
    const passes = (candidate: Readonly<Record<string, unknown>>) =>
      validateFeedPost({ install: "home", as_of: at, blocks: candidate }).ok;
    // zm answers a stat with its kept points, which can pass a block's limit: such a stat goes
    // without them, and any block that still does not pass is left out.
    const blocks: Record<string, unknown> = {};
    const left: Array<string> = [];
    for (const [key, block] of Object.entries(stored.value)) {
      if (newer.has(key)) continue;
      const bare =
        isObject(block) && "points" in block && block["type"] === "stat"
          ? Object.fromEntries(Object.entries(block).filter(([field]) => field !== "points"))
          : null;
      if (passes({ ...blocks, [key]: block })) blocks[key] = block;
      else if (bare !== null && passes({ ...blocks, [key]: bare })) blocks[key] = bare;
      else left.push(key);
    }
    if (left.length > 0) {
      yield* Effect.logWarning("zm automations: blocks not re-sent after sharing came back on", {
        taskId,
        keys: left,
      });
    }
    if (Object.keys(blocks).length === 0) return;
    yield* AutomationStore.queueBlocks({
      taskId,
      runId: null,
      blocksJson: encodeJson(blocks),
      at,
    });
  });

  type Step =
    | { readonly _tag: "sent"; readonly state: AutomationStore.ForwardState }
    | { readonly _tag: "held"; readonly state: AutomationStore.ForwardState }
    | { readonly _tag: "stop"; readonly state: AutomationStore.ForwardState };

  /**
   * What one refusal of a runs or feed post does to this job. `drop(path)` drops the one waiting
   * item zm's check names and answers whether it found one; a refusal of the post as a whole
   * keeps everything and waits.
   */
  const onRefusal = Effect.fn("zm.automations.forward.onRefusal")(function* (
    taskId: string,
    recordId: string,
    state: AutomationStore.ForwardState,
    error: Failure,
    ms: number,
    drop: (path: string) => Effect.Effect<boolean, SqlError.SqlError, SqlClient.SqlClient>,
  ) {
    const refused = judge(error);
    if (refused._tag === "stop") return { _tag: "stop", state: backoff(state, ms) } satisfies Step;
    if (refused._tag === "rejected") {
      // zm's check refused what this home's identical check passed (a version apart): that item
      // would be refused again, so it goes rather than hold every later one.
      const dropped = yield* drop(refused.path);
      yield* Effect.logWarning("zm automations: zm refused a shared post", {
        taskId,
        path: refused.path,
        dropped,
        reason: String(error.message ?? ""),
      });
      return { _tag: "held", state: dropped ? state : backoff(state, ms) } satisfies Step;
    }
    if (refused._tag === "conflict") {
      const why = yield* readSwitch(recordId);
      if (typeof why !== "string") {
        const offAt = why.offAt ?? DateTime.formatIso(DateTime.makeUnsafe(ms));
        return { _tag: "held", state: yield* sharingOffAtZm(taskId, state, offAt) } satisfies Step;
      }
      if (why === "stop") return { _tag: "stop", state: backoff(state, ms) } satisfies Step;
    }
    // A record zm no longer has, or another failure: this job waits and tries again later.
    return { _tag: "held", state: backoff(state, ms) } satisfies Step;
  });

  const sendRuns = Effect.fn("zm.automations.forward.sendRuns")(function* (
    taskId: string,
    recordId: string,
    install: string,
    state: AutomationStore.ForwardState,
    ms: number,
  ) {
    const rows = yield* AutomationStore.pendingRunsOf(taskId, DESK_LIMITS.runsPerPost);
    if (rows.length === 0) return { _tag: "sent", state } satisfies Step;
    const posted = rows.flatMap((row) => {
      const value = decodeJson(row.rowJson);
      const checked = Option.isSome(value) ? validateRun(value.value) : null;
      return checked?.ok ? [{ row, run: checked.value }] : [];
    });
    const runs = posted.map((entry) => entry.run);
    // Checked again just before the post: a `share: off` saved since the rows were read drops
    // them, and this post must not carry them.
    if ((yield* AutomationStore.readShare(taskId)) === "off") {
      return { _tag: "held", state } satisfies Step;
    }
    if (runs.length > 0) {
      const post: RunsPost = { install, runs };
      const sent = yield* call(io.records.putRuns(recordId, post));
      if (sent._tag === "Failure") {
        return yield* onRefusal(taskId, recordId, state, sent.failure, ms, (path) => {
          const named = /^\/runs\/(\d+)(?:\/|$)/.exec(path);
          const entry = named === null ? undefined : posted[Number(named[1])];
          return entry === undefined
            ? Effect.succeed(false)
            : AutomationStore.dropSentRuns([entry.row]).pipe(Effect.as(true));
        });
      }
    }
    yield* AutomationStore.dropSentRuns(rows);
    return { _tag: "sent", state } satisfies Step;
  });

  const sendBlocks = Effect.fn("zm.automations.forward.sendBlocks")(function* (
    taskId: string,
    recordId: string,
    install: string,
    state: AutomationStore.ForwardState,
    at: { readonly ms: number; readonly iso: string },
  ) {
    const patches = yield* AutomationStore.pendingBlocksOf(taskId, PATCHES_PER_POST);
    if (patches.length === 0) return { _tag: "sent", state } satisfies Step;
    const keysOf = new Map<number, ReadonlyArray<string>>();
    // Patches merge only while no key repeats, so a stat's points and items each still arrive.
    let blocks: Record<string, unknown> = {};
    const used: Array<number> = [];
    for (const patch of patches) {
      const value = decodeJson(patch.blocksJson);
      if (Option.isNone(value) || !isObject(value.value)) {
        if (used.length > 0) break;
        used.push(patch.seq);
        continue;
      }
      // A patch queued before links were checked loses any link a desk may not show.
      const next = sharedBlocks(value.value).blocks;
      // zm keeps a stat's points and a list's items per post; any other block (or a removal)
      // just replaces, so a later one for the same key stands in for the earlier.
      if (
        Object.keys(next).some(
          (key) => Object.hasOwn(blocks, key) && !(replaces(blocks[key]) && replaces(next[key])),
        )
      ) {
        break;
      }
      const merged = { ...blocks, ...next };
      if (!validateFeedPost({ install, as_of: at.iso, blocks: merged }).ok) {
        if (used.length > 0) break;
        // Alone it does not pass: it never will, so it goes rather than hold the rest.
        used.push(patch.seq);
        yield* Effect.logWarning("zm automations: a feed patch no longer passes; dropped", {
          taskId,
        });
        break;
      }
      blocks = merged;
      used.push(patch.seq);
      keysOf.set(patch.seq, Object.keys(next));
    }
    if (Object.keys(blocks).length === 0) {
      yield* AutomationStore.dropSentBlocks(used);
      return { _tag: "sent", state } satisfies Step;
    }
    if ((yield* AutomationStore.readShare(taskId)) === "off") {
      return { _tag: "held", state } satisfies Step;
    }
    const post: FeedPost = { install, as_of: at.iso, blocks: blocks as FeedPost["blocks"] };
    const sent = yield* call(io.records.putFeed(recordId, post));
    if (sent._tag === "Failure") {
      return yield* onRefusal(taskId, recordId, state, sent.failure, at.ms, (path) => {
        const named = /^\/blocks\/([^/]+)/.exec(path)?.[1];
        const seq =
          named === undefined
            ? undefined
            : // The posted value of a key is the last patch's that carries it.
              used.findLast((candidate) => keysOf.get(candidate)?.includes(named));
        return seq === undefined
          ? Effect.succeed(false)
          : AutomationStore.dropSentBlocks([seq]).pipe(Effect.as(true));
      });
    }
    yield* AutomationStore.dropSentBlocks(used);
    // null: zm took it but its answer did not read; the copy kept for a re-send stays as it was.
    return {
      _tag: "sent",
      state: sent.success === null ? state : { ...state, feedJson: encodeJson(sent.success) },
    } satisfies Step;
  });

  /** One linked job's turn; `stop` ends the pass (zm down, not the home, the claim lost). */
  const forwardJob = Effect.fn("zm.automations.forward.job")(function* (
    link: RecordLinks.Link,
    install: string,
    at: { readonly ms: number; readonly iso: string },
  ) {
    const { taskId, recordId } = link;
    const before = yield* AutomationStore.readForward(taskId);
    const fileShare = yield* AutomationStore.readShare(taskId);
    // A waiting job still acts at once on an off, or on an owner's on after one.
    const switching =
      fileShare === "off" ||
      before.offCount > before.offHandled ||
      (before.zmSharing === "off" && before.fileOff);
    const waiting = switching
      ? (switchRetryAt.get(taskId)?.at ?? 0) > at.ms
      : before.retryAt !== null && Date.parse(before.retryAt) > at.ms;
    if (waiting) return "ok" as const;
    let state = before;
    const settle = (next: AutomationStore.ForwardState) =>
      JSON.stringify(next) === JSON.stringify(before)
        ? Effect.void
        : AutomationStore.writeForward(taskId, next);
    // Each reads `state` when it runs, so what this turn already did is kept.
    const waitThenRetry = () => settle(backoff(state, at.ms)).pipe(Effect.as("ok" as const));
    // The job that met it waits too, so it does not stop every pass ahead of the others.
    const stopPass = () => settle(backoff(state, at.ms)).pipe(Effect.as("stop" as const));
    // A failed share or unshare is tried again on its own clock, not every pass.
    const switchFailed = <A>(next: Effect.Effect<A, SqlError.SqlError, SqlClient.SqlClient>) =>
      Effect.sync(() => {
        const failures = (switchRetryAt.get(taskId)?.failures ?? 0) + 1;
        switchRetryAt.set(taskId, { at: at.ms + retryDelayMs(failures), failures });
      }).pipe(Effect.andThen(next));

    // The file says off, or said it since the last look: zm drops what it holds, once.
    if (fileShare === "off" || state.offCount > state.offHandled) {
      if (state.zmSharing === "on") {
        const askedAt = DateTime.formatIso(yield* DateTime.now);
        const done = yield* call(io.records.unshare(recordId));
        // A tombstone, a record zm no longer has, or one already off holds nothing to drop.
        const refused = done._tag === "Failure" ? judge(done.failure)._tag : null;
        const why = refused === "conflict" ? yield* why409(recordId) : refused;
        if (done._tag === "Success") {
          // zm may have been off since before this unshare: runs since its own off stay home.
          const offAt = done.success === null ? Option.none() : DateTime.make(done.success);
          yield* AutomationStore.markZmOff(
            taskId,
            Option.isSome(offAt) ? DateTime.formatIso(offAt.value) : askedAt,
          );
        }
        if (why === "stop") return yield* switchFailed(stopPass());
        if (why !== null && why !== "gone" && why !== "off") {
          return yield* switchFailed(waitThenRetry());
        }
        switchRetryAt.delete(taskId);
      }
      state = {
        ...state,
        zmSharing: "off",
        fileOff: true,
        offHandled: state.offCount,
        failures: 0,
        retryAt: null,
      };
    }
    if (fileShare === "off") {
      yield* settle(state);
      return "ok" as const;
    }

    if (state.zmSharing === "off") {
      if (!state.fileOff) {
        // zm turned sharing off and the file still says on: the file is made to agree. Until it
        // does, nothing is sent and share is never called.
        const written = yield* Effect.result(io.turnOff(taskId));
        if (written._tag === "Failure") {
          yield* Effect.logWarning("zm automations: could not write share: off into the file", {
            taskId,
            reason: written.failure.message,
          });
          return yield* waitThenRetry();
        }
        yield* settle({ ...state, fileOff: true, failures: 0, retryAt: null });
        return "ok" as const;
      }
      // The file said off and now says on: an owner turned sharing back on.
      const shared = yield* call(io.records.share(recordId, install));
      if (shared._tag === "Failure") {
        const refused = judge(shared.failure);
        if (refused._tag === "stop") return yield* switchFailed(stopPass());
        if (refused._tag === "conflict" && (yield* why409(recordId)) === "stop") {
          return yield* switchFailed(stopPass());
        }
        return yield* switchFailed(waitThenRetry());
      }
      switchRetryAt.delete(taskId);
      yield* AutomationStore.closeZmOffStretch(taskId, DateTime.formatIso(yield* DateTime.now));
      state = { ...state, zmSharing: "on", fileOff: false, backfilled: false };
      yield* requeueFeed(taskId, state.feedJson, at.iso);
    }

    // zm holds nothing of this job yet (its first look, or sharing just came back on).
    if (!state.backfilled) {
      yield* backfill(taskId, at.iso);
      state = { ...state, backfilled: true };
    }
    const runs = yield* sendRuns(taskId, recordId, install, state, at.ms);
    if (runs._tag !== "sent") {
      yield* settle(runs.state);
      return runs._tag === "stop" ? ("stop" as const) : ("ok" as const);
    }
    const feed = yield* sendBlocks(taskId, recordId, install, runs.state, at);
    if (feed._tag !== "sent") {
      yield* settle(feed.state);
      return feed._tag === "stop" ? ("stop" as const) : ("ok" as const);
    }
    yield* settle({ ...feed.state, failures: 0, retryAt: null });
    return "ok" as const;
  });

  /** One pass over every linked job, at most one runs post and one feed post each. */
  const pass = Effect.fn("zm.automations.forward.pass")(function* () {
    const at = yield* nowParts;
    if ((yield* Ref.get(passRetryAt)) > at.ms) return;
    const live = (yield* RecordLinks.readLinks()).filter((link) => !link.stale);
    if (live.length === 0) return;
    const after = yield* Ref.get(stoppedAt);
    const cut = live.findIndex((link) => link.taskId === after) + 1;
    const links = [...live.slice(cut), ...live.slice(0, cut)];
    const install = yield* io.install;
    passState.answered = false;
    passState.timeouts = 0;
    for (const link of links) {
      // The claim can be lost mid-pass; a job never posts after its project's is.
      if (!(yield* io.mayWrite(link.zmProject))) continue;
      const outcome = yield* forwardJob(link, install, at).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("zm automations: could not forward a job", {
            taskId: link.taskId,
            cause,
          }).pipe(Effect.as("ok" as const)),
        ),
      );
      if (outcome === "stop") {
        yield* Ref.set(stoppedAt, link.taskId);
        const failures = passState.answered ? 1 : (yield* Ref.get(passFailures)) + 1;
        yield* Ref.set(passFailures, failures);
        yield* Ref.set(passRetryAt, at.ms + retryDelayMs(failures));
        return;
      }
    }
    if (passState.answered) yield* Ref.set(passFailures, 0);
  });

  return { pass };
});
