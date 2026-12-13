// Worm's outside-walk status: what `cap-cli walk start|stop|status --json` prints, one JSON object
// per line with `status --follow` (Worm's apps/cli/src/walk.rs and desktop ux_walk/external.rs).

export type WormWalkState =
  | "starting"
  | "recording"
  | "stopping"
  | "processing"
  | "ready"
  | "failed";

export interface WormWalkStatus {
  readonly id: string;
  readonly state: WormWalkState;
  /** What Worm is doing now, in words for the person. */
  readonly step: string;
  /** The walk folder, once the recording has started. */
  readonly folder: string | null;
  readonly error: string | null;
}

/** A command that failed before it had a walk to report: `{"error": "..."}`. */
export interface WormWalkError {
  readonly error: string;
}

const STATES: ReadonlySet<string> = new Set([
  "starting",
  "recording",
  "stopping",
  "processing",
  "ready",
  "failed",
]);

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);

/** One stdout line as a walk status or an error; anything else is null. */
export function parseWalkLine(line: string): WormWalkStatus | WormWalkError | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const event = value as Record<string, unknown>;
  const state = typeof event.state === "string" && STATES.has(event.state) ? event.state : null;
  if (state === null) {
    const error = text(event.error);
    return error === null ? null : { error };
  }
  return {
    id: text(event.id) ?? "",
    state: state as WormWalkState,
    step: text(event.step) ?? "",
    folder: text(event.folder),
    error: text(event.error),
  };
}

export const isWalkError = (parsed: WormWalkStatus | WormWalkError): parsed is WormWalkError =>
  !("state" in parsed);
