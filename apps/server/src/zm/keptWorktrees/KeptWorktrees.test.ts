import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as StorageCleanup from "../../storageCleanup.ts";
import * as KeptWorktrees from "./KeptWorktrees.ts";

const thread = (id: string, worktreePath: string | null, overrides: object = {}) => ({
  id,
  projectId: "project-1",
  worktreePath,
  deletedAt: null,
  activeRunId: null,
  archivedAt: null,
  settledOverride: null as string | null,
  ...overrides,
});

// Cleanup's own rule is covered in storageCleanup.test.ts; here it is a table of answers.
describe("kept worktrees", () => {
  it.effect(
    "a sweep checks every finished thread; an event or a thread's own read checks only that thread",
    () =>
      Effect.gen(function* () {
        const threads = [
          thread("settled-dirty", "/w/dirty", { settledOverride: "settled" }),
          thread("archived-hidden", "/w/hidden", { archivedAt: "2026-01-01T00:00:00.000Z" }),
          thread("settled-clean", "/w/clean", { settledOverride: "settled" }),
          thread("active-dirty", "/w/live"),
          thread("settled-gone", "/w/gone", { settledOverride: "settled" }),
        ];
        const answers = new Map<string, { files: number } | null | "fails">([
          ["/w/dirty", { files: 2 }],
          ["/w/hidden", { files: 0 }],
          ["/w/clean", null],
          ["/w/live", { files: 1 }],
          ["/w/gone", "fails"],
        ]);
        const checked: string[] = [];
        let snapshotReads = 0;
        const events = yield* Queue.unbounded<{ type: string; threadId: string }>();
        const reports = yield* Queue.unbounded<null>();
        // The brick reads its streams on forked fibers; these say a scan has started.
        const scans = yield* Queue.unbounded<void>();
        const lookups = yield* Queue.unbounded<void>();
        const service = yield* KeptWorktrees.make.pipe(
          Effect.provideService(Orchestrator.OrchestratorV2, {
            streamDomainEvents: Stream.fromQueue(events),
          } as unknown as Orchestrator.OrchestratorV2["Service"]),
          Effect.provideService(ProjectionStore.ProjectionStoreV2, {
            getShellSnapshot: () =>
              Queue.offer(scans, undefined).pipe(
                Effect.map(() => {
                  snapshotReads++;
                  return {
                    threads: threads.filter((entry) => entry.archivedAt === null),
                    archivedThreads: threads.filter((entry) => entry.archivedAt !== null),
                  };
                }),
              ),
            getThreadShell: (id: string) =>
              Queue.offer(lookups, undefined).pipe(
                Effect.as(threads.find((entry) => entry.id === id) ?? null),
              ),
          } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
          Effect.provideService(StorageCleanup.StorageCleanup, {
            reports: Stream.make(null).pipe(Stream.concat(Stream.fromQueue(reports))),
            zmLocalChanges: (cwd: string) =>
              Effect.suspend(() => {
                checked.push(cwd);
                const answer = answers.get(cwd);
                return answer === "fails" ? Effect.fail("no such folder") : Effect.succeed(answer);
              }),
          } as unknown as StorageCleanup.StorageCleanup["Service"]),
        );
        const event = (type: string, threadId: string) =>
          Queue.offer(events, { type, threadId }).pipe(
            Effect.andThen(Queue.take(lookups)),
            Effect.andThen(service.drain),
          );

        yield* Queue.take(scans);
        yield* service.drain;
        expect(snapshotReads).toBe(1);
        expect(checked.toSorted()).toEqual(["/w/clean", "/w/dirty", "/w/gone", "/w/hidden"]);
        expect(yield* service.current()).toEqual({
          threads: [
            { threadId: "settled-dirty", files: 2 },
            { threadId: "archived-hidden", files: 0 },
          ],
        });

        // Settling one thread checks that thread alone.
        checked.length = 0;
        answers.set("/w/clean", { files: 1 });
        yield* event("thread.settled", "settled-clean");
        expect(snapshotReads).toBe(1);
        expect(checked).toEqual(["/w/clean"]);
        expect((yield* service.current()).threads).toContainEqual({
          threadId: "settled-clean",
          files: 1,
        });

        // Unsettling drops the thread without asking cleanup; an unwatched event checks nothing.
        yield* Queue.offer(events, { type: "thread.visited", threadId: "settled-dirty" });
        threads[2]!.settledOverride = null;
        yield* event("thread.unsettled", "settled-clean");
        expect(checked).toEqual(["/w/clean"]);
        expect((yield* service.current()).threads.map((entry) => entry.threadId)).toEqual([
          "settled-dirty",
          "archived-hidden",
        ]);

        // The open thread's read clears its line once its files are committed or discarded.
        answers.set("/w/dirty", null);
        expect(yield* service.current("settled-dirty")).toEqual({
          threads: [{ threadId: "archived-hidden", files: 0 }],
        });
        expect(snapshotReads).toBe(1);

        // The next sweep checks them all again.
        answers.set("/w/hidden", null);
        yield* Queue.offer(reports, null);
        yield* Queue.take(scans);
        yield* service.drain;
        expect(snapshotReads).toBe(2);
        expect((yield* service.current()).threads).toEqual([]);
      }),
  );
});
