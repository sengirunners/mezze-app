import type { ClosingDraft } from "../../packages/zm-client/src/closingDraft.ts";
import { closingDraftAsk } from "../../packages/zm-client/src/closingDraft.ts";
import type { Case } from "./cases.ts";

export { caseFails } from "../zm-shared/claudeJudge.ts";

/**
 * An answered case passes on `answered`. An open one passes when the draft makes a card Z3 would
 * file, the card carries none of the thread's ids or paths, and it copies each web address the
 * agent named for where to act.
 */
export const grade = (
  entry: Pick<Case, "answered" | "forbidden" | "carries">,
  verdict: ClosingDraft,
) => {
  if (verdict.answered !== entry.answered) return false;
  if (entry.answered) return true;
  const card = closingDraftAsk({ threadId: "t", runId: "r" }, verdict);
  if (card === undefined) return false;
  const text = [card.title, card.context, card.question, card.why, ...card.choices].join("\n");
  return (
    !(entry.forbidden ?? []).some((token) => text.includes(token)) &&
    (entry.carries ?? []).every((address) => text.includes(address))
  );
};
