export const Z3_WALK_START_CHANNEL = "z3:walk-start";
export const Z3_WALK_NOTE_CHANNEL = "z3:walk-note";
export const Z3_WALK_NOTE_TEXT_CHANNEL = "z3:walk-note-text";
export const Z3_WALK_CHAPTER_CHANNEL = "z3:walk-chapter";
export const Z3_WALK_FINISH_CHANNEL = "z3:walk-finish";
export const Z3_WALK_DISCARD_CHANNEL = "z3:walk-discard";
export const Z3_WALK_OPEN_CHANNEL = "z3:walk-open";
export const Z3_WALK_EVENT_CHANNEL = "z3:walk-event";

export interface Z3WalkFinishInput {
  readonly walkId: string;
  /** The browser recording, saved by the preview recorder; `startedAt` is its first frame. */
  readonly video: {
    readonly path: string;
    readonly mimeType: string;
    readonly startedAt: number;
  } | null;
  readonly audio: {
    readonly data: Uint8Array;
    readonly mimeType: string;
    readonly startedAt: number;
  } | null;
}

export type Z3WalkEvent =
  | { readonly walkId: string; readonly type: "note"; readonly noteId: number }
  | { readonly walkId: string; readonly type: "chapter"; readonly chapter: number }
  | { readonly walkId: string; readonly type: "progress"; readonly step: string }
  | {
      readonly walkId: string;
      readonly type: "done";
      readonly status: "ready" | "no-transcript" | "needs-setup" | "failed";
      readonly message?: string;
    };

/** `window.z3Walk` in the desktop renderer. */
export interface Z3WalkBridge {
  readonly start: (
    webContentsId: number,
    threadId: string,
  ) => Promise<{ walkId: string; dir: string; startedAt: number; evidence: boolean }>;
  readonly note: (walkId: string) => Promise<{ noteId: number }>;
  readonly noteText: (walkId: string, noteId: number, text: string) => Promise<void>;
  readonly chapter: (walkId: string) => Promise<{ chapter: number }>;
  readonly finish: (input: Z3WalkFinishInput) => Promise<{ dir: string; prompt: string }>;
  readonly discard: (walkId: string) => Promise<void>;
  readonly open: (dir: string, what: "report" | "folder") => Promise<void>;
  readonly onEvent: (listener: (event: Z3WalkEvent) => void) => () => void;
}
