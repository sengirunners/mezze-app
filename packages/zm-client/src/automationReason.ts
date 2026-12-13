import * as Schema from "effect/Schema";

import { DESK_LIMITS } from "./deskBlocks.ts";
import { REASON_RUBRIC, RESULT_RUBRIC } from "./rubrics/automationReason.ts";

// The reason a failed run shows on its desk is a model's plain sentence about the error, never the
// error itself. The home judges each failed run once; a failed call leaves the row with no reason.

export const ReasonVerdict = Schema.Struct({ reason: Schema.String });
export type ReasonVerdict = typeof ReasonVerdict.Type;

export const REASON_JSON_SCHEMA = JSON.stringify({
  type: "object",
  properties: { reason: { type: "string" } },
  required: ["reason"],
  additionalProperties: false,
});

const TEXT_CHARS = 2000;

// No "<" inside the data, so no spelling of a closing tag can end the block early.
const framed = (tag: string, text: string) => [
  `<${tag}>`,
  text
    .trim()
    .slice(0, TEXT_CHARS)
    .replace(/[<\uFF1C\uFE64]/g, "‹"),
  `</${tag}>`,
];

const jobLine = (title: string) => `The job: ${title.replace(/\s+/g, " ").trim().slice(0, 200)}`;

export const reasonPrompt = (input: { readonly title: string; readonly error: string }) =>
  [REASON_RUBRIC, "", jobLine(input.title), ...framed("error", input.error)].join("\n");

/**
 * A reporting job's own summary of a run that finished or was skipped: it can be a raw log line,
 * so a shared row carries this sentence about it instead (same verdict schema as a reason).
 */
export const resultPrompt = (input: {
  readonly title: string;
  readonly status: "succeeded" | "skipped";
  readonly summary: string;
}) =>
  [
    RESULT_RUBRIC,
    "",
    jobLine(input.title),
    `The run ${input.status === "skipped" ? "was skipped" : "finished"}.`,
    ...framed("result", input.summary),
  ].join("\n");

const encoder = new TextEncoder();

/**
 * What a desk's one-line field refuses (deskBlocks.ts): C0 and C1 controls, DEL, the line and
 * paragraph separators, and the bidirectional overrides and isolates.
 */
export const isLineBreaking = (code: number) =>
  code < 0x20 ||
  (code >= 0x7f && code <= 0x9f) ||
  code === 0x2028 ||
  code === 0x2029 ||
  (code >= 0x202a && code <= 0x202e) ||
  (code >= 0x2066 && code <= 0x2069);

/**
 * The judge's sentence as a shared row may carry it (one line of `DESK_LIMITS.runLine` bytes), or
 * null when it does not fit; a row then goes with no reason.
 */
export const readReason = (text: string): string | null => {
  const reason = text.trim();
  if (reason.length === 0 || encoder.encode(reason).length > DESK_LIMITS.runLine) return null;
  for (let index = 0; index < reason.length; index += 1) {
    if (isLineBreaking(reason.charCodeAt(index))) return null;
  }
  return reason;
};
