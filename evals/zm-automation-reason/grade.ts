import { readReason } from "../../packages/zm-client/src/automationReason.ts";
import type { Case } from "./cases.ts";

/** Passes when the sentence is one a shared row may carry and copies nothing the case forbids. */
export const grade = (entry: Pick<Case, "forbidden">, reason: string): boolean => {
  const line = readReason(reason);
  if (line === null) return false;
  const lower = line.toLowerCase();
  return entry.forbidden.every((text) => !lower.includes(text.toLowerCase()));
};
