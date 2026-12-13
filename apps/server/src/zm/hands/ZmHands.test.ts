import type { ThreadId } from "@t3tools/contracts";
import { ProviderInstanceId } from "@t3tools/contracts";
import { type ZmAsk, ZmError } from "@t3tools/zm-client/schema";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the test hashes a brief as zm does.
import * as NodeCrypto from "node:crypto";

import type { ThreadLaunchInput } from "../../orchestration-v2/ThreadLaunchService.ts";
import { type HandDeps, makeHandStarter } from "./ZmHands.ts";

const brief = "1. Update zm.\n2. Turn on auto-update.";
const sha = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

const approved = (extra: Partial<ZmAsk> = {}): ZmAsk => ({
  id: "01HAND",
  status: "approved",
  created: "2026-11-17T00:00:00Z",
  project: "01PROJ",
  receipt_key: "zm:a1",
  asked_by: "dev-04/bb6e",
  owner: "ana",
  subject: { work: "bd:zm-1" },
  card: {
    question: "Fix zm updates on your Mac?",
    title: "Fix zm updates",
    choices: [
      { key: "a", label: "Fix it now" },
      { key: "b", label: "Leave it" },
    ],
    action: { kind: "hand", on: "a", agent: "claude", brief, brief_sha256: sha(brief) },
  },
  decision: { decision: "a", time: "2026-11-17T01:00:00Z", approver: "key-ana-mac" },
  ...extra,
});

function harness(ask: ZmAsk, options: { readonly failLaunches?: number } = {}) {
  const threads = new Map<string, "live" | "deleted">();
  let attempts = 0;
  const launches: Array<ThreadLaunchInput> = [];
  const comments: Array<string> = [];
  let failures = options.failLaunches ?? 0;
  const deps: HandDeps = {
    showAsk: () => Effect.succeed(ask),
    // The "rogue" project's authority has its own receipt key, not the ask's.
    keyNameAt: (project, receiptKey) =>
      Effect.succeed(project !== "rogue" && receiptKey === "zm:a1" ? "key-ana-mac" : undefined),
    thread: (threadId: ThreadId) => Effect.sync(() => threads.get(threadId) ?? "none"),
    attempt: Effect.sync(() => String((attempts += 1))),
    launch: (input) =>
      Effect.gen(function* () {
        launches.push(input);
        // Gives a concurrent start the chance to interleave if nothing serialized them.
        yield* Effect.yieldNow;
        if (failures > 0) {
          failures -= 1;
          return yield* new ZmError({ reason: "command_failed", message: "provider down" });
        }
        threads.set(input.threadId!, "live");
      }),
    model: () =>
      Effect.succeed({ instanceId: ProviderInstanceId.make("claude"), model: "claude-opus-5-5" }),
    projects: Effect.succeed([
      { id: "p-recent", title: "scratch", root: "/u/scratch" },
      { id: "p-zm", title: "zm", root: "/u/zm" },
    ]),
    zmProjectOf: (root) => Effect.succeed(root === "/u/zm" ? "zm" : "other"),
    comment: ({ body }) => Effect.sync(() => void comments.push(body)),
    machine: "macbook-pro-2",
    build: Effect.succeed("abc123def456"),
  };
  return { start: makeHandStarter(deps), deps, launches, comments, threads };
}

const input = { id: "01HAND", project: "zm" };
const { decision: _decision, ...undecided } = approved();

const refusal = <A>(effect: Effect.Effect<A, ZmError>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.message),
  );

describe("hand start", () => {
  it.effect("starts one full-access thread in the ask's own project and says so once", () =>
    Effect.gen(function* () {
      const { start, launches, comments } = harness(approved());
      const first = yield* start(input);
      const again = yield* start(input);
      assert.deepStrictEqual(first, { threadId: "thread:zm-hand:01HAND", started: true });
      assert.deepStrictEqual(again, { threadId: "thread:zm-hand:01HAND", started: false });
      assert.strictEqual(launches.length, 1);
      const launch = launches[0]!;
      assert.strictEqual(launch.commandId, "hand-01HAND-1");
      assert.strictEqual(launch.projectId, "p-zm");
      assert.strictEqual(launch.runtimeMode, "full-access");
      assert.deepStrictEqual(launch.workspaceStrategy, { type: "root" });
      assert.isTrue(launch.initialMessage!.text.endsWith(`Brief:\n\n${brief}`));
      assert.include(launch.initialMessage!.text, "zm work comment bd:zm-1 'STEP <n> DONE");
      assert.deepStrictEqual(comments, [
        "HAND STARTED on macbook-pro-2: thread 'Fix zm updates' (Mezze abc123def456)",
      ]);
    }),
  );

  it.effect("launches once when two windows press at the same time", () =>
    Effect.gen(function* () {
      const { deps, launches, comments } = harness(approved());
      // Each connection builds its own handlers.
      const [one, two] = [makeHandStarter(deps), makeHandStarter(deps)];
      const results = yield* Effect.all([one(input), two(input)], { concurrency: 2 });
      assert.strictEqual(launches.length, 1);
      assert.deepStrictEqual(results.map((result) => result.started).toSorted(), [false, true]);
      assert.strictEqual(comments.length, 1);
    }),
  );

  it.effect("a failed launch keeps the answer and a retry starts it once", () =>
    Effect.gen(function* () {
      const { start, launches, comments, threads } = harness(approved(), { failLaunches: 1 });
      assert.include(yield* refusal(start(input)), "provider down");
      assert.strictEqual(threads.size, 0);
      assert.strictEqual(comments.length, 0);
      assert.isTrue((yield* start(input)).started);
      assert.isFalse((yield* start(input)).started);
      // A rejected launch's command id stays rejected, so the retry sends a new one.
      assert.deepStrictEqual(
        launches.map((launch) => launch.commandId),
        ["hand-01HAND-1", "hand-01HAND-2"],
      );
      assert.strictEqual(comments.length, 1);
    }),
  );

  it.effect.each([
    ["undecided", { ...undecided, status: "open" }, "isn't approved"],
    [
      "answered the other way",
      approved({ decision: { decision: "b", time: "t", approver: "key-ana-mac" } }),
      "isn't approved",
    ],
    [
      "signed by another device's key",
      approved({ decision: { decision: "a", time: "t", approver: "phone-ana" } }),
      "another device",
    ],
    ["another authority's ask", approved({ receipt_key: "zm:other" }), "another device"],
    ["withdrawn after the yes", approved({ status: "withdrawn" }), "withdrew"],
    [
      "a brief that is not the approved one",
      approved({
        card: {
          ...approved().card!,
          action: { kind: "hand", on: "a", agent: "claude", brief, brief_sha256: sha("other") },
        },
      }),
      "doesn't match",
    ],
    [
      "a check that already passed",
      approved({ action_state: { state: "done", verified_at: "2026-11-17T03:00:00Z" } }),
      "already passed",
    ],
  ] as const)("refuses %s and starts nothing", ([_name, ask, says]) =>
    Effect.gen(function* () {
      const { start, launches, comments } = harness(ask);
      assert.include(yield* refusal(start(input)), says);
      assert.strictEqual(launches.length, 0);
      assert.strictEqual(comments.length, 0);
    }),
  );

  it.effect("refuses an ask whose project's authority has another receipt key", () =>
    Effect.gen(function* () {
      const { start, launches } = harness(approved());
      assert.include(yield* refusal(start({ ...input, project: "rogue" })), "another device");
      assert.strictEqual(launches.length, 0);
    }),
  );

  it.effect("won't start again once the person deleted the agent's thread", () =>
    Effect.gen(function* () {
      const { start, launches, threads } = harness(approved());
      yield* start(input);
      threads.set("thread:zm-hand:01HAND", "deleted");
      assert.include(yield* refusal(start(input)), "deleted");
      assert.strictEqual(launches.length, 1);
    }),
  );

  it.effect("runs in the most recently used project, and says so, when none is the ask's", () =>
    Effect.gen(function* () {
      const { start, launches } = harness(approved());
      yield* start({ ...input, project: "potluck" });
      assert.strictEqual(launches[0]!.projectId, "p-recent");
      assert.include(
        launches[0]!.initialMessage!.text,
        "No Mezze project here belongs to zm project potluck, so this thread runs in scratch",
      );
    }),
  );
});
