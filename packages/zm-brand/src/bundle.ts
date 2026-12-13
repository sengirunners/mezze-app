// oxlint-disable effecttsgo/node-builtin-import -- a build step run by scripts/build-desktop-artifact.ts.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";

import { BrandEdits } from "./brand-map.ts";
import { rebrandSource } from "./source.ts";
import { isBrandedFile } from "./text.ts";
import { writeZ3WebAssets } from "./web-assets.ts";

const BUNDLE_FILE = /\.(?:mjs|cjs|js)$/;

function lineStarts(code: string): number[] {
  const starts = [0];
  for (let index = code.indexOf("\n"); index !== -1; index = code.indexOf("\n", index + 1)) {
    starts.push(index + 1);
  }
  return starts;
}

function rebrandBundleFile(file: string, repoRoot: string): boolean {
  const mapFile = `${file}.map`;
  // Without a map there is no telling first-party text from a dependency's; leave it.
  if (!NodeFS.existsSync(mapFile)) return false;
  const code = NodeFS.readFileSync(file, "utf8");
  const raw = NodeFS.readFileSync(mapFile, "utf8");
  const map = new TraceMap(raw, mapFile);
  const starts = lineStarts(code);
  const keepAt = (offset: number) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    const { source } = originalPositionFor(map, { line: low + 1, column: offset - starts[low]! });
    if (source === null) return true;
    const absolute = source.startsWith("file://") ? new URL(source).pathname : source;
    return !isBrandedFile(NodePath.relative(repoRoot, NodePath.resolve(absolute)));
  };
  const edits = new BrandEdits();
  const next = rebrandSource(code, file, keepAt, edits.record);
  if (next === null) return false;
  const updated = { ...JSON.parse(raw), mappings: edits.bundleMappings(map, starts) };
  NodeFS.writeFileSync(mapFile, JSON.stringify(updated));
  NodeFS.writeFileSync(file, next);
  return true;
}

/**
 * Rebrands the desktop main and server bundles in place after `vp run build:desktop`: the same
 * rules as the web and phone apps, only on text whose source map points at workspace source.
 * The web client under `client/` is skipped, as its Vite build already applied them, but gets
 * Z3's favicons and manifest back after upstream's brand assets replaced them.
 */
export function rebrandDesktopBundles(repoRoot: string): ReadonlyArray<string> {
  writeZ3WebAssets(NodePath.join(repoRoot, "apps/server/dist/client"));
  const changed: string[] = [];
  for (const dir of ["apps/desktop/dist-electron", "apps/server/dist"]) {
    const root = NodePath.join(repoRoot, dir);
    if (!NodeFS.existsSync(root)) continue;
    for (const entry of NodeFS.readdirSync(root, { recursive: true, encoding: "utf8" })) {
      if (!BUNDLE_FILE.test(entry) || entry.split(NodePath.sep)[0] === "client") continue;
      const file = NodePath.join(root, entry);
      if (rebrandBundleFile(file, repoRoot)) changed.push(NodePath.join(dir, entry));
    }
  }
  return changed;
}
