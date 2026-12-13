// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Tests the synchronous folder helpers against a temp directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  chapterSpans,
  createWalkDir,
  handoffLine,
  progressText,
  readWalkConfig,
} from "./folder.ts";

describe("walk folder", () => {
  it("splits chapters at each break, ignoring breaks within a second of either end", () => {
    expect(chapterSpans(1_000, 60_000, [])).toEqual([
      { n: 1, name: "walk", dir: "01-walk", startMs: 1_000, endMs: 60_000 },
    ]);
    expect(
      chapterSpans(1_000, 60_000, [1_500, 20_000, 59_500]).map((c) => [c.dir, c.startMs, c.endMs]),
    ).toEqual([
      ["01-part-1", 1_000, 20_000],
      ["02-part-2", 20_000, 60_000],
    ]);
  });

  it("reserves a new folder when one already has that minute and topic", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-walk-"));
    const when = new Date(2026, 10, 4, 9, 5);
    const first = createWalkDir(root, "Shifts · Schedule!", when);
    const second = createWalkDir(root, "Shifts · Schedule!", when);
    expect(NodePath.basename(first)).toBe("2026-11-04-0905-shifts-schedule");
    expect(NodePath.basename(second)).toBe("2026-11-04-0905-shifts-schedule-2");
    NodeFS.rmSync(root, { recursive: true, force: true });
  });

  it("reads worm's output folder and speakers, with worm's defaults", () => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-walk-home-"));
    expect(readWalkConfig(home)).toEqual({
      outDir: NodePath.join(home, "Movies/ux-walk"),
      speakers: [],
    });
    NodeFS.mkdirSync(NodePath.join(home, ".config/ux-walk"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(home, ".config/ux-walk/config.json"),
      JSON.stringify({ outDir: "~/walks", me: "Ivo Example" }),
    );
    expect(readWalkConfig(home)).toEqual({
      outDir: NodePath.join(home, "walks"),
      speakers: ["Ivo Example"],
    });
    NodeFS.rmSync(home, { recursive: true, force: true });
  });

  it("hands off with Worm's line and says the engine's steps plainly", () => {
    expect(handoffLine("/w/2026-11-04-0905-x", "  file   the bugs ")).toBe(
      "/ux-walk /w/2026-11-04-0905-x file the bugs",
    );
    expect(progressText("[01-walk] transcribing (ElevenLabs)")).toBe("Transcribing your narration");
    expect(progressText("Copied to the clipboard")).toBeNull();
  });
});
