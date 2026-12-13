import type { ZmProblem } from "./schema.ts";

/**
 * One plain sentence per failure; zm's own words stay behind "Details". A failure that is not a
 * ZmError means the server never ran the zm handler: it is upstream T3 Code, not Z3.
 */
export type ZmFailure =
  | { readonly kind: "not-z3" }
  | { readonly kind: "plain"; readonly sentence: string; readonly detail: string | null };

const zmError = (failure: unknown) =>
  typeof failure === "object" &&
  failure !== null &&
  (failure as { readonly _tag?: unknown })._tag === "ZmError"
    ? (failure as { readonly reason?: unknown; readonly message?: unknown })
    : null;

export function zmFailure(failure: unknown): ZmFailure {
  const error = zmError(failure);
  if (!error) return { kind: "not-z3" };
  const detail = typeof error.message === "string" ? error.message : null;
  if (error.reason === "not_installed") {
    return { kind: "plain", sentence: "Mezze on your Mac can't find zm.", detail };
  }
  return { kind: "plain", sentence: "Mezze couldn't reach zm just now.", detail };
}

/**
 * A choose that never reached zm's answer, naming the environment it went to when known; zm's own refusals
 * arrive already in plain words.
 */
export function zmAnswerFailure(failure: unknown, host = "zm"): ZmProblem {
  const error = zmError(failure);
  const detail =
    error && typeof error.message === "string"
      ? error.message
      : failure instanceof Error
        ? failure.message
        : undefined;
  return {
    message: `Mezze can't reach ${host} right now. Try again in a minute.`,
    action: "retry",
    ...(detail ? { detail } : {}),
  };
}
