// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- a CLI run by zm-ci and the publish.
// What dropping paths leaves behind in a package manager's files, removed from a copy of the
// published tree: dev dependencies and scripts that only a dropped file used, patches for packages only a
// dropped workspace used, and the lockfile's entries for those workspaces. Private main keeps all of
// them, so upstream merges stay conflict-free; run this on the copy, never on private main.
//   node packages/zm-fork/src/publish-prune.ts <published tree dir>     needs `vp` on PATH; give the dir as an absolute path
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export interface PrunedDependency {
  /** The package.json, relative to the tree root. */
  readonly file: string;
  readonly name: string;
  readonly reason: string;
}

export const PRUNED_DEV_DEPENDENCIES: ReadonlyArray<PrunedDependency> = [
  {
    file: "package.json",
    name: "@coderabbitai/config",
    reason: "read only by .coderabbit.config.ts",
  },
  {
    file: "apps/web/package.json",
    name: "@vercel/config",
    reason: "read only by apps/web/vercel.ts",
  },
];

/** Scripts of the root package.json that only run a dropped path. */
export const PRUNED_SCRIPTS: ReadonlyArray<PrunedDependency> = [
  { file: "package.json", name: "release:smoke", reason: "runs scripts/release-smoke.ts" },
  { file: "package.json", name: "dev:marketing", reason: "filters to the dropped marketing app" },
  { file: "package.json", name: "start:marketing", reason: "filters to the dropped marketing app" },
  { file: "package.json", name: "build:marketing", reason: "filters to the dropped marketing app" },
];

/** Removes `"name": "..."` from a package.json's dependency or script table, keeping its formatting. */
export function withoutDependency(text: string, name: string): string {
  const quoted = JSON.stringify(name).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const entry = new RegExp(`^\\s*${quoted}\\s*:\\s*"[^"]*",?\\s*$`);
  const lines = text.split("\n").filter((line) => !entry.test(line));
  // A table's last entry may leave a comma before its closing brace; only that line is touched.
  return lines
    .map((line, index) => {
      const next = lines[index + 1];
      return next !== undefined && next.trimStart().startsWith("}")
        ? line.replace(/,(\s*)$/, "$1")
        : line;
    })
    .join("\n");
}

/** The `name@version` entries pnpm names in an unused-patch error. */
export function unusedPatches(output: string): ReadonlyArray<string> {
  const match = /patches were not used: ([^\n]+)/.exec(output);
  return match
    ? match[1]!
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "")
    : [];
}

/** Drops each patch from pnpm-workspace.yaml's patchedDependencies and deletes its file. */
export function dropPatches(root: string, entries: ReadonlyArray<string>) {
  const workspaceFile = NodePath.join(root, "pnpm-workspace.yaml");
  const lines = NodeFS.readFileSync(workspaceFile, "utf8").split("\n");
  const kept = lines.filter((line) => {
    const key = /^\s+"?([^":]+@[^":\s]+)"?:\s*(\S+)\s*$/.exec(line);
    if (!key || !entries.includes(key[1]!)) return true;
    NodeFS.rmSync(NodePath.join(root, key[2]!), { force: true });
    return false;
  });
  NodeFS.writeFileSync(workspaceFile, kept.join("\n"));
  return lines.length - kept.length;
}

export function prunePublishedTree(root: string) {
  for (const { file, name } of [...PRUNED_DEV_DEPENDENCIES, ...PRUNED_SCRIPTS]) {
    const path = NodePath.join(root, file);
    if (!NodeFS.existsSync(path)) continue;
    const text = NodeFS.readFileSync(path, "utf8");
    const pruned = withoutDependency(text, name);
    // An entry that no longer matches would ship; upstream changed its shape, so fix the table.
    if (pruned === text)
      throw new Error(`publish-prune: ${file} has no "${name}" entry to remove.`);
    NodeFS.writeFileSync(path, pruned);
  }
  // Regenerate the lockfile without the dropped workspaces; pnpm refuses while a patch has no user.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const result = NodeChildProcess.spawnSync(
      "vp",
      ["install", "--lockfile-only", "--ignore-scripts"],
      { cwd: root, encoding: "utf8" },
    );
    const output = `${result.stdout}${result.stderr}`;
    if (result.status === 0) return;
    const unused = unusedPatches(output);
    if (unused.length === 0 || dropPatches(root, unused) === 0) {
      console.error(output);
      throw new Error("publish-prune: the lockfile could not be regenerated");
    }
    console.log(`publish-prune: dropped unused patches ${unused.join(", ")}`);
  }
  throw new Error("publish-prune: patches kept turning up unused");
}

if (process.argv[1] === NodeURL.fileURLToPath(import.meta.url)) {
  const root = process.argv[2];
  if (root === undefined) {
    console.error("usage: publish-prune.ts <published tree dir>");
    process.exit(1);
  }
  prunePublishedTree(NodePath.resolve(root));
  console.log("publish-prune: done.");
}
