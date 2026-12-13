import * as Schema from "effect/Schema";

import { laneSuggestRubric } from "./rubrics/laneSuggest.ts";
import { type ZmAsk, ZmId, ZmProblem } from "./schema.ts";

// Live lanes: work suggested from what the person says while recording, each a zm ask
// (docs/zm/live-lanes.md). No node imports: the web app reads the batching helpers.

const Line = (max: number) => Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max));

export const LANE_MAX_SUGGESTIONS = 3;

export const ZmLaneSuggestInput = Schema.Struct({
  threadId: ZmId,
  /** What the person said since the last batch. */
  said: Line(6_000),
  /** The words before it in this recording, so a batch can finish an earlier thought. */
  before: Schema.String.check(Schema.isMaxLength(2_000)),
  /** Titles already suggested in this recording, decided or not: never suggested again. */
  earlier: Schema.Array(Schema.String.check(Schema.isMaxLength(200))).check(Schema.isMaxLength(40)),
});
export type ZmLaneSuggestInput = typeof ZmLaneSuggestInput.Type;

export const ZmLaneSuggestion = Schema.Struct({ title: Line(200), detail: Line(2_000) });
export type ZmLaneSuggestion = typeof ZmLaneSuggestion.Type;
export const ZmLaneSuggestions = Schema.Struct({ suggestions: Schema.Array(ZmLaneSuggestion) });

/** The asks one batch made, newest suggestions only; a repeat of an open one is not made again. */
export const ZmLaneAsked = Schema.Struct({
  asked: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })),
});
export type ZmLaneAsked = typeof ZmLaneAsked.Type;

/** Start a suggestion's ask from the composer, optionally steered: its title and scope edited. */
export const ZmLaneStartInput = Schema.Struct({
  id: ZmId,
  project: ZmId,
  title: Schema.optionalKey(Line(200)),
  detail: Schema.optionalKey(Line(2_000)),
});
export type ZmLaneStartInput = typeof ZmLaneStartInput.Type;

export const ZmLaneFiled = Schema.Struct({
  issueId: Schema.String,
  /** True once a farm lane took the item; false leaves it filed for someone to start. */
  dispatched: Schema.Boolean,
  note: Schema.optionalKey(Schema.String),
});
export type ZmLaneFiled = typeof ZmLaneFiled.Type;

export const ZmLaneStarted = Schema.Union([
  Schema.TaggedStruct("started", ZmLaneFiled.fields),
  /** zm would not record the answer (not the owner, already decided, unreachable). */
  Schema.TaggedStruct("refused", { problem: ZmProblem }),
]);
export type ZmLaneStarted = typeof ZmLaneStarted.Type;

export const LANE_TOPIC_PREFIX = "t3-lane-";
export const isLaneAsk = (ask: ZmAsk | undefined) =>
  ask?.topic?.startsWith(LANE_TOPIC_PREFIX) === true;
/** The choice that files and dispatches; any other answer drops the suggestion. */
export const LANE_START_CHOICE = "a";

export const LANE_SUGGESTIONS_JSON_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    suggestions: {
      type: "array",
      maxItems: LANE_MAX_SUGGESTIONS,
      items: {
        type: "object",
        properties: { title: { type: "string" }, detail: { type: "string" } },
        required: ["title", "detail"],
        additionalProperties: false,
      },
    },
  },
  required: ["suggestions"],
  additionalProperties: false,
});

export const laneSuggestPrompt = (input: ZmLaneSuggestInput, topic: string) =>
  [
    laneSuggestRubric(LANE_MAX_SUGGESTIONS),
    "",
    topic.trim() ? `Their thread: ${topic.trim()}` : "",
    input.earlier.length > 0
      ? `Already suggested:\n${input.earlier.map((title) => `- ${title}`).join("\n")}`
      : "",
    input.before.trim() ? `Earlier in the recording (context only):\n${input.before.trim()}` : "",
    `What they just said:\n${input.said.trim()}`,
  ]
    .filter((line, index, lines) => line !== "" || lines[index - 1] !== "")
    .join("\n");

const titleKey = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** The model's suggestions minus repeats of each other or of earlier ones, at most the cap. */
export function freshSuggestions(
  earlier: ReadonlyArray<string>,
  suggestions: ReadonlyArray<ZmLaneSuggestion>,
): ReadonlyArray<ZmLaneSuggestion> {
  const seen = new Set(earlier.map(titleKey));
  const fresh: ZmLaneSuggestion[] = [];
  for (const suggestion of suggestions) {
    const title = suggestion.title.trim();
    const detail = suggestion.detail.trim();
    const key = titleKey(title);
    if (!key || !detail || seen.has(key)) continue;
    seen.add(key);
    fresh.push({ title, detail });
    if (fresh.length === LANE_MAX_SUGGESTIONS) break;
  }
  return fresh;
}

/** The filed item's description: the suggestion, then the words it came from, then any note. */
export const laneIssueBody = (
  input: { readonly detail: string; readonly said: string },
  topic: string,
  note?: string,
) =>
  [
    input.detail.trim(),
    "",
    `Filed from a Mezze recording${topic.trim() ? ` in the thread "${topic.trim()}"` : ""}. What was said:`,
    ...input.said
      .trim()
      .split("\n")
      .map((line) => `> ${line}`),
    ...(note?.trim() ? ["", `Note with the answer: ${note.trim()}`] : []),
  ].join("\n");

// zm refuses card text a person can't read (internal/approvals/card.go machineToken); the filed
// item keeps the exact words, so the card says the same thing plainly.
const PLAIN: ReadonlyArray<readonly [RegExp, (match: string, group: string) => string]> = [
  [/https?:\/\/\S+/gi, () => "a link"],
  [/(?<=^|[\s(])(?:~|\.{1,2})?\/(?:[\w.-]+\/)+([\w.-]+)/g, (_match, last) => last],
  [/\b(?:[\w.-]+\/){2,}([\w.-]+)/g, (_match, last) => last],
  [/\b([\w-]+)\.(?:ts|tsx|js|mjs|py|sql|md|json|sh|swift|yml|yaml|go)\b/gi, (_match, name) => name],
  [/#(\d+)\b/g, (_match, digits) => `number ${digits}`],
  [/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/g, (match) => match.toLowerCase().replaceAll("_", " ")],
  [/\b[a-z]{2,}-(?=[a-z0-9.]*\d)(?=[a-z0-9.]*[a-z])[a-z0-9.]*[a-z0-9]\b/gi, () => "an item"],
  [/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/gi, () => "a commit"],
];

/** One line of card text with paths, file names, ids, numbers and links said plainly. */
export function plainWords(text: string, max: number): string {
  let plain = text;
  for (const [pattern, replace] of PLAIN) {
    plain = plain.replace(pattern, replace);
  }
  plain = plain
    .replace(/\(recommended\)|recommended:|owner decision|program decision/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return [...plain].length <= max
    ? plain
    : `${[...plain]
        .slice(0, max - 1)
        .join("")
        .trim()}…`;
}

// A note card holds about 170 words in all; the suggestion's own words get most of them.
const CARD_DETAIL_WORDS = 90;

/** The zm card a suggestion becomes. Nothing is filed until someone picks Start. */
export function laneCard(suggestion: ZmLaneSuggestion) {
  const detail = suggestion.detail.split(/\s+/).filter(Boolean);
  const context =
    detail.length > CARD_DETAIL_WORDS
      ? `${detail.slice(0, CARD_DETAIL_WORDS).join(" ")}…`
      : detail.join(" ");
  return {
    title: plainWords(suggestion.title, 80),
    question: "Start this now?",
    context: `Heard while you recorded: ${plainWords(context, 1_000)}`,
    choices: [
      "Start it | Mezze files it as a work item and hands it to the farm",
      "Not now | Nothing is filed",
    ],
    recommend: LANE_START_CHOICE,
    why: "You asked for this out loud. Nothing is filed or started until someone picks.",
    searched: "Mezze checked it against what this recording already suggested.",
  };
}

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** A batch needs this many new words before a pause sends it; a stop or a tap sends any. */
export const LANE_BATCH_MIN_WORDS = 12;

/**
 * The words in `committed` that no batch has sent yet. Live transcription only appends to its
 * committed text, but cleanup may reword it: then the word count past the sent prefix stands in.
 */
export function unsentText(committed: string, sent: string): string {
  const text = committed.trim();
  if (text.startsWith(sent)) return text.slice(sent.length).trim();
  return text.split(/\s+/).filter(Boolean).slice(words(sent)).join(" ");
}

/** Whether what is unsent should go now: at a pause once it is long enough, or when asked. */
export const batchReady = (unsent: string, reason: "pause" | "flush") =>
  reason === "flush" ? words(unsent) > 0 : words(unsent) >= LANE_BATCH_MIN_WORDS;
