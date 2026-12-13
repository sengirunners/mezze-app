/**
 * zm asks made for a T3 thread by Z3 itself (provider questions, live lanes): on the work item
 * the thread's zm session holds a lease on, else a plain ask in the project zm resolves from the
 * thread's folder.
 */
import { ThreadId, type ThreadPullRequestLink } from "@t3tools/contracts";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import type { WorkRef } from "@t3tools/zm-client/closingQuestions";
import type { QuestionAsk } from "@t3tools/zm-client/providerQuestions";
import {
  ZmAsk,
  ZmAskList,
  ZmError,
  ZmInflightOutput,
  ZmPeople,
  ZmProjectWhy,
  ZmSessionShow,
  ZmWorkItem,
} from "@t3tools/zm-client/schema";
import { runZm, zmBinary } from "@t3tools/zm-client/server";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadFolder from "./threadFolder.ts";

const decodeJson = <S extends Schema.Top>(schema: S) =>
  Schema.decodeEffect(Schema.fromJsonString(schema));

/** A card from an agent: `searched` is the agent's to fill, and the card may name a person. */
export type ThreadAsk = Omit<QuestionAsk, "searched"> & {
  readonly searched?: string | undefined;
  /** A person's name as the user said it; zm resolves it or refuses with the list. */
  readonly owner?: string | undefined;
  /**
   * `me`: whoever started this work, which only zm's `--to` resolves (`--owner` is a plain name
   * lookup and refuses it); `owners`: every owner of the project. Never set with `owner`.
   */
  readonly to?: typeof OWNER_ME | typeof OWNERS | undefined;
  /** The asking thread's title and linked pull request, shown beside the card (zm `--thread-title`, `--pr-url`). */
  readonly threadTitle?: string | undefined;
  readonly prUrl?: string | undefined;
};

/** zm's own word for "whoever started this work": Z3's questions go to the person behind the thread. */
export const OWNER_ME = "me";

/** zm's word for every owner of the project, even when the work item names one. */
const OWNERS = "owners";

/** A card for every owner of the project (zm's `--to owners`): an owner-only question. */
export const forOwners = (ask: QuestionAsk | ThreadAsk): ThreadAsk => ({
  ...ask,
  owner: undefined,
  to: OWNERS,
});

/** A card Z3 files itself, for the person who started the thread (zm's `--to me`). */
export const forMe = (ask: QuestionAsk | ThreadAsk): ThreadAsk => ({
  ...ask,
  owner: undefined,
  to: OWNER_ME,
});

export const askArgs = (ask: ThreadAsk, work: WorkRef | undefined, priority: number) => [
  ...(work?.project ? [`--project=${work.project}`] : []),
  "--json",
  "ask",
  "new",
  ...(work ? ["--work", work.id] : []),
  "--topic",
  ask.topic,
  "--title",
  ask.title,
  "--context",
  ask.context,
  ...ask.choices.flatMap((choice) => ["--choice", choice]),
  "--recommend",
  ask.recommend,
  "--why",
  ask.why,
  ...(ask.searched ? ["--searched", ask.searched] : []),
  ...(ask.to ? ["--to", ask.to] : ask.owner ? ["--owner", ask.owner] : []),
  ...(ask.background ? ["--background", ask.background] : []),
  ...(ask.threadTitle ? ["--thread-title", ask.threadTitle] : []),
  ...(ask.prUrl ? ["--pr-url", ask.prUrl] : []),
  "--priority",
  String(priority),
  "--",
  ask.question,
];

// zm holds a new ask up to 40 s for its card judge, and a member's forward waits 70 s for the
// authority; a cut ask may still be stored.
const ASK_TIMEOUT = "2 minutes";

const THREAD_TITLE_MAX = 200;
const PR_URL_MAX = 300;
// zm's own shape (no port, login, query or non-ASCII); which hosts it takes is its call.
const FORGE_PULL_REQUEST_URL =
  /^https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+$/;

/**
 * What zm shows beside a card about the thread: its title as one line, and the pull request it
 * was last linked to that has a pull request URL's shape (zm still decides the host).
 */
export const threadOrigin = (thread: {
  readonly title?: string | undefined;
  readonly linkedPullRequest?: { readonly url: string } | null | undefined;
  readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined;
}) => {
  const title = thread.title?.replace(/\s+/g, " ").trim().slice(0, THREAD_TITLE_MAX).trim();
  const isUrl = (url: string | undefined): url is string =>
    url !== undefined && url.length <= PR_URL_MAX && FORGE_PULL_REQUEST_URL.test(url);
  const url = [...visibleThreadPullRequests(thread.pullRequests ?? [])]
    .sort((left, right) => Date.parse(right.linkedAt) - Date.parse(left.linkedAt))
    .map((link) => link.url.trim())
    .concat(thread.linkedPullRequest ? [thread.linkedPullRequest.url.trim()] : [])
    .find(isUrl);
  return {
    ...(title ? { threadTitle: title } : {}),
    ...(url ? { prUrl: url } : {}),
  };
};

// A zm that predates the fields refuses the flag or the unknown JSON field, naming it; a refusal
// naming only the pull request keeps the title.
const refusalNames = (error: ZmError) => ({
  title:
    error.reason === "command_failed" &&
    /^zm ask exited \d+: (?:zm: )?(?:unknown flag: --thread-title|(?:invalid JSON body: json: )?unknown field "thread_title")/.test(
      error.message,
    ),
  prUrl:
    error.reason === "command_failed" &&
    /^zm ask exited \d+: (?:zm: )?(?:unknown flag: --pr-url|(?:invalid JSON body: json: )?unknown field "pr_url"|pr_url is the https URL of a pull request)/.test(
      error.message,
    ),
});

export const make = Effect.fn("zm.threadAsks.make")(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const engine = yield* Orchestrator.OrchestratorV2;
  const cwdOf = yield* ThreadFolder.make();
  const provide = Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner);
  const zm = (args: ReadonlyArray<string>, cwd?: string, timeout?: Duration.Input) =>
    runZm({ bin: zmBinary(), args, ...(cwd ? { cwd } : {}), ...(timeout ? { timeout } : {}) }).pipe(
      provide,
    );
  const decodeOutput =
    <S extends Schema.Top>(args: ReadonlyArray<string>, schema: S) =>
    (stdout: string) =>
      decodeJson(schema)(stdout.slice(Math.max(0, stdout.search(/[[{]/)))).pipe(
        Effect.mapError(
          (cause) =>
            new ZmError({
              reason: "unexpected_output",
              message: `zm ${args.join(" ")}: ${cause.message}`,
            }),
        ),
      );
  const zmJson = <S extends Schema.Top>(
    args: ReadonlyArray<string>,
    schema: S,
    cwd?: string,
    timeout?: Duration.Input,
  ) => zm(args, cwd, timeout).pipe(Effect.flatMap(decodeOutput(args, schema)));
  const listAsks = zmJson(["ask", "ls", "--json"], ZmAskList);
  // `me` came with zm's people directory: a zm without `zm people` cannot take it, and Z3 says so
  // rather than send the card to the project's owners instead.
  const refusedMe = (error: ZmError) =>
    zmJson(["people", "--json"], ZmPeople).pipe(
      Effect.matchEffect({
        onSuccess: () => Effect.fail(error),
        onFailure: () =>
          Effect.fail(
            new ZmError({
              reason: "command_failed",
              message: `This zm may be too old to address a card to \`me\`: update zm, then Mezze will ask again. zm said: ${error.message}`,
            }),
          ),
      }),
    );

  /**
   * `zm <args>` in the thread's folder; undefined only when zm says it has no such record or will
   * not show it, so a caller never takes "unreachable" for "gone".
   */
  const showOrGone = Effect.fn("zm.threadAsks.showOrGone")(function* (
    threadId: string,
    args: ReadonlyArray<string>,
  ) {
    const cwd = yield* cwdOf(threadId).pipe(Effect.orElseSucceed(() => undefined));
    const stdout = yield* runZm({
      bin: zmBinary(),
      args,
      keepJsonOnFailure: true,
      ...(cwd ? { cwd } : {}),
    }).pipe(provide);
    return /"code"\s*:\s*"(?:not_found|forbidden)"/.test(stdout) ? undefined : stdout;
  });

  /** A work item zm knows, with its project; undefined when zm has or shows no such item. */
  const findWork = Effect.fn("zm.threadAsks.findWork")(function* (threadId: string, id: string) {
    const args = ["work", "show", id, "--json"];
    const stdout = yield* showOrGone(threadId, args);
    return stdout === undefined ? undefined : yield* decodeOutput(args, ZmWorkItem)(stdout);
  });

  // The work item the thread's agent holds, found through its zm session's lease, else the item
  // the session last claimed (a lease that lapsed mid-turn). With it comes its project, so a
  // thread whose folder maps to no project still files there.
  const workOf = Effect.fn("zm.threadAsks.workOf")(function* (threadId: string) {
    const records = yield* engine.getThreadRecords(ThreadId.make(threadId), ["providerThreads"]);
    const provider = records.providerThreads.find(
      (entry) => entry.id === records.thread.activeProviderThreadId,
    );
    const nativeId = provider?.nativeThreadRef?.nativeId;
    if (!nativeId) return undefined;
    const cwd = yield* cwdOf(threadId).pipe(Effect.orElseSucceed(() => undefined));
    const inflight = yield* zmJson(["inflight", "--json"], ZmInflightOutput, cwd);
    const short = nativeId.slice(0, 8);
    for (const entry of inflight) {
      const holder = entry.lease?.holder;
      if (!holder?.endsWith(`/${short}`)) continue;
      const session = yield* zmJson(["session", "show", holder, "--json"], ZmSessionShow);
      if (session.runtime_id === nativeId)
        return { id: entry.item.id, project: entry.item.project };
    }
    const args = ["session", "show", short, "--json"];
    const shown = yield* showOrGone(threadId, args);
    if (shown === undefined) return undefined;
    const session = yield* decodeOutput(args, ZmSessionShow)(shown);
    if (session.runtime_id !== nativeId || !session.work) return undefined;
    const item = yield* findWork(threadId, session.work);
    // A finished item is an earlier task's, not this turn's.
    return item && item.status !== "closed" ? { id: item.id, project: item.project } : undefined;
  });

  const newAsk = Effect.fn("zm.threadAsks.newAsk")(function* (input: {
    readonly threadId: string;
    readonly ask: ThreadAsk;
    readonly priority: number;
    /** A work item the agent named; else the one the thread's session holds, if any. */
    readonly work?: string | WorkRef | undefined;
  }) {
    const work: WorkRef | undefined =
      typeof input.work === "string"
        ? { id: input.work }
        : (input.work ??
          (yield* workOf(input.threadId).pipe(Effect.orElseSucceed(() => undefined))));
    // An item named without its project resolves in the thread's folder, as a plain ask does.
    const cwd = work?.project
      ? undefined
      : yield* cwdOf(input.threadId).pipe(Effect.orElseSucceed(() => undefined));
    const origin = yield* engine.getThreadRecords(ThreadId.make(input.threadId), []).pipe(
      Effect.map(({ thread }) => threadOrigin(thread)),
      Effect.orElseSucceed(() => ({})),
    );
    const file = (ask: ThreadAsk) =>
      zmJson(askArgs(ask, work, input.priority), ZmAsk, cwd, ASK_TIMEOUT);
    return yield* file({ ...origin, ...input.ask }).pipe(
      // The titles are only shown beside the card: an older zm gets the ask without them, and a
      // pull request URL zm refuses costs the card only that link.
      Effect.catchTags({
        ZmError: (error) => {
          const names = refusalNames(error);
          if (Object.keys(origin).length === 0 || (!names.title && !names.prUrl)) {
            return Effect.fail(error);
          }
          return file(
            names.prUrl && !names.title ? { ...origin, ...input.ask, prUrl: undefined } : input.ask,
          );
        },
      }),
      Effect.catchTags({
        ZmError: (error) =>
          input.ask.to === OWNER_ME &&
          /^zm ask exited \d+: (?:zm: )?unknown flag: --to\b/.test(error.message)
            ? refusedMe(error)
            : Effect.fail(error),
      }),
    );
  });

  /** Files a local work item in the project of the thread's folder. */
  const newWork = Effect.fn("zm.threadAsks.newWork")(function* (input: {
    readonly threadId: string;
    readonly title: string;
    readonly body: string;
  }) {
    const cwd = yield* cwdOf(input.threadId).pipe(Effect.orElseSucceed(() => undefined));
    // Without the thread's folder zm would pick the server's own project.
    if (!cwd) {
      return yield* new ZmError({
        reason: "command_failed",
        message: "the thread has no folder to name its project",
      });
    }
    // zm prints its reasons and exits non-zero when no project takes a write from here.
    const whyArgs = ["project", "why", "--json"];
    const why = yield* runZm({ bin: zmBinary(), args: whyArgs, cwd, keepJsonOnFailure: true }).pipe(
      provide,
      Effect.flatMap(decodeOutput(whyArgs, ZmProjectWhy)),
    );
    if (why.project === undefined) {
      const remote = why.steps.find((step) => step.rule === "cwd-remote")?.input;
      return yield* new ZmError({
        reason: "no_project",
        message: `the thread's folder (${cwd}${remote ? `, repo ${remote}` : ""}) belongs to no zm project and its session holds no work item. Add the repo to its project (\`zm project set <project> --remote <remote>\`, or \`zm project use <project>\` in the repo), or have the agent claim its bead.`,
      });
    }
    const item = yield* zmJson(
      [
        `--project=${why.project.id}`,
        "--json",
        "work",
        "new",
        "--body",
        input.body,
        "--",
        input.title,
      ],
      ZmWorkItem,
      cwd,
    );
    return { id: item.id, project: why.project.id };
  });

  /** One ask by id, read from the thread's folder; undefined when zm cannot show it. */
  const showAsk = (threadId: string, id: string) =>
    cwdOf(threadId).pipe(
      Effect.orElseSucceed(() => undefined),
      Effect.flatMap((cwd) => zmJson(["ask", "show", id, "--json"], ZmAsk, cwd)),
      Effect.orElseSucceed(() => undefined),
    );

  /**
   * zm's similar-ask search (`zm ask similar`) for these words, in the project of the work item
   * the thread holds, else of its folder: open and answered asks, never withdrawn ones.
   */
  const similarAsks = Effect.fn("zm.threadAsks.similarAsks")(function* (input: {
    readonly threadId: string;
    readonly words: string;
    readonly work?: WorkRef | undefined;
  }) {
    const cwd = input.work?.project
      ? undefined
      : yield* cwdOf(input.threadId).pipe(Effect.orElseSucceed(() => undefined));
    const asks = yield* zmJson(
      [
        ...(input.work?.project ? [`--project=${input.work.project}`] : []),
        "--json",
        "ask",
        "similar",
        "--",
        input.words,
      ],
      ZmAskList,
      cwd,
    );
    return asks.filter((ask) => ask.status === "open" || ask.decision !== undefined);
  });

  /** Every ask zm lists in the thread's project (a joined project's are at its authority). */
  const threadAsks = Effect.fn("zm.threadAsks.threadAsks")(function* (threadId: string) {
    const cwd = yield* cwdOf(threadId).pipe(Effect.orElseSucceed(() => undefined));
    return yield* zmJson(["ask", "ls", "--json"], ZmAskList, cwd);
  });

  /** One ask by id, read from the thread's folder; undefined when zm has or shows no such ask. */
  const findAsk = Effect.fn("zm.threadAsks.findAsk")(function* (threadId: string, id: string) {
    const args = ["ask", "show", id, "--json"];
    const stdout = yield* showOrGone(threadId, args);
    return stdout === undefined ? undefined : yield* decodeOutput(args, ZmAsk)(stdout);
  });

  return {
    zm,
    listAsks,
    workOf,
    cwdOf,
    newAsk,
    newWork,
    showAsk,
    threadAsks,
    findAsk,
    findWork,
    similarAsks,
  };
});
