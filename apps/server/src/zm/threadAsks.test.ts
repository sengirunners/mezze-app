import { assert, describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { askArgs, forMe, forOwners, make, threadOrigin, type ThreadAsk } from "./threadAsks.ts";

const base: ThreadAsk = {
  topic: "decision-1",
  question: "Keep the old export?",
  title: "Keep the old export?",
  context: "Finance pulls it monthly.",
  choices: ["Keep | simple | stale", "Drop"],
  recommend: "a",
  why: "Nothing replaces it yet.",
};

const valueOf = (args: ReadonlyArray<string>, flag: string) => args[args.indexOf(flag) + 1];

describe("askArgs", () => {
  it.each([
    ["owner", { owner: "bea" }, "--owner", "bea"],
    // zm resolves `me` only on --to; --owner looks it up as a name and refuses it.
    ["Mezze's own card for whoever started the thread", forMe(base), "--to", "me"],
    ["an owner-only closing card for every owner", forOwners(base), "--to", "owners"],
    [
      "background",
      { background: "Tried the export twice." },
      "--background",
      "Tried the export twice.",
    ],
    ["searched", { searched: "Read billing/export.ts." }, "--searched", "Read billing/export.ts."],
    ["thread title", { threadTitle: "Fix the export" }, "--thread-title", "Fix the export"],
    [
      "pull request",
      { prUrl: "https://github.com/a/b/pull/7" },
      "--pr-url",
      "https://github.com/a/b/pull/7",
    ],
  ] as const)("passes %s through", (_name, extra, flag, value) => {
    expect(valueOf(askArgs({ ...base, ...extra }, undefined, 2), flag)).toBe(value);
  });

  it("sends no --owner, --background or --searched the agent did not fill", () => {
    const args = askArgs(base, undefined, 2);
    expect(args).not.toContain("--owner");
    expect(args).not.toContain("--background");
    expect(args).not.toContain("--searched");
    expect(args).not.toContain("--thread-title");
    expect(args).not.toContain("--pr-url");
    expect(args.at(-1)).toBe("Keep the old export?");
  });
});

describe("threadOrigin", () => {
  const link = (url: string, linkedAt: string, source = "agent") =>
    ({ url, linkedAt, source, snapshot: null }) as never;

  it("sends the title as one line and the newest linked pull request", () => {
    expect(
      threadOrigin({
        title: "  Fix the\n export  ",
        pullRequests: [
          link("https://github.com/a/b/pull/1", "2026-11-01T00:00:00Z"),
          link("https://github.com/a/b/pull/2", "2026-11-02T00:00:00Z"),
          link("https://github.com/a/b/pull/3", "2026-11-03T00:00:00Z", "stack-dismissed"),
        ],
      }),
    ).toEqual({ threadTitle: "Fix the export", prUrl: "https://github.com/a/b/pull/2" });
  });

  it("takes the pull request linked last that has a URL's shape, then the linked one", () => {
    expect(
      threadOrigin({
        pullRequests: [
          link("https://github.com/a/b/pull/1", "2026-11-01T00:00:00Z"),
          link("https://user:pw@github.com/a/b/pull/2", "2026-11-02T00:00:00Z"),
        ],
        linkedPullRequest: { url: "https://github.com/a/b/pull/5" },
      }),
    ).toEqual({ prUrl: "https://github.com/a/b/pull/1" });
    expect(
      threadOrigin({
        pullRequests: [],
        linkedPullRequest: { url: "https://github.com/a/b/pull/5" },
      }),
    ).toEqual({ prUrl: "https://github.com/a/b/pull/5" });
  });

  it("falls back to the linked pull request and drops a URL zm would refuse", () => {
    expect(
      threadOrigin({ title: "T", linkedPullRequest: { url: "https://github.com/a/b/pull/9" } }),
    ).toEqual({ threadTitle: "T", prUrl: "https://github.com/a/b/pull/9" });
    expect(threadOrigin({ title: "T", linkedPullRequest: { url: "https://x.test/a/b" } })).toEqual({
      threadTitle: "T",
    });
  });
});

describe("newAsk", () => {
  const FOLDER = "/work/thread-1";
  const ASKED = { id: "01ASK", status: "open", created: "2026-11-17T08:00:00Z", topic: base.topic };

  // A zm whose `ask new` answers only once the card judge is released; `ask ls` lists `held`.
  const world = (held: ReadonlyArray<typeof ASKED>) =>
    Effect.gen(function* () {
      const filing = yield* Deferred.make<void>();
      const judged = yield* Deferred.make<void>();
      const calls: Array<{ readonly args: ReadonlyArray<string>; readonly cwd?: string }> = [];
      const spawner = ChildProcessSpawner.make((command) => {
        const { args, options } = command as unknown as {
          readonly args: ReadonlyArray<string>;
          readonly options: { readonly cwd?: string };
        };
        calls.push({ args, ...(options.cwd ? { cwd: options.cwd } : {}) });
        const files = args.includes("new");
        return Deferred.succeed(filing, undefined).pipe(
          Effect.when(Effect.succeed(files)),
          Effect.as(
            ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(1),
              exitCode: (files ? Deferred.await(judged) : Effect.void).pipe(
                Effect.as(ChildProcessSpawner.ExitCode(0)),
              ),
              exitStatus: (files ? Deferred.await(judged) : Effect.void).pipe(
                Effect.as({ _tag: "Exited" as const, code: ChildProcessSpawner.ExitCode(0) }),
              ),
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout: Stream.make(new TextEncoder().encode(JSON.stringify(files ? ASKED : held))),
              stderr: Stream.empty,
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            }),
          ),
        );
      });
      const { newAsk } = yield* make().pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Layer.mock(Orchestrator.OrchestratorV2)({
              getThreadRecords: () =>
                Effect.succeed({
                  thread: { activeProviderThreadId: null, worktreePath: FOLDER, title: "T" },
                  providerThreads: [],
                } as never),
            }),
            Layer.mock(ProjectStore.ProjectStoreV2)({}),
          ),
        ),
      );
      const asking = yield* newAsk({ threadId: "thread-1", ask: base, priority: 2 }).pipe(
        Effect.forkChild,
      );
      yield* Deferred.await(filing);
      return { asking, judged, calls };
    });

  it.effect("waits out zm's card judge, which may take 40 s, before giving up", () =>
    Effect.gen(function* () {
      const { asking, judged } = yield* world([]);
      yield* TestClock.adjust("70 seconds");
      assert.isUndefined(asking.pollUnsafe());
      yield* Deferred.succeed(judged, undefined);
      assert.strictEqual((yield* Fiber.join(asking)).id, ASKED.id);
    }),
  );

  it.effect("fails closed on a timed-out filing even when zm lists its topic", () =>
    Effect.gen(function* () {
      const stored = yield* world([ASKED]);
      yield* TestClock.adjust("2 minutes");
      const error = yield* Fiber.join(stored.asking).pipe(Effect.flip);
      assert.strictEqual(error.message, "zm ask did not answer within 2m.");
      assert.deepStrictEqual(
        stored.calls.map(({ args }) => args.slice(0, 3)),
        [["--json", "ask", "new"]],
      );
    }),
  );
});

describe("findAsk", () => {
  // A zm whose every command exits `code`, printing `stdout`.
  const findWith = (code: number, stdout: string) =>
    Effect.gen(function* () {
      const spawner = ChildProcessSpawner.make(() =>
        Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(code)),
            exitStatus: Effect.succeed({
              _tag: "Exited" as const,
              code: ChildProcessSpawner.ExitCode(code),
            }),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.make(new TextEncoder().encode(stdout)),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        ),
      );
      const { findAsk } = yield* make().pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Layer.mock(Orchestrator.OrchestratorV2)({
              getThreadRecords: () =>
                Effect.succeed({
                  thread: { activeProviderThreadId: null, worktreePath: "/w", title: "T" },
                  providerThreads: [],
                } as never),
            }),
            Layer.mock(ProjectStore.ProjectStoreV2)({}),
          ),
        ),
      );
      return yield* findAsk("thread-1", "01ASK").pipe(Effect.result);
    });

  // A link is dropped on undefined, so only zm saying "gone" may give it; unreachable fails.
  it.effect("is undefined only when zm has or shows no such ask", () =>
    Effect.gen(function* () {
      for (const code of ["not_found", "forbidden"]) {
        const gone = yield* findWith(1, JSON.stringify({ error: { code, message: "no" } }));
        assert.deepStrictEqual(gone, Result.succeed(undefined));
      }
      const ask = { id: "01ASK", status: "answered", created: "2026-11-17T08:00:00Z" };
      const found = yield* findWith(0, JSON.stringify(ask));
      assert.strictEqual(found._tag === "Success" ? found.success?.id : undefined, "01ASK");
      const down = yield* findWith(1, "");
      assert.strictEqual(down._tag, "Failure");
    }),
  );
});

describe("the work and project a thread's card files in", () => {
  const NATIVE = "0fb1582c-9ca1-470e-8fca-c9d1ef8a547c";
  const ZM_PROJECT = "01M6D9WF48WX5S477W91QXDY44";
  const NO_PROJECT = {
    steps: [
      { rule: "cwd-remote", input: "github.com/acme/app", result: "no project lists this remote" },
    ],
  };

  // A zm that answers each command by its leading words; one not listed exits 1.
  const zmWith = (answers: Record<string, { readonly code?: number; readonly out: unknown }>) =>
    Effect.gen(function* () {
      const calls: Array<ReadonlyArray<string>> = [];
      const spawner = ChildProcessSpawner.make((command) => {
        const { args } = command as unknown as { readonly args: ReadonlyArray<string> };
        calls.push(args);
        const words = args.filter((arg) => !arg.startsWith("-")).join(" ");
        const key = Object.keys(answers).find((prefix) => words.startsWith(prefix));
        const answer = key === undefined ? { code: 1, out: "" } : answers[key]!;
        return Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(answer.code ?? 0)),
            exitStatus: Effect.succeed({
              _tag: "Exited" as const,
              code: ChildProcessSpawner.ExitCode(answer.code ?? 0),
            }),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.make(
              new TextEncoder().encode(
                typeof answer.out === "string" ? answer.out : JSON.stringify(answer.out),
              ),
            ),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        );
      });
      const asks = yield* make().pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Layer.mock(Orchestrator.OrchestratorV2)({
              getThreadRecords: () =>
                Effect.succeed({
                  thread: { activeProviderThreadId: "pt-1", worktreePath: "/w", title: "T" },
                  providerThreads: [{ id: "pt-1", nativeThreadRef: { nativeId: NATIVE } }],
                } as never),
            }),
            Layer.mock(ProjectStore.ProjectStoreV2)({}),
          ),
        ),
      );
      return { ...asks, calls };
    });

  it.effect(
    "is the item the thread's session claimed, with its project, once its lease lapsed",
    () =>
      Effect.gen(function* () {
        const { workOf } = yield* zmWith({
          inflight: { out: [] },
          "session show": { out: { runtime_id: NATIVE, work: "bd:zm-eakh.56.5" } },
          "work show": { out: { id: "bd:zm-eakh.56.5", title: "Proof", project: ZM_PROJECT } },
        });
        assert.deepStrictEqual(yield* workOf("thread-1"), {
          id: "bd:zm-eakh.56.5",
          project: ZM_PROJECT,
        });

        // Another runtime's session with the same short id is not this thread's.
        const other = yield* zmWith({
          inflight: { out: [] },
          "session show": { out: { runtime_id: "0fb1582c-other", work: "bd:zm-eakh.56.5" } },
        });
        assert.isUndefined(yield* other.workOf("thread-1"));

        // A closed item the session claimed for an earlier task is not this turn's.
        const done = yield* zmWith({
          inflight: { out: [] },
          "session show": { out: { runtime_id: NATIVE, work: "bd:zm-old" } },
          "work show": {
            out: { id: "bd:zm-old", title: "Old", status: "closed", project: ZM_PROJECT },
          },
        });
        assert.isUndefined(yield* done.workOf("thread-1"));
      }),
  );

  it.effect("files a new item in the folder's project by id, or refuses for good with none", () =>
    Effect.gen(function* () {
      const mapped = yield* zmWith({
        "project why": { out: { project: { id: ZM_PROJECT, slug: "zm" }, steps: [] } },
        "work new": { out: { id: "local:1", title: "Q" } },
      });
      assert.deepStrictEqual(
        yield* mapped.newWork({ threadId: "thread-1", title: "Q", body: "B" }),
        {
          id: "local:1",
          project: ZM_PROJECT,
        },
      );
      assert.include(mapped.calls.at(-1) ?? [], `--project=${ZM_PROJECT}`);

      const unmapped = yield* zmWith({ "project why": { code: 2, out: NO_PROJECT } });
      const error = yield* unmapped
        .newWork({ threadId: "thread-1", title: "Q", body: "B" })
        .pipe(Effect.flip);
      assert.strictEqual(error.reason, "no_project");
      assert.include(error.message, "github.com/acme/app");
      assert.isFalse(unmapped.calls.some((args) => args.includes("new")));
    }),
  );
});
