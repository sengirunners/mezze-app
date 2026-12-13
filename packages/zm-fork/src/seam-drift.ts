// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- a git-only CLI that runs before and without Effect.
// Reports how this fork differs from upstream T3 Code, against ZM-SEAMS.md:
//   node packages/zm-fork/src/seam-drift.ts [--base <upstream ref>]
// Exit 1 when an upstream file changed without a listed seam, a listed seam lost its anchor
// (a merge dropped our line), or upstream created a path we claim as a brick.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { driftReport, isBrick, parseSeamsDoc } from "./seams.ts";

const git = (...args: string[]) =>
  NodeChildProcess.execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).trim();

const refExists = (ref: string) => {
  try {
    git("rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
    return true;
  } catch {
    return false;
  }
};

const baseArg = process.argv.indexOf("--base");
const base =
  baseArg !== -1
    ? process.argv[baseArg + 1]!
    : ["upstream/main", "origin/upstream-main", "upstream-main"].find(refExists);
if (base === undefined || !refExists(base)) {
  console.error("seam-drift: no upstream ref found; pass --base <ref>.");
  process.exit(2);
}

const root = git("rev-parse", "--show-toplevel");
const doc = parseSeamsDoc(NodeFS.readFileSync(NodePath.join(root, "ZM-SEAMS.md"), "utf8"));
const mergeBase = git("merge-base", base, "HEAD");

// Working tree against the last upstream commit we merged, so uncommitted seams count too.
const numstat = git("diff", "--numstat", "--no-renames", mergeBase)
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    const [added, removed, file] = line.split("\t");
    return { file: file!, added: Number(added) || 0, removed: Number(removed) || 0 };
  });
const untracked = git("ls-files", "--others", "--exclude-standard", "--full-name")
  .split("\n")
  .filter(Boolean);
const changedFiles = [...new Set([...numstat.map((entry) => entry.file), ...untracked])];

const report = driftReport({
  doc,
  changedFiles,
  readFile: (file) => {
    const path = NodePath.join(root, file);
    return NodeFS.existsSync(path) ? NodeFS.readFileSync(path, "utf8") : null;
  },
});

const upstreamFiles = git("ls-tree", "-r", "--name-only", base).split("\n");
const collisions = upstreamFiles.filter((file) => isBrick(doc.bricks, file));

console.log(`seam-drift: ${base} (merge base ${mergeBase.slice(0, 10)}) -> working tree\n`);
const seamFiles = [...new Set(doc.seams.map((seam) => seam.file))];
let total = 0;
for (const file of seamFiles) {
  const entry = numstat.find((candidate) => candidate.file === file);
  const lines = entry ? entry.added + entry.removed : 0;
  total += file === "pnpm-lock.yaml" ? 0 : lines;
  console.log(`  ${entry ? `+${entry.added} -${entry.removed}` : "unchanged"}\t${file}`);
}
console.log(`\n  ${seamFiles.length} seam files, ${total} changed lines outside pnpm-lock.yaml`);

const problems = [
  ...report.unlisted.map((file) => `unlisted change to an upstream file: ${file}`),
  ...report.lost.map((seam) => `seam lost its anchor ${JSON.stringify(seam.anchor)}: ${seam.file}`),
  ...collisions.map((file) => `upstream now has a path we claim as a brick: ${file}`),
];
for (const file of report.stale) console.log(`  warning: listed seam has no change: ${file}`);
if (problems.length > 0) {
  console.error(`\n${problems.map((problem) => `error: ${problem}`).join("\n")}`);
  console.error("\nList each seam in ZM-SEAMS.md, or move the change into a brick.");
  process.exit(1);
}
console.log("\nseam-drift: ok");
