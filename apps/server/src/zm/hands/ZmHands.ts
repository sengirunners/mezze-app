/**
 * Starts the person's own agent for a hand ask they approved in Decisions (zm `--hand`): zm
 * records the signed yes and runs nothing, so the Z3 whose key signed it opens one local thread
 * with the brief. Only a press reaches this; nothing here starts on its own.
 */
import {
  CommandId,
  DEFAULT_MODEL_BY_PROVIDER,
  type ModelSelection,
  ProjectId,
  ProviderDriverKind,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import { makeApprover, thisHost } from "@t3tools/zm-client/approver";
import {
  handCommandId,
  handMessage,
  handOf,
  handRefusal,
  handStartedComment,
  handThreadId,
  type ZmAskHandStart,
  type ZmAskHandStartInput,
  type ZmAskHandThreads,
  type ZmAskHandThreadsInput,
} from "@t3tools/zm-client/hand";
import { ZmAsk, ZmError } from "@t3tools/zm-client/schema";
import { runZm, runZmJson, zmBinary } from "@t3tools/zm-client/server";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- hashing the brief zm sent, synchronously.
import * as NodeCrypto from "node:crypto";

import * as ServerConfig from "../../config.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { zmProjectOfFolder } from "../automations/publishLookups.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import type { ThreadLaunchInput } from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";

const failed = (message: string) => new ZmError({ reason: "command_failed", message });

/** How many of the most recently used projects are asked which zm project their folder is. */
const PROJECT_LOOKS = 8;

/** zm's agent names, as the provider driver that runs each. */
const AGENT_DRIVERS: Readonly<Record<string, string>> = { claude: "claudeAgent", codex: "codex" };

/** The first enabled instance of the brief's agent, with its default model as a new thread picks it. */
function handModel(
  providers: ReadonlyArray<ServerProvider>,
  agent: string,
): ModelSelection | undefined {
  const key = agent.trim().toLowerCase();
  const driver = AGENT_DRIVERS[key] ?? key;
  const instance = providers.find((provider) => provider.driver === driver && provider.enabled);
  if (!instance) return undefined;
  const model =
    instance.models.find((entry) => entry.isDefault && !entry.isCustom)?.slug ??
    instance.models.find((entry) => !entry.isCustom)?.slug ??
    instance.models[0]?.slug ??
    DEFAULT_MODEL_BY_PROVIDER[ProviderDriverKind.make(driver)];
  return model === undefined ? undefined : { instanceId: instance.instanceId, model };
}

export interface HandProject {
  readonly id: string;
  readonly title: string;
  readonly root: string;
}

export interface HandDeps {
  readonly showAsk: (input: ZmAskHandStartInput) => Effect.Effect<ZmAsk, ZmError>;
  /** This Z3's key name at `project`'s authority, when its receipt key is `receiptKey`. */
  readonly keyNameAt: (
    project: string,
    receiptKey: string,
  ) => Effect.Effect<string | undefined, ZmError>;
  /** `deleted`: the person deleted it; its id stays taken. */
  readonly thread: (threadId: ThreadId) => Effect.Effect<"live" | "deleted" | "none">;
  /** A fresh suffix for each launch attempt's command id. */
  readonly attempt: Effect.Effect<string>;
  readonly launch: (input: ThreadLaunchInput) => Effect.Effect<void, ZmError>;
  readonly model: (agent: string) => Effect.Effect<ModelSelection | undefined>;
  /** Z3's projects, most recently used first. */
  readonly projects: Effect.Effect<ReadonlyArray<HandProject>>;
  /** The zm project slug a folder belongs to, if zm says. */
  readonly zmProjectOf: (root: string) => Effect.Effect<string | undefined>;
  readonly comment: (input: {
    readonly project: string;
    readonly work: string;
    readonly body: string;
  }) => Effect.Effect<void, ZmError>;
  readonly machine: string;
  readonly build: Effect.Effect<string>;
}

// One per server process: two windows, or two connections, never start one ask twice.
const startLock = Semaphore.makeUnsafe(1);

export const makeHandStarter = (deps: HandDeps) => {
  const pickProject = Effect.fn("zm.hands.pickProject")(function* (slug: string) {
    const projects = yield* deps.projects;
    const latest = projects[0];
    if (latest === undefined) return undefined;
    const looked = yield* Effect.forEach(
      projects.slice(0, PROJECT_LOOKS),
      (project) => deps.zmProjectOf(project.root).pipe(Effect.map((zm) => ({ project, zm }))),
      { concurrency: 4 },
    );
    const own = looked.find((entry) => entry.zm === slug)?.project;
    if (own) return { project: own, note: undefined };
    return {
      project: latest,
      note: `No Mezze project here belongs to zm project ${slug}, so this thread runs in ${latest.title} (${latest.root}), the most recently used.`,
    };
  });

  return Effect.fn("zm.hands.start")(function* (input: ZmAskHandStartInput) {
    return yield* startLock.withPermits(1)(
      Effect.gen(function* () {
        const ask = yield* deps.showAsk(input);
        const hand = handOf(ask);
        const keyName = ask.receipt_key
          ? yield* deps.keyNameAt(input.project, ask.receipt_key)
          : undefined;
        const refusal = handRefusal(ask, {
          id: input.id,
          keyName,
          briefSha256: NodeCrypto.createHash("sha256")
            .update(hand?.brief ?? "")
            .digest("hex"),
        });
        if (refusal !== undefined || hand === undefined || keyName === undefined) {
          return yield* failed(refusal ?? "This ask has no brief for an agent.");
        }
        const threadId = ThreadId.make(handThreadId(ask.id));
        const existing = yield* deps.thread(threadId);
        if (existing === "live") return { threadId, started: false } satisfies ZmAskHandStart;
        if (existing === "deleted") {
          return yield* failed(
            "You deleted this ask's agent thread, so Mezze won't start it again.",
          );
        }
        const modelSelection = yield* deps.model(hand.agent);
        if (modelSelection === undefined) {
          return yield* failed(`Turn on ${hand.agent} in Settings, then press Start my agent.`);
        }
        const picked = yield* pickProject(input.project);
        if (picked === undefined) {
          return yield* failed("Add a project to Mezze, then press Start my agent.");
        }
        const title = ask.card?.title?.trim() || ask.card?.question.trim() || `zm ask ${ask.id}`;
        yield* deps.launch({
          commandId: CommandId.make(handCommandId(ask.id, yield* deps.attempt)),
          threadId,
          projectId: ProjectId.make(picked.project.id),
          title,
          modelSelection,
          // zm's card promised "as you, with full access"; machine chores run in the folder itself.
          runtimeMode: "full-access",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          initialMessage: {
            text: handMessage({
              ask,
              key: keyName,
              machine: deps.machine,
              projectNote: picked.note,
            }),
            attachments: [],
          },
          createdBy: "user",
          creationSource: "web",
        });
        const work = ask.subject?.work;
        if (work) {
          const body = handStartedComment({
            machine: deps.machine,
            title,
            build: yield* deps.build,
          });
          // The thread runs either way; the asker still sees its step comments.
          yield* deps
            .comment({ project: input.project, work, body })
            .pipe(Effect.ignoreCause({ log: true }));
        }
        return { threadId, started: true } satisfies ZmAskHandStart;
      }),
    );
  });
};

/**
 * Which asks already have their hand thread here, in any state: Decisions offers only the rest.
 * An unreadable thread fails the read, so nothing is offered on a guess.
 */
const makeHandThreads =
  (exists: (threadId: ThreadId) => Effect.Effect<boolean, ZmError>) =>
  (input: ZmAskHandThreadsInput): Effect.Effect<ZmAskHandThreads, ZmError> =>
    Effect.forEach(
      input.ids,
      (id) =>
        exists(ThreadId.make(handThreadId(id))).pipe(Effect.map((found) => (found ? [id] : []))),
      { concurrency: 8 },
    ).pipe(Effect.map((found) => ({ existing: found.flat() })));

const BuildPackage = Schema.Struct({ t3codeCommitHash: Schema.optionalKey(Schema.String) });
const decodeBuildPackage = Schema.decodeUnknownOption(Schema.fromJsonString(BuildPackage));
const COMMIT = /^[0-9a-f]{7,40}$/i;

export const make = Effect.fn("zm.hands.make")(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const engine = yield* Orchestrator.OrchestratorV2;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const approver = yield* makeApprover(config.baseDir);
  const random = yield* SecureRandom.SecureRandom;
  const provide = Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner);

  // The packaged app's package.json carries its commit; a dev server is a git checkout.
  const build = yield* Effect.cached(
    Effect.gen(function* () {
      const fromEnv = Option.getOrUndefined(
        yield* Config.option(Config.String("T3CODE_COMMIT_HASH")),
      )?.trim();
      if (fromEnv && COMMIT.test(fromEnv)) return fromEnv.slice(0, 12).toLowerCase();
      const here = path.dirname(yield* path.fromFileUrl(new URL(import.meta.url)));
      let dir = here;
      for (let depth = 0; depth < 6; depth += 1) {
        const text = yield* fs
          .readFileString(path.join(dir, "package.json"))
          .pipe(Effect.orElseSucceed(() => ""));
        const hash = Option.getOrUndefined(decodeBuildPackage(text))?.t3codeCommitHash;
        if (hash && COMMIT.test(hash)) return hash.slice(0, 12).toLowerCase();
        dir = path.dirname(dir);
      }
      const head = yield* runZm({
        bin: "git",
        args: ["rev-parse", "--short=12", "HEAD"],
        cwd: here,
      }).pipe(
        provide,
        Effect.orElseSucceed(() => ""),
      );
      return COMMIT.test(head.trim()) ? head.trim() : "unknown build";
    }).pipe(Effect.orElseSucceed(() => "unknown build")),
  );

  const recentProjects = Effect.gen(function* () {
    const rows = (yield* projectStore.list()).filter((row) => row.archivedAt === null);
    const threads = yield* engine.listActiveThreads().pipe(Effect.orElseSucceed(() => []));
    const used = new Map<string, number>();
    for (const thread of threads) {
      const at = DateTime.toEpochMillis(thread.updatedAt);
      if (at > (used.get(thread.projectId) ?? 0)) used.set(thread.projectId, at);
    }
    const lastUse = (row: (typeof rows)[number]) =>
      used.get(row.projectId) ?? (Date.parse(row.updatedAt) || 0);
    return rows
      .toSorted((a, b) => lastUse(b) - lastUse(a))
      .map((row) => ({ id: row.projectId, title: row.title, root: row.workspaceRoot }));
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<HandProject> => []));

  const thread: HandDeps["thread"] = (threadId) =>
    engine.getThreadRecords(threadId, []).pipe(
      Effect.map(({ thread }): "live" | "deleted" =>
        thread.deletedAt === null ? "live" : "deleted",
      ),
      Effect.orElseSucceed(() => "none" as const),
    );

  const start = makeHandStarter({
    showAsk: (input) =>
      runZmJson([`--project=${input.project}`, "ask", "show", input.id, "--json"], ZmAsk).pipe(
        provide,
      ),
    keyNameAt: (project, receiptKey) => approver.keyNameAt(project, receiptKey),
    thread,
    attempt: Effect.suspend(() => random.uuidV4()),
    launch: (input) =>
      threadLaunch.launch(input).pipe(
        Effect.asVoid,
        Effect.mapError((cause) => failed(`Could not start your agent: ${cause.message}`)),
      ),
    model: (agent) =>
      providers.getProviders.pipe(
        Effect.map((list) => handModel(list, agent)),
        Effect.orElseSucceed(() => undefined),
      ),
    projects: recentProjects,
    zmProjectOf: (root) => zmProjectOfFolder(root).pipe(provide),
    comment: (input) =>
      runZm({
        bin: zmBinary(),
        args: [`--project=${input.project}`, "work", "comment", input.work, "-"],
        stdin: input.body,
      }).pipe(provide, Effect.asVoid),
    machine: thisHost(),
    build,
  });
  const exists = (threadId: ThreadId) =>
    engine.getThreadRecords(threadId, []).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Predicate.isTagged(error.cause, "ProjectionStoreThreadNotFoundError")
          ? Effect.succeed(false)
          : Effect.fail(failed(`Could not read Mezze's agent threads: ${error.message}`)),
      ),
    );
  return { start, threads: makeHandThreads(exists) };
});
