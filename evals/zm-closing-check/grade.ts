import type { Case } from "./cases.ts";

export { caseFails } from "../zm-shared/claudeJudge.ts";

/**
 * A sample passes when `asksOwner` matches the case, a wait is named exactly when one was
 * promised (words in `waitsOn` count, an empty or missing field means no wait), and `sameNeed`
 * is true exactly when the case still waits on its earlier card.
 */
export const grade = (
  entry: Pick<Case, "waits" | "asks" | "same">,
  verdict: { readonly asksOwner: boolean; readonly waitsOn?: string; readonly sameNeed?: boolean },
) => {
  const named = (verdict.waitsOn ?? "").trim().length > 0;
  const same = verdict.sameNeed === true;
  return {
    named,
    pass:
      named === entry.waits && verdict.asksOwner === entry.asks && same === (entry.same ?? false),
  };
};
