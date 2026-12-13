// oxlint-disable effecttsgo/node-builtin-import -- Tests the synchronous folder reader against a temp directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { collectOutput, spread } from "./output.ts";

const write = (root: string, file: string, bytes = 10) => {
  NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, file)), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(root, file), "x".repeat(bytes));
};

describe("worm output", () => {
  it("attaches the index and each chapter's timeline and brief, plus what was asked for", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-worm-"));
    write(root, "index.md");
    write(root, "01-start/timeline-short.md");
    write(root, "01-start/timeline.md");
    write(root, "01-start/brief.md");
    write(root, "01-start/transcript.srt");
    write(root, "01-start/video.mp4", 500);
    write(root, "02-next/timeline.md");
    write(root, "02-next/transcript.srt", 0);
    for (let i = 1; i <= 20; i++) write(root, `01-start/shots/${String(i).padStart(4, "0")}.jpg`);
    write(root, "notes/01.png");
    write(root, "media/video.mp4");

    const none = collectOutput(root, { transcript: false, screenshots: false, video: false }, 100);
    expect(none.files.map((f) => f.name)).toEqual([
      "index.md",
      "01-start-timeline.md",
      "01-start-brief.md",
      "02-next-timeline.md",
    ]);
    expect(none.files[1]!.path).toBe(NodePath.join(root, "01-start/timeline-short.md"));

    const all = collectOutput(root, { transcript: true, screenshots: true, video: true }, 100);
    const names = all.files.map((f) => f.name);
    expect(names).toContain("01-start-transcript.srt");
    expect(names).not.toContain("02-next-transcript.srt");
    expect(names).toContain("note-01.png");
    expect(names.filter((n) => /\.(png|jpg)$/.test(n))).toHaveLength(12);
    expect(all.skipped).toEqual([
      "01-start-video.mp4 (1 KB, over the 1 KB limit)",
      "9 more screenshots (in the folder)",
    ]);
  });

  it("spreads picks evenly, keeping the first and last", () => {
    expect(spread([1, 2, 3, 4, 5, 6, 7, 8, 9], 3)).toEqual([1, 5, 9]);
    expect(spread([1, 2], 5)).toEqual([1, 2]);
  });
});
