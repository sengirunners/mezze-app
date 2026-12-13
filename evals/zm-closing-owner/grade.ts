import {
  type ClosingOwnerVerdict,
  closingOwnerRoute,
  type SimilarAsk,
} from "../../packages/zm-client/src/closingOwner.ts";

export { caseFails } from "../zm-shared/claudeJudge.ts";

/** What Z3 must do with the question: no card, a card for all owners, one for its person, or none because an open ask already asks it. */
export type Expect = "no_card" | "file" | "file_private" | { readonly covered: string };

/** A case passes when the verdict routes the question as expected; a hold never passes. */
export const grade = (
  entry: { readonly expect: Expect; readonly similar: ReadonlyArray<SimilarAsk> },
  verdict: ClosingOwnerVerdict,
) => {
  const route = closingOwnerRoute(verdict, entry.similar);
  const expect = entry.expect;
  if (expect === "no_card") return route.kind === "agent";
  if (expect === "file") return route.kind === "file" && !route.private;
  if (expect === "file_private") return route.kind === "file" && route.private;
  return route.kind === "covered" && route.id === expect.covered;
};

export const describeExpect = (expect: Expect) =>
  typeof expect === "string" ? expect : `covered by ${expect.covered}`;
