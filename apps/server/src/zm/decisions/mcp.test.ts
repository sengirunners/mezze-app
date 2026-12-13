// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/process-env-in-effect -- a fake zm executable, found through $ZM_BIN.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { ZmError } from "@t3tools/zm-client/schema";
import { registerAskThreads } from "@t3tools/zm-client/askThreads";
import { McpSchema, McpServer } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as ServerConfig from "../../config.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../mcp/McpToolAccess.testkit.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ZmDecisionsMcp from "./mcp.ts";

const threadId = ThreadId.make("thread-decision");
const invocation: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment-decision"),
  requestNamespace: "provider-session-decision",
  thread: {
    threadId,
    providerSessionId: "provider-session-decision",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(),
  issuedAt: 1,
};
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const questionArgs = {
  question: "Should the release go out today?",
  context: "The build is ready and the checks pass.",
  choices: [{ label: "Ship today", pros: "users get it sooner" }, { label: "Wait a day" }],
  recommend: "a",
  why: "Nothing is blocking it.",
};

/** Runs `body` against a decision_ask server whose `zm` is a script that logs its folder and argv. */
const withFakeZm = <A, E, R>(
  script: string,
  body: (input: {
    readonly log: string;
    readonly dir: string;
    readonly linked: Array<[string, string]>;
    readonly callTool: (args: Record<string, unknown>) => Effect.Effect<McpSchema.CallToolResult>;
  }) => Effect.Effect<A, E, R>,
  linkFailure?: ZmError,
) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-decision-ask-"));
  const log = NodePath.join(dir, "log");
  const zm = NodePath.join(dir, "zm");
  NodeFS.writeFileSync(
    zm,
    `#!/bin/sh\npwd -P > ${log}\nfor a in "$@"; do printf '%s\\n' "$a" >> ${log}; done\n${script}\n`,
    { mode: 0o755 },
  );
  const previous = process.env.ZM_BIN;
  process.env.ZM_BIN = zm;
  const linked: Array<[string, string]> = [];

  const layer = McpHttpServer.toolkitRegistration(
    ZmDecisionsMcp.ZmDecisionsToolkit,
    ZmDecisionsMcp.layer,
  ).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
    Layer.provideMerge(ServerConfig.layerTest(dir, { prefix: "z3-decision-ask-test-" })),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadRecords: () =>
            Effect.succeed({
              thread: {
                activeProviderThreadId: null,
                worktreePath: dir,
                title: "Fix the release",
                linkedPullRequest: { url: "https://github.com/a/b/pull/7" },
              },
              providerThreads: [],
            } as never),
        }),
        Layer.mock(ProjectStore.ProjectStoreV2)({}),
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

  return Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    registerAskThreads(config.baseDir, {
      tick: () => Effect.void,
      threadOf: () => undefined,
      link: (askId, thread) =>
        linkFailure
          ? Effect.fail(linkFailure)
          : Effect.sync(() => void linked.push([askId, thread])),
    });
    const server = yield* McpServer.McpServer;
    expect(server.tools.map(({ tool }) => tool.name)).toContain("decision_ask");
    return yield* body({
      log,
      dir,
      linked,
      callTool: (args) =>
        server
          .callTool({ name: "decision_ask", arguments: args })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
            Effect.provideService(McpSchema.McpServerClient, client),
            Effect.orDie,
          ),
    });
  }).pipe(
    Effect.provide(layer),
    Effect.ensuring(
      Effect.sync(() => {
        if (previous === undefined) delete process.env.ZM_BIN;
        else process.env.ZM_BIN = previous;
      }),
    ),
  );
};

const newAsk = `echo '{"id":"01ASK","status":"open","created":"2026-11-06T00:00:00Z"}'`;

it.live("decision_ask is listed, files a zm ask from the thread's folder, and links it", () =>
  withFakeZm(newAsk, ({ log, dir, linked, callTool }) =>
    Effect.gen(function* () {
      const result = yield* callTool(questionArgs);

      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({ askId: "01ASK" });
      const [cwd, ...argv] = NodeFS.readFileSync(log, "utf8").trim().split("\n");
      expect(cwd).toBe(NodeFS.realpathSync(dir));
      expect(argv).not.toContain("--work");
      expect(argv.slice(0, 3)).toEqual(["--json", "ask", "new"]);
      expect(argv[argv.indexOf("--topic") + 1]).toBe(
        ZmDecisionsMcp.defaultTopic(threadId, "Should the release go out today?"),
      );
      expect(argv.filter((_, index) => argv[index - 1] === "--choice")).toEqual([
        "Ship today | users get it sooner | ",
        "Wait a day |  | ",
      ]);
      expect(argv[argv.indexOf("--recommend") + 1]).toBe("a");
      expect(argv.at(-1)).toBe("Should the release go out today?");
      // Nothing the agent did not say: no stock `searched`. With no `to`, the card is for the
      // person this work is for (zm's `me`), never every owner.
      expect(argv).not.toContain("--searched");
      expect(argv[argv.indexOf("--to") + 1]).toBe("me");
      expect(argv).not.toContain("--owner");
      expect(linked).toEqual([["01ASK", threadId]]);
    }),
  ),
);

it.live("returns the existing card for recovery when saving the return link fails", () =>
  withFakeZm(
    newAsk,
    ({ callTool }) =>
      Effect.gen(function* () {
        const result = yield* callTool(questionArgs);
        expect(result.structuredContent).toMatchObject({
          askId: "01ASK",
          note: expect.stringContaining("/decisions/environment-decision/01ASK"),
        });
        expect(result.structuredContent).toMatchObject({
          note: expect.stringContaining("unconfirmed"),
        });
      }),
    new ZmError({ reason: "command_failed", message: "disk full" }),
  ),
);

it.live(
  "decision_ask sends the thread's title and pull request, and asks again without them of an older zm",
  () =>
    withFakeZm(
      // An older zm refuses the flag it does not know and files nothing.
      `case "$*" in *--thread-title*) echo 'unknown flag: --thread-title' >&2; exit 2;; esac\n${newAsk}`,
      ({ log, callTool, linked }) =>
        Effect.gen(function* () {
          const result = yield* callTool(questionArgs);
          expect(result.isError).not.toBe(true);
          expect(linked).toEqual([["01ASK", threadId]]);
          const argv = NodeFS.readFileSync(log, "utf8").trim().split("\n");
          expect(argv).not.toContain("--thread-title");
          expect(argv).not.toContain("--pr-url");
        }),
    ),
);

it.live("decision_ask keeps the thread's title when zm refuses only its pull request link", () =>
  withFakeZm(
    `case "$*" in *--pr-url*) echo 'pr_url is the https URL of a pull request on github.com or a forge host' >&2; exit 1;; esac\n${newAsk}`,
    ({ log, callTool }) =>
      Effect.gen(function* () {
        const result = yield* callTool(questionArgs);
        expect(result.isError).not.toBe(true);
        const argv = NodeFS.readFileSync(log, "utf8").trim().split("\n");
        expect(argv[argv.indexOf("--thread-title") + 1]).toBe("Fix the release");
        expect(argv).not.toContain("--pr-url");
      }),
  ),
);

it.live("decision_ask sends the thread's title and pull request to a zm that takes them", () =>
  withFakeZm(newAsk, ({ log, callTool }) =>
    Effect.gen(function* () {
      yield* callTool(questionArgs);
      const argv = NodeFS.readFileSync(log, "utf8").trim().split("\n");
      expect(argv[argv.indexOf("--thread-title") + 1]).toBe("Fix the release");
      expect(argv[argv.indexOf("--pr-url") + 1]).toBe("https://github.com/a/b/pull/7");
    }),
  ),
);

it.live("decision_ask names a person with --owner and carries background", () =>
  withFakeZm(newAsk, ({ log, callTool }) =>
    Effect.gen(function* () {
      yield* callTool({
        ...questionArgs,
        to: "bea",
        background: "Tried the export twice; nobody answers if this stays open.",
      });
      const argv = NodeFS.readFileSync(log, "utf8").trim().split("\n");
      expect(argv[argv.indexOf("--owner") + 1]).toBe("bea");
      expect(argv[argv.indexOf("--background") + 1]).toBe(
        "Tried the export twice; nobody answers if this stays open.",
      );
      expect(argv).not.toContain("--to");
      // The same question to someone else is its own ask, not the first one's.
      expect(argv[argv.indexOf("--topic") + 1]).toBe(
        ZmDecisionsMcp.defaultTopic(threadId, "Should the release go out today?", "bea"),
      );
      expect(argv[argv.indexOf("--topic") + 1]).not.toBe(
        ZmDecisionsMcp.defaultTopic(threadId, "Should the release go out today?"),
      );
    }),
  ),
);

it.live("preserves the explicit recipient on work labeled owner:bea", () =>
  withFakeZm(newAsk, ({ log, callTool }) =>
    Effect.gen(function* () {
      for (const [to, flag, value] of [
        [" Owners ", "--to", "owners"],
        ["me", "--to", "me"],
        ["ivo", "--owner", "ivo"],
      ] as const) {
        const result = yield* callTool({ ...questionArgs, work: "bd:labeled", to });
        expect(result.isError).not.toBe(true);
        const argv = NodeFS.readFileSync(log, "utf8").trim().split("\n");
        expect(argv[argv.indexOf("--work") + 1]).toBe("bd:labeled");
        expect(argv.slice(argv.indexOf(flag), argv.indexOf(flag) + 2)).toEqual([flag, value]);
        expect(argv).not.toContain(flag === "--to" ? "--owner" : "--to");
      }
    }),
  ),
);

it.live("decision_ask hands zm's refusal of an unknown name back to the agent", () =>
  withFakeZm(
    `echo 'no owner or admin called "nobody"; try: bea, ivo-account' >&2\nexit 1`,
    ({ callTool, linked }) =>
      Effect.gen(function* () {
        const result = yield* callTool({ ...questionArgs, to: "nobody" });
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result.content)).toContain("try: bea, ivo-account");
        expect(linked).toEqual([]);
      }),
  ),
);

it.live("an unreadable filing response never retries diagnostics printed in the request", () =>
  withFakeZm(`echo attempt >> attempts; echo malformed`, ({ dir, callTool, linked }) =>
    Effect.gen(function* () {
      const result = yield* callTool({
        ...questionArgs,
        to: "bea",
        context: "zm ask exited 1: unknown flag: --thread-title",
      });
      expect(result.isError).toBe(true);
      expect(NodeFS.readFileSync(NodePath.join(dir, "attempts"), "utf8")).toBe("attempt\n");
      expect(linked).toEqual([]);
    }),
  ),
);

it.live("refusing work B cannot link work A's open ask with the same topic", () =>
  withFakeZm(
    `case "$*" in *"ask ls"*) echo '[{"id":"01A","topic":"shared","work":"bd:a","status":"open","created":"2026-11-06T00:00:00Z"}]';; *) echo "work refused" >&2; exit 1;; esac`,
    ({ callTool, linked }) =>
      Effect.gen(function* () {
        const result = yield* callTool({
          ...questionArgs,
          work: "bd:b",
          topic: "shared",
          to: "bea",
        });
        expect(result.isError).toBe(true);
        expect(linked).toEqual([]);
      }),
  ),
);

const sentBack = (id: string, note: string) =>
  JSON.stringify({
    id,
    status: "recorded",
    created: "2026-11-06T00:00:00Z",
    decision: {
      decision: "needs_context",
      time: "2026-11-06T00:05:00Z",
      approver: "ivo",
      text: note,
    },
  });

// The fake zm shows one sent-back ask (01OLD) and one plain answered ask (01DONE), and files new ones.
const showOld = `if [ "$1" = ask ] && [ "$2" = show ]; then case "$3" in 01OLD) echo '${sentBack("01OLD", "which residents are affected?")}';; 01DONE) echo '{"id":"01DONE","status":"answered","created":"2026-11-06T00:00:00Z","decision":{"decision":"a","time":"2026-11-06T00:05:00Z"}}';; *) echo "no such ask" >&2; exit 1;; esac; exit 0; fi`;
const afterSentBack = `${showOld}\n${newAsk}`;

it.live("decision_ask follows a sent-back ask: quotes its note and gets a topic of its own", () =>
  withFakeZm(afterSentBack, ({ log, callTool }) =>
    Effect.gen(function* () {
      const result = yield* callTool({ ...questionArgs, follows: "01OLD" });
      expect(result.isError).not.toBe(true);
      const argv = NodeFS.readFileSync(log, "utf8").trim().split("\n");
      expect(argv[argv.indexOf("--context") + 1]).toBe(
        `You asked: "which residents are affected?" ${questionArgs.context}`,
      );
      const topic = argv[argv.indexOf("--topic") + 1];
      expect(topic).toBe(
        ZmDecisionsMcp.defaultTopic(
          threadId,
          "Should the release go out today?",
          undefined,
          "01OLD",
        ),
      );
      expect(topic).not.toBe(
        ZmDecisionsMcp.defaultTopic(threadId, "Should the release go out today?"),
      );
    }),
  ),
);

it.live("decision_ask refuses to follow an ask that was not sent back", () =>
  withFakeZm(afterSentBack, ({ callTool, linked }) =>
    Effect.gen(function* () {
      for (const follows of ["01DONE", "01GONE"]) {
        const result = yield* callTool({ ...questionArgs, follows });
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result.content)).toContain("sent back");
      }
      expect(linked).toEqual([]);
    }),
  ),
);

it.live("decision_ask still files the card, unquoted and saying so, when zm refuses the note", () =>
  withFakeZm(
    `${showOld}\ncase "$*" in *"You asked"*) echo 'zm: a person reads this card: no ids or paths' >&2; exit 1;; esac\n${newAsk}`,
    ({ log, callTool }) =>
      Effect.gen(function* () {
        const result = yield* callTool({ ...questionArgs, follows: "01OLD" });
        expect(result.isError).not.toBe(true);
        expect(JSON.stringify(result.structuredContent)).toContain("not quoted");
        const argv = NodeFS.readFileSync(log, "utf8").trim().split("\n");
        expect(argv[argv.indexOf("--context") + 1]).toBe(questionArgs.context);
      }),
  ),
);
