// oxlint-disable effecttsgo/node-builtin-import -- a maintainer script, run by hand on a Mac.
/**
 * Renders the Z3 icons every surface reads from the masters in ../assets:
 * `vp run --filter @t3tools/zm-brand render-assets` after replacing z3-universal-1024.png,
 * z3-macos-1024.png or a small z3-universal-<size>.png. Needs macOS `sips`. Commit what it writes.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { rebrandText } from "./text.ts";

const assets = NodeURL.fileURLToPath(new URL("../assets/", import.meta.url));
const repoRoot = NodeURL.fileURLToPath(new URL("../../../", import.meta.url));
const universal = NodePath.join(assets, "z3-universal-1024.png");
const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-assets-"));

function resize(source: string, width: number, height: number, target: string): string {
  NodeChildProcess.execFileSync(
    "sips",
    ["-s", "format", "png", "-z", String(height), String(width), source, "--out", target],
    {
      stdio: "ignore",
    },
  );
  return target;
}

// A drawn z3-universal-<size>.png wins over the 1024 master scaled down, whose detail is mush at 16-32 px.
function master(size: number): string {
  const small = NodePath.join(assets, `z3-universal-${size}.png`);
  return NodeFS.existsSync(small) ? small : universal;
}

/** An ICO of PNG images, which every current browser and Windows reads. */
function writeIco(target: string, sizes: ReadonlyArray<number>): void {
  const images = sizes.map((size) =>
    NodeFS.readFileSync(resize(master(size), size, size, NodePath.join(scratch, `${size}.png`))),
  );
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((image, index) => {
    const entry = 6 + 16 * index;
    const size = sizes[index]!;
    header.writeUInt8(size >= 256 ? 0 : size, entry);
    header.writeUInt8(size >= 256 ? 0 : size, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(image.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += image.length;
  });
  NodeFS.writeFileSync(target, Buffer.concat([header, ...images]));
}

const web = NodePath.join(assets, "web");
NodeFS.mkdirSync(web, { recursive: true });
resize(master(16), 16, 16, NodePath.join(web, "favicon-16x16.png"));
resize(master(32), 32, 32, NodePath.join(web, "favicon-32x32.png"));
resize(universal, 180, 180, NodePath.join(web, "apple-touch-icon.png"));
writeIco(NodePath.join(web, "favicon.ico"), [16, 24, 32, 48, 64]);
writeIco(NodePath.join(assets, "z3-windows.ico"), [16, 24, 32, 48, 64, 128, 256]);

// The DMG window: upstream's artwork with the Z3 wordmark and name.
const dmg = NodePath.join(assets, "dmg");
NodeFS.mkdirSync(dmg, { recursive: true });
const svg = NodePath.join(scratch, "dmg-background.svg");
NodeFS.writeFileSync(
  svg,
  rebrandText(
    NodeFS.readFileSync(
      NodePath.join(repoRoot, "apps/desktop/resources/dmg/dmg-background-latest.svg"),
      "utf8",
    ),
  ),
);
resize(svg, 640, 432, NodePath.join(dmg, "z3-dmg-background.png"));
resize(svg, 1280, 864, NodePath.join(dmg, "z3-dmg-background@2x.png"));

NodeFS.rmSync(scratch, { recursive: true, force: true });
