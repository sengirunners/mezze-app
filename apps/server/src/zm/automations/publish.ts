/**
 * Where a job's blocks enter the home (plan 2.3 "Feed blocks"): a reporting job's `blocks` and an
 * agent run's `automation_publish` both land here, checked against the desk's schema and queued
 * for the forward loop only while the job is shared.
 */
import { validateFeedPost } from "@t3tools/zm-client/deskBlocks";
import { sharedBlocks } from "@t3tools/zm-client/deskUrl";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as AutomationStore from "./AutomationStore.ts";

export type PublishOutcome =
  | { readonly published: true; readonly keys: ReadonlyArray<string> }
  | { readonly published: false; readonly reason: "not_shared" }
  | { readonly published: false; readonly reason: "no_run" }
  | { readonly published: false; readonly reason: "invalid"; readonly detail: string };

/** `blocks` is the job's own map of names to blocks (`null` removes one), unchecked. */
const encodeBlocks = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const refused = (detail: string): PublishOutcome => ({
  published: false,
  reason: "invalid",
  detail,
});
const notShared: PublishOutcome = { published: false, reason: "not_shared" };
const noRun: PublishOutcome = { published: false, reason: "no_run" };
const published = (keys: ReadonlyArray<string>): PublishOutcome => ({ published: true, keys });

export const publishBlocks = Effect.fn("zm.automations.publishBlocks")(function* (input: {
  readonly taskId: string;
  readonly runId: string | null;
  readonly blocks: unknown;
}) {
  const at = DateTime.formatIso(yield* DateTime.now);
  // The forward loop fills in the post's install and time; the blocks are what is checked here.
  const checked = validateFeedPost({ install: "home", as_of: at, blocks: input.blocks });
  if (!checked.ok) {
    return refused(`${checked.code} at ${checked.path === "" ? "/" : checked.path}`);
  }
  // A link is the job's own, but only one a teammate can open: none that needs the team's network
  // or carries a login. Refused by name, so the job can fix that item.
  const links = sharedBlocks(checked.value.blocks);
  const [badLink] = links.refused;
  if (badLink !== undefined) return refused(`bad_url at ${badLink}`);
  const keys = Object.keys(checked.value.blocks);
  if (keys.length === 0) {
    return (yield* AutomationStore.readShare(input.taskId)) === "off" ? notShared : published(keys);
  }
  const queued = yield* AutomationStore.queueBlocks({
    taskId: input.taskId,
    runId: input.runId,
    blocksJson: encodeBlocks(links.blocks),
    at,
  });
  return queued ? published(keys) : notShared;
});

/**
 * `automation_publish`: the run is the one the calling thread is running now, never one a
 * parameter names, so an agent publishes only for its own job.
 */
export const publishFromThread = Effect.fn("zm.automations.publishFromThread")(function* (
  threadId: string,
  blocks: unknown,
) {
  const run = yield* AutomationStore.runningRunOfThread(threadId);
  if (run === null) return noRun;
  return yield* publishBlocks({ taskId: run.taskId, runId: run.id, blocks });
});
