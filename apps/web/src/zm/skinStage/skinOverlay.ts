// One-shot full-window moments: the play intro and a finished turn's parade.
export type SkinMoment =
  | {
      readonly id: number;
      readonly kind: "intro";
      readonly themeId: string;
      /** A promotion's words in place of the skin's title and oath. */
      readonly headline?: string;
      readonly line?: string;
    }
  | {
      readonly id: number;
      readonly kind: "parade";
      readonly themeId: string;
      readonly cheer: string;
    };

let moments: ReadonlyArray<SkinMoment> = [];
let nextId = 1;
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of listeners) listener();
};

export const skinMoments = () => moments;

export function subscribeSkinMoments(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  );
}

type NewMoment = SkinMoment extends infer M
  ? M extends SkinMoment
    ? Omit<M, "id">
    : never
  : never;

// Moments waiting for one of their kind to finish (a rank's recap, promotion and medal in a row).
let queued: ReadonlyArray<NewMoment> = [];

/** Shows `moment`, replacing one of its kind on screen; `queue` waits for that one instead. */
export function showSkinMoment(moment: NewMoment, options?: { readonly queue?: boolean }): void {
  if (prefersReducedMotion()) return;
  if (options?.queue && moments.some((current) => current.kind === moment.kind)) {
    queued = [...queued, moment];
    return;
  }
  const id = nextId++;
  const next = { ...moment, id } as SkinMoment;
  moments = [...moments.filter((current) => current.kind !== moment.kind), next];
  emit();
}

export function endSkinMoment(id: number): void {
  const ended = moments.find((moment) => moment.id === id);
  if (!ended) return;
  moments = moments.filter((moment) => moment.id !== id);
  const waiting = queued.find((moment) => moment.kind === ended.kind);
  if (waiting) {
    queued = queued.filter((moment) => moment !== waiting);
    moments = [...moments, { ...waiting, id: nextId++ } as SkinMoment];
  }
  emit();
}
