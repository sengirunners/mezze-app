// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Synchronous folder helpers for WalkRecorder, outside any Effect runtime.
// The walk folder in the layout Worm's recorder writes (its engine's src/naming.mjs), so Worm's
// engine and harbor's ux-walk skill read it unchanged.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export interface WalkConfig {
  readonly outDir: string;
  readonly speakers: ReadonlyArray<string>;
}

const expandHome = (value: string, home: string) => value.replace(/^~(?=\/|$)/, home);

/** Worm's shared settings file; Worm's engine reads the rest (transcriber, glossary, brief). */
export function readWalkConfig(home = NodeOS.homedir()): WalkConfig {
  let config: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(
      NodeFS.readFileSync(NodePath.join(home, ".config", "ux-walk", "config.json"), "utf8"),
    );
    if (parsed && typeof parsed === "object") config = parsed as Record<string, unknown>;
  } catch {}
  const list = (value: unknown) =>
    String(typeof value === "string" ? value : "")
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
  const speakers = list(config.speakers);
  const me = typeof config.me === "string" && config.me.trim() ? [config.me.trim()] : [];
  return {
    outDir: expandHome(
      typeof config.outDir === "string" && config.outDir.trim()
        ? config.outDir.trim()
        : "~/Movies/ux-walk",
      home,
    ),
    speakers: speakers.length > 0 ? speakers : me,
  };
}

const slug = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
const pad = (n: number) => String(n).padStart(2, "0");
const stamp = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
const chapterDirName = (n: number, name: string) => `${pad(n)}-${slug(name) || "part"}`;

/** Reserved atomically: a same-minute walk never lands in an earlier one's folder. */
export function createWalkDir(outDir: string, topic: string, date: Date): string {
  NodeFS.mkdirSync(outDir, { recursive: true });
  const base = `${stamp(date)}-${slug(topic) || "walk"}`;
  for (let n = 1; ; n++) {
    const dir = NodePath.join(outDir, n === 1 ? base : `${base}-${n}`);
    try {
      NodeFS.mkdirSync(dir);
      return dir;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

/** The line Worm hands to Claude; harbor's ux-walk skill triggers on it. */
export const handoffLine = (dir: string, ask?: string) => {
  const words = ask?.replace(/\s+/g, " ").trim();
  return `/ux-walk ${dir}${words ? ` ${words}` : ""}`;
};

export interface ChapterSpan {
  readonly n: number;
  readonly name: string;
  readonly dir: string;
  readonly startMs: number;
  readonly endMs: number;
}

/** Chapter 1 starts with the media; each "new chapter" starts the next one. */
export function chapterSpans(
  mediaStartMs: number,
  endMs: number,
  breaks: ReadonlyArray<number>,
): ChapterSpan[] {
  const starts = [
    mediaStartMs,
    ...breaks.filter((at) => at > mediaStartMs + 1000 && at < endMs - 1000),
  ];
  return starts.map((startMs, i) => {
    const n = i + 1;
    const name = n === 1 && starts.length === 1 ? "walk" : `part ${n}`;
    return { n, name, dir: chapterDirName(n, name), startMs, endMs: starts[i + 1] ?? endMs };
  });
}

export function sessionRecord(input: {
  readonly dir: string;
  readonly topic: string;
  readonly url: string | null;
  readonly startedAt: number;
  readonly speakers: ReadonlyArray<string>;
  readonly chapters: ReadonlyArray<ChapterSpan>;
  readonly ask?: string;
}) {
  return {
    topic: input.topic,
    url: input.url,
    mode: "z3-browser",
    dir: input.dir,
    startedAt: new Date(input.startedAt).toISOString(),
    speakers: input.speakers,
    chapters: input.chapters.map((chapter) => ({
      n: chapter.n,
      name: chapter.name,
      dir: chapter.dir,
      startMs: chapter.startMs,
      endMs: chapter.endMs,
      status: "processing",
    })),
    ...(input.ask?.trim() ? { ask: input.ask.trim() } : {}),
  };
}

export function chapterRecord(input: {
  readonly chapter: ChapterSpan;
  readonly topic: string;
  readonly url: string | null;
  readonly speakers: ReadonlyArray<string>;
  readonly audioOnly: boolean;
}) {
  return {
    n: input.chapter.n,
    name: input.chapter.name,
    topic: input.topic,
    url: input.url,
    startMs: input.chapter.startMs,
    endMs: input.chapter.endMs,
    ...(input.speakers.length > 0 ? { speakers: input.speakers } : {}),
    actions: "../actions.jsonl",
    ...(input.audioOnly ? { video: "audio.m4a" } : {}),
  };
}

/** Worm's engine `process` output, in plain words for the walk panel. */
export function progressText(line: string): string | null {
  const step = /^\[[^\]]+\]\s+(.*)$/.exec(line.trim())?.[1] ?? "";
  if (/^extracting audio/.test(step)) return "Preparing the audio";
  if (/^grabbing/.test(step)) return "Taking screenshots";
  if (/^transcribing/.test(step)) return "Transcribing your narration";
  if (/^writing brief/.test(step)) return "Writing the brief";
  if (/sections|timeline/.test(step)) return "Building the timeline";
  return null;
}
