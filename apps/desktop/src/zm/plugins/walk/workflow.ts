// A finished browser walk sent to a thread's composer: no recording, just the walk folder's files
// picked the way Worm picks them, so a remote thread gets them as attachments.
import * as Schema from "effect/Schema";

import { handoffLine } from "../../walk/folder.ts";
import { isWalkDir } from "../../walk/WalkRecorder.ts";
import type { DesktopPlugin } from "../host.ts";
import { collectOutput } from "../worm/output.ts";

const decodeWalkOptions = Schema.decodeUnknownSync(
  Schema.Struct({ dir: Schema.String, ask: Schema.String, maxBytes: Schema.Number }),
);

export const walkPlugin: DesktopPlugin = {
  id: "walk",
  status: () => ({ ready: true }),
  start: async (options) => {
    const { dir, ask, maxBytes } = decodeWalkOptions(options);
    if (!isWalkDir(dir)) throw new Error("Mezze didn't make that walk.");
    const { files, skipped } = collectOutput(
      dir,
      { transcript: true, screenshots: true, video: false },
      maxBytes,
    );
    const attached =
      files.length > 0
        ? "\nThe folder is on my computer; its index, timelines, briefs, transcripts and screenshots are attached."
        : "";
    const text = `${handoffLine(dir, ask)}${attached}\n`;
    return {
      result: Promise.resolve({ text, files, skipped, folder: dir }),
      stop: () => undefined,
      cancel: () => undefined,
    };
  },
};
