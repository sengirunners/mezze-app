/**
 * Settled or archived threads whose worktree storage cleanup keeps for local changes (zm-xbqs.3),
 * decided by cleanup's own rule (`StorageCleanup.zmLocalChanges`), never by report text. A settle,
 * archive, their reverses, a delete or a thread's own read rescans that thread; every cleanup
 * sweep rescans them all.
 */
import { type OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import type { ZmKeptWorktrees } from "@t3tools/zm-client/keptWorktrees";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../../serverActivation.ts";
import * as StorageCleanup from "../../storageCleanup.ts";

const WATCHED_EVENTS: ReadonlySet<string> = new Set([
  "thread.settled",
  "thread.unsettled",
  "thread.archived",
  "thread.unarchived",
  "thread.deleted",
]);

type Shell = OrchestrationV2ThreadShell;

const isFinished = (thread: Shell): thread is Shell & { readonly worktreePath: string } =>
  thread.worktreePath !== null &&
  thread.deletedAt === null &&
  thread.activeRunId === null &&
  (thread.archivedAt !== null || thread.settledOverride === "settled");

export class KeptWorktrees extends Context.Service<
  KeptWorktrees,
  {
    /** The last scan; with a thread, that thread is checked again first. */
    readonly current: (threadId?: string) => Effect.Effect<ZmKeptWorktrees>;
    readonly drain: Effect.Effect<void>;
  }
>()("t3/zm/keptWorktrees/KeptWorktrees") {}

export const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const storageCleanup = yield* StorageCleanup.StorageCleanup;

  const kept = yield* Ref.make<ReadonlyMap<string, number>>(new Map());

  // A missing folder, a non-repository and a failed check all mean there is nothing to show.
  const keptFiles = (thread: Shell & { readonly worktreePath: string }) =>
    storageCleanup.zmLocalChanges(thread.worktreePath, thread.projectId).pipe(
      Effect.map((changes) => changes?.files ?? null),
      Effect.orElseSucceed(() => null),
    );

  const scanAll = Effect.gen(function* () {
    const snapshot = yield* projections.getShellSnapshot().pipe(NodeSqliteClient.readOnly);
    const finished = [...snapshot.threads, ...snapshot.archivedThreads].filter(isFinished);
    const byPath = new Map(finished.map((thread) => [thread.worktreePath, thread]));
    const files = new Map(
      yield* Effect.forEach(
        byPath.values(),
        (thread) => keptFiles(thread).pipe(Effect.map((n) => [thread.worktreePath, n] as const)),
        { concurrency: 4 },
      ),
    );
    yield* Ref.set(
      kept,
      new Map(
        finished.flatMap((thread) => {
          const n = files.get(thread.worktreePath) ?? null;
          return n === null ? [] : [[thread.id, n] as const];
        }),
      ),
    );
  }).pipe(Effect.catchCause((cause) => Effect.logWarning("Kept worktree scan failed", { cause })));

  const scanThread = Effect.fn("ZmKeptWorktrees.scanThread")(
    function* (threadId: string) {
      const thread = yield* projections
        .getThreadShell(ThreadId.make(threadId))
        .pipe(NodeSqliteClient.readOnly);
      const files = thread !== null && isFinished(thread) ? yield* keptFiles(thread) : null;
      yield* Ref.update(kept, (current) => {
        const next = new Map(current);
        if (files === null) next.delete(threadId);
        else next.set(threadId, files);
        return next;
      });
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Kept worktree thread scan failed", { threadId, cause }),
        ),
      ),
  );

  const allQueued = yield* Ref.make(false);
  const worker = yield* makeDrainableWorker((threadId: string | null) =>
    threadId === null
      ? Ref.set(allQueued, false).pipe(Effect.andThen(scanAll))
      : scanThread(threadId),
  );
  const requestAll = Ref.getAndSet(allQueued, true).pipe(
    Effect.flatMap((already) => (already ? Effect.void : worker.enqueue(null))),
  );

  yield* forkParked(
    Stream.runForEach(engine.streamDomainEvents, (event) =>
      WATCHED_EVENTS.has(event.type) ? worker.enqueue(event.threadId) : Effect.void,
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Kept worktree event stream failed", { cause }),
      ),
    ),
  );
  // The first report the stream replays is also the startup scan.
  yield* forkParked(Stream.runForEach(storageCleanup.reports, () => requestAll));

  const read = Ref.get(kept).pipe(
    Effect.map((current) => ({
      threads: [...current].map(([threadId, files]) => ({ threadId, files })),
    })),
  );
  return KeptWorktrees.of({
    current: Effect.fn("ZmKeptWorktrees.current")(function* (threadId?: string) {
      if (threadId !== undefined) yield* scanThread(threadId);
      return yield* read;
    }),
    drain: worker.drain,
  });
});

export const layer = Layer.effect(KeptWorktrees, make);
