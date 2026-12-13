/**
 * The Sonnet calls the automations loop makes, each one `claude -p` with no tools: the repair a
 * paused agent task gets (zm-eakh.16.30.3), from its file and failing runs' final replies, and a
 * job's digest (zm-eakh.16.30.4). Only the prompt ever changes, and only by the Automation
 * tuner's edits; anything bigger goes to a person.
 */
import { ZmError } from "@t3tools/zm-client/schema";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ClaudeOneShot from "../claudeOneShot.ts";

const REPAIR_MODEL = "claude-sonnet-5-5";
/** One repair per task per day; a repaired task's next failure in that day pauses it for good. */
export const REPAIR_COOLDOWN_MS = 24 * 60 * 60_000;
const REPLY_CHARS = 4000;

export const RepairProposal = Schema.Struct({
  /** `bigger` when the fix needs more than these edits, or the cause is outside the prompt. */
  kind: Schema.Literals(["fix-command", "tighten-scope", "dedupe", "cutoff", "bigger"]),
  /** The whole new prompt; empty for `bigger`. */
  prompt: Schema.String,
  /** One or two plain sentences: what broke and what the edit does. */
  why: Schema.String,
});
export type RepairProposal = typeof RepairProposal.Type;

const decode = Schema.decodeUnknownEffect(RepairProposal);

const PROPOSAL_JSON = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "prompt", "why"],
  properties: {
    kind: { type: "string", enum: ["fix-command", "tighten-scope", "dedupe", "cutoff", "bigger"] },
    prompt: { type: "string" },
    why: { type: "string" },
  },
};

export const DigestAnswer = Schema.Struct({
  noOps: Schema.Int,
  changed: Schema.String,
  /** Other than a prompt edit: cadence, new research, anything a person decides. */
  suggestions: Schema.Array(Schema.String),
  /** A tuner-limited prompt edit, or `bigger` with an empty prompt for none. */
  promptEdit: RepairProposal,
});
export type DigestAnswer = typeof DigestAnswer.Type;

const DIGEST_JSON = JSON.stringify({
  type: "object",
  additionalProperties: false,
  required: ["noOps", "changed", "suggestions", "promptEdit"],
  properties: {
    noOps: { type: "integer", minimum: 0 },
    changed: { type: "string" },
    suggestions: { type: "array", items: { type: "string" }, maxItems: 3 },
    promptEdit: PROPOSAL_JSON,
  },
});

const decodeDigest = Schema.decodeUnknownEffect(DigestAnswer);

const EDITS = [
  "- fix-command: fix a broken command, path or flag the prompt tells the agent to run;",
  "- tighten-scope: narrow what the prompt asks for so a run fits its time or budget;",
  "- dedupe: add a step that skips work an earlier run already did;",
  "- cutoff: add a limit (time, count, age) that stops a run before it fails.",
];

export const digestPrompt = (input: {
  readonly file: string;
  readonly replies: ReadonlyArray<{
    readonly startedAt: string;
    readonly status: string;
    readonly text: string;
  }>;
  /** A script job (`run`, `report`): its texts are what it reported, and it has no prompt to edit. */
  readonly script?: boolean;
}) =>
  [
    input.script
      ? "Write the digest of a scheduled script job's recent runs from what each run reported."
      : "Write the digest of a scheduled job's recent runs from their final replies.",
    "- noOps: how many runs found nothing to do.",
    "- changed: one or two plain sentences on what the runs did or changed.",
    "- suggestions: zero to three short ones for a person: a better cadence, new research the",
    "  findings point to, or a process change. Not prompt edits.",
    ...(input.script
      ? ['- promptEdit: kind "bigger" with an empty prompt; a script has no prompt to edit.']
      : [
          "- promptEdit: at most one edit to the prompt (the file's body) that would make runs better,",
          "  only one of these, keeping the rest word for word:",
          ...EDITS.map((line) => `  ${line}`),
          '  Otherwise kind "bigger" with an empty prompt.',
        ]),
    "Use plain words with no ids or file paths.",
    "",
    "The task file:",
    "```",
    input.file,
    "```",
    "",
    input.script
      ? "What the runs reported, newest first:"
      : "The runs' final replies, newest first:",
    ...input.replies.flatMap((reply) => [
      `--- ${reply.status} run started ${reply.startedAt}`,
      reply.text.slice(0, REPLY_CHARS / 2),
    ]),
  ].join("\n");

export const repairPrompt = (input: {
  readonly file: string;
  readonly replies: ReadonlyArray<{ readonly startedAt: string; readonly text: string }>;
}) =>
  [
    "A scheduled agent task failed several runs in a row and was paused. Propose the smallest",
    "edit to its prompt (the file's body) that makes the next run succeed. You may only:",
    ...EDITS,
    "Keep everything else in the prompt word for word. If the failures need anything else (the",
    "schedule, engine, modes, access, credentials, a service that is down, or a rewrite), answer",
    'kind "bigger" with an empty prompt. In `why`, say in plain words what broke and what the edit',
    "does, with no ids or file paths.",
    "",
    "The task file:",
    "```",
    input.file,
    "```",
    "",
    "The failing runs' final replies, newest first:",
    ...input.replies.flatMap((reply) => [
      `--- run started ${reply.startedAt}`,
      reply.text.slice(0, REPLY_CHARS),
    ]),
  ].join("\n");

export interface ZmAutomationModelShape {
  readonly propose: (prompt: string) => Effect.Effect<RepairProposal, ZmError>;
  readonly digest: (prompt: string) => Effect.Effect<DigestAnswer, ZmError>;
}

export class ZmAutomationModel extends Context.Service<ZmAutomationModel, ZmAutomationModelShape>()(
  "t3/zm/automations/repair/ZmAutomationModel",
) {}

const timedOut = () =>
  Effect.fail(new ZmError({ reason: "command_failed", message: "The Sonnet call timed out." }));

export const layer = Layer.effect(
  ZmAutomationModel,
  Effect.gen(function* () {
    const oneShot = yield* ClaudeOneShot.make();
    return ZmAutomationModel.of({
      propose: Effect.fn("ZmAutomationModel.propose")((prompt: string) =>
        oneShot({
          label: "Automation repair (sonnet)",
          model: REPAIR_MODEL,
          jsonSchema: JSON.stringify(PROPOSAL_JSON),
          decode,
          prompt,
          timeout: "5 minutes",
        }).pipe(Effect.timeoutOrElse({ duration: "5 minutes", orElse: timedOut })),
      ),
      digest: Effect.fn("ZmAutomationModel.digest")((prompt: string) =>
        oneShot({
          label: "Automation digest (sonnet)",
          model: REPAIR_MODEL,
          jsonSchema: DIGEST_JSON,
          decode: decodeDigest,
          prompt,
          timeout: "5 minutes",
        }).pipe(Effect.timeoutOrElse({ duration: "5 minutes", orElse: timedOut })),
      ),
    });
  }),
);
