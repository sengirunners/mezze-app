// Pure parsing and classification for seam-drift.ts; ZM-SEAMS.md is the source of truth.

export interface Seam {
  readonly file: string;
  readonly anchor: string;
}

export interface SeamsDoc {
  readonly bricks: readonly string[];
  readonly seams: readonly Seam[];
}

const between = (text: string, name: string): string => {
  const start = text.indexOf(`<!-- ${name} -->`);
  const end = text.indexOf(`<!-- /${name} -->`);
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`ZM-SEAMS.md is missing its <!-- ${name} --> ... <!-- /${name} --> block.`);
  }
  return text.slice(start, end);
};

const codeSpans = (line: string) => [...line.matchAll(/`([^`]+)`/g)].map((match) => match[1]!);

export function parseSeamsDoc(text: string): SeamsDoc {
  const bricks = between(text, "zm-bricks")
    .split("\n")
    .filter((line) => line.trimStart().startsWith("- "))
    .flatMap((line) => codeSpans(line).slice(0, 1));
  const seams = between(text, "zm-seams")
    .split("\n")
    .filter((line) => line.trimStart().startsWith("|"))
    // GFM table cells escape a literal pipe as \|, even inside code spans.
    .map((line) => line.split(/(?<!\\)\|/).slice(1, -1))
    .filter((cells) => cells.length >= 2 && cells[0]!.includes("`"))
    .map((cells) => ({
      file: codeSpans(cells[0]!)[0]!,
      anchor: (codeSpans(cells[1]!)[0] ?? "").replaceAll("\\|", "|"),
    }))
    .filter((seam) => seam.anchor.length > 0);
  return { bricks, seams };
}

/** `packages/zm-*` matches by prefix; anything else matches itself or, ending in `/`, its subtree. */
export function isBrick(bricks: readonly string[], file: string): boolean {
  return bricks.some((brick) =>
    brick.endsWith("*") || brick.endsWith("/")
      ? file.startsWith(brick.replace(/\*$/, ""))
      : file === brick,
  );
}

export interface DriftReport {
  /** Upstream files we changed that ZM-SEAMS.md does not list. */
  readonly unlisted: readonly string[];
  /** Listed seams whose anchor is gone from the file: a merge dropped our line. */
  readonly lost: readonly Seam[];
  /** Listed seam files with no change against upstream. */
  readonly stale: readonly string[];
}

export function driftReport(input: {
  readonly doc: SeamsDoc;
  readonly changedFiles: readonly string[];
  readonly readFile: (file: string) => string | null;
}): DriftReport {
  const seamFiles = new Set(input.doc.seams.map((seam) => seam.file));
  const changed = new Set(input.changedFiles);
  return {
    unlisted: input.changedFiles
      .filter((file) => !isBrick(input.doc.bricks, file) && !seamFiles.has(file))
      .toSorted(),
    lost: input.doc.seams.filter(
      (seam) => !(input.readFile(seam.file)?.includes(seam.anchor) ?? false),
    ),
    stale: [...seamFiles].filter((file) => !changed.has(file)).toSorted(),
  };
}
