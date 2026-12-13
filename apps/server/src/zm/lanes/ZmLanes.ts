/**
 * Live lanes (docs/zm/live-lanes.md): a cheap model turns what the person said while recording
 * into suggested work, each one a zm ask on the thread's work item. Only an ask answered Start
 * files the item in the thread's zm project and hands it to the farm.
 */
import { ThreadId } from "@t3tools/contracts";
import { laneAsksFor, makeLaneAsks } from "@t3tools/zm-client/laneAsks";
import {
  LANE_START_CHOICE,
  LANE_SUGGESTIONS_JSON_SCHEMA,
  type ZmLaneStartInput,
  type ZmLaneSuggestInput,
  ZmLaneSuggestions,
  freshSuggestions,
  isLaneAsk,
  laneSuggestPrompt,
} from "@t3tools/zm-client/lanes";
import { makeOwner } from "@t3tools/zm-client/owner";
import { ZmError } from "@t3tools/zm-client/schema";
import { fileLane } from "@t3tools/zm-client/server";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../../config.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ClaudeOneShot from "../claudeOneShot.ts";
import * as ThreadAsks from "../threadAsks.ts";

/** The Claude model that suggests lanes; `off` turns suggesting off. */
const MODEL_ENV = "Z3_LANE_MODEL";
const DEFAULT_MODEL = "haiku";
// Below the provider questions' P1: a suggestion never waits on anyone.
const LANE_PRIORITY = 2;

const decodeSuggestions = Schema.decodeUnknownEffect(ZmLaneSuggestions);

const threadError = (threadId: string, message: string) =>
  new ZmError({ reason: "command_failed", message: `Thread ${threadId}: ${message}` });

/** The link store, built once per Z3 home at boot (ZmAskThreads.layer runs its look). */
export const makeStore = Effect.fn("zm.lanes.makeStore")(function* (home: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const { listAsks, newAsk } = yield* ThreadAsks.make();
  const lanes = yield* makeLaneAsks({
    home,
    listAsks: listAsks.pipe(Effect.map((asks) => asks.filter((ask) => isLaneAsk(ask)))),
    newAsk: ({ threadId, ask }) =>
      newAsk({ threadId, ask: ThreadAsks.forMe(ask), priority: LANE_PRIORITY }),
    file: (input) =>
      fileLane(input).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)),
  });
  yield* lanes.restore().pipe(Effect.ignoreCause({ log: true }));
  return lanes;
});

export const make = Effect.fn("zm.lanes.make")(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const engine = yield* Orchestrator.OrchestratorV2;
  const { cwdOf } = yield* ThreadAsks.make();
  const oneShot = yield* ClaudeOneShot.make();
  const owner = makeOwner();
  const configured = Option.getOrUndefined(yield* Config.option(Config.String(MODEL_ENV)));
  const model = configured?.trim() || DEFAULT_MODEL;

  const store = Effect.suspend(() => {
    const lanes = laneAsksFor(config.baseDir);
    return lanes
      ? Effect.succeed(lanes)
      : Effect.fail(
          new ZmError({ reason: "command_failed", message: "Live lanes aren't running." }),
        );
  });

  const threadOf = Effect.fn("zm.lanes.threadOf")(function* (threadId: string) {
    const unreadable = () => threadError(threadId, "could not read it.");
    const { thread } = yield* engine
      .getThreadRecords(ThreadId.make(threadId), [])
      .pipe(Effect.mapError(unreadable));
    const cwd = yield* cwdOf(threadId).pipe(Effect.mapError(unreadable));
    if (!cwd) return yield* threadError(threadId, "it has no project folder.");
    return { title: thread.title, cwd };
  });

  const suggest = Effect.fn("zm.lanes.suggest")(function* (input: ZmLaneSuggestInput) {
    if (model.toLowerCase() === "off") return { asked: [] };
    const lanes = yield* store;
    const { title, cwd } = yield* threadOf(input.threadId);
    const earlier = [...input.earlier, ...lanes.openTitles(input.threadId)];
    const answer = yield* oneShot({
      label: `Lane suggestions (${model})`,
      model,
      jsonSchema: LANE_SUGGESTIONS_JSON_SCHEMA,
      decode: decodeSuggestions,
      prompt: laneSuggestPrompt({ ...input, earlier: earlier.slice(-40) }, title),
    });
    const suggestions = freshSuggestions(earlier, answer.suggestions);
    if (suggestions.length === 0) return { asked: [] };
    return yield* lanes.ask({
      threadId: input.threadId,
      topic: title,
      cwd,
      said: input.said,
      suggestions,
    });
  });

  const start = Effect.fn("zm.lanes.start")(function* (input: ZmLaneStartInput) {
    const lanes = yield* store;
    return yield* lanes.start(input, (text) =>
      owner.choose({
        id: input.id,
        project: input.project,
        decision: LANE_START_CHOICE,
        ...(text ? { text } : {}),
      }),
    );
  });

  return { suggest, start };
});
