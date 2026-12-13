/**
 * What an agent run is sent: the task's prompt with the skills its file names and the `done:`
 * conditions its last message must answer. Model-facing: evals/zm-automation-done covers it.
 */
const DONE_INSTRUCTION =
  "When you finish, check each condition against what you actually did in this run. End your final message with one line: `DONE: yes` if every condition holds, or `DONE: no (<the condition that does not hold, and why>)`.";

/** Whether a run's message asked for a `DONE:` line, whatever the task's file says now. */
export const asksForDone = (sent: string | null): boolean =>
  sent !== null && sent.includes(DONE_INSTRUCTION);

export function runPrompt(
  prompt: string,
  meta: { readonly skills: ReadonlyArray<string>; readonly done: ReadonlyArray<string> },
): string {
  const parts: Array<string> = [];
  if (meta.skills.length > 0)
    parts.push(`Use these skills for this task: ${meta.skills.join(", ")}.`);
  parts.push(prompt);
  if (meta.done.length > 0) {
    parts.push(
      [
        "This run is checked against these done conditions:",
        ...meta.done.map((line) => `- ${line}`),
        DONE_INSTRUCTION,
      ].join("\n"),
    );
  }
  return parts.join("\n\n");
}

export type DoneVerdict =
  | { readonly done: true }
  | { readonly done: false; readonly reason: string };

/** Reads the last `DONE:` line of a run's final message. */
export function readDone(text: string | null): DoneVerdict {
  const lines = (text ?? "").split("\n").map((line) => line.trim().replace(/^[*_`]+|[*_`]+$/g, ""));
  const answer = lines.findLast((line) => /^DONE:/i.test(line));
  if (answer === undefined) {
    return { done: false, reason: "The run's last message did not say whether it was done." };
  }
  const rest = answer.replace(/^DONE:[\s*_`]*/i, "");
  if (/^yes\b/i.test(rest)) return { done: true };
  const why = rest
    .replace(/^no\b\s*/i, "")
    .replace(/^\((.*)\)$/s, "$1")
    .trim();
  return { done: false, reason: why === "" ? "The run said it was not done." : `Not done: ${why}` };
}
