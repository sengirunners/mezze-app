// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- a git-only CLI run by zm-ci.
// Builds the published tree (publish-paths.ts) into a fresh directory with no git history, then
// installs, typechecks and runs check:changed there, so a kept file that still names a dropped path
// fails before the publish does. check:changed reads a diff, so the directory is committed twice:
// first without the probe files (kept files that name a dropped path, the replaced files, the
// root configs), then with them; the probes are what check:changed sees as changed.
//   node packages/zm-fork/src/clean-clone.ts [--dir <empty dir>] [--keep] [--only <step>[,<step>...]]
// Steps: tree, prune (publish-prune.ts: package files after the drop), install, typecheck, check,
// scripts (the .github/scripts tests, which check:changed runs only for a changed script). Needs `vp` on PATH, like zm-ci.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  DROPPED,
  PRIVATE_ONLY,
  publishedFiles,
  publishPlan,
  REPLACED,
  type PublishedFile,
} from "./publish-paths.ts";
import { prunePublishedTree } from "./publish-prune.ts";

/** Root files whose change makes check:changed look at the whole workspace. */
const ROOT_PROBES = [
  "package.json",
  "pnpm-workspace.yaml",
  "pnpm-lock.yaml",
  "knip.jsonc",
  "vite.config.ts",
  "tsconfig.base.json",
];
/** Vendored read-only references; they name nothing of ours and hold thousands of files. */
const NOT_PROBED = [".repos/"];
const STEPS = ["tree", "prune", "install", "typecheck", "check", "scripts"] as const;
type Step = (typeof STEPS)[number];

/** Copies the files; returns the published paths it wrote (a submodule's directory is not a file). */
export function copyTree(
  repoRoot: string,
  files: ReadonlyArray<PublishedFile>,
  dest: string,
): ReadonlyArray<PublishedFile> {
  const written: PublishedFile[] = [];
  for (const file of files) {
    const { path, source } = file;
    const from = NodePath.join(repoRoot, source);
    const to = NodePath.join(dest, path);
    const stat = NodeFS.lstatSync(from, { throwIfNoEntry: false });
    if (stat === undefined) continue; // a sparse checkout without that file
    if (stat.isSymbolicLink()) {
      NodeFS.mkdirSync(NodePath.dirname(to), { recursive: true });
      NodeFS.symlinkSync(NodeFS.readlinkSync(from), to);
      written.push(file);
    } else if (stat.isFile()) {
      NodeFS.mkdirSync(NodePath.dirname(to), { recursive: true });
      NodeFS.copyFileSync(from, to);
      NodeFS.chmodSync(to, stat.mode & 0o777);
      written.push(file);
    }
  }
  return written;
}

/** What a kept file says when it names a dropped path: the path, a dropped workflow by name, a private-only file. */
export function droppedNeedles(droppedFiles: ReadonlyArray<string>): ReadonlyArray<string> {
  return [
    ...DROPPED.map((entry) => entry.path),
    ...droppedFiles
      .filter((file) => file.startsWith(".github/workflows/"))
      .map((file) => `workflows/${NodePath.basename(file)}`),
    ...PRIVATE_ONLY.map((entry) => NodePath.basename(entry.path)),
  ];
}

/** Kept files whose text names a dropped path (markdown aside: prose about a path breaks nothing). */
export function filesNamingDroppedPaths(
  dest: string,
  files: ReadonlyArray<PublishedFile>,
  dropped: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return files
    .map((file) => file.path)
    .filter(
      (path) => !NOT_PROBED.some((prefix) => path.startsWith(prefix)) && !path.endsWith(".md"),
    )
    .filter((path) => {
      const full = NodePath.join(dest, path);
      const stat = NodeFS.lstatSync(full, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.size > 2 * 1024 * 1024) return false;
      const buffer = NodeFS.readFileSync(full);
      return (
        !buffer.subarray(0, 8000).includes(0) && dropped.some((entry) => buffer.includes(entry))
      );
    });
}

const run = (cwd: string, command: string, args: ReadonlyArray<string>, label: string) => {
  console.log(`\n== clean clone: ${label}: ${command} ${args.join(" ")}`);
  // The tree's own vite-plus runs the tests; another checkout's vp on PATH would load a second vitest.
  const path = [NodePath.join(cwd, "node_modules/.bin"), process.env.PATH ?? ""].join(
    NodePath.delimiter,
  );
  const result = NodeChildProcess.spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, PATH: path },
  });
  if (result.status !== 0) {
    console.error(`clean-clone: ${label} failed (${result.status ?? result.signal}) in ${cwd}`);
    process.exit(1);
  }
};

const git = (cwd: string, ...args: string[]) =>
  NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  }).trim();

function main(argv: ReadonlyArray<string>) {
  const flag = (name: string) => {
    const at = argv.indexOf(name);
    return at < 0 ? undefined : argv[at + 1];
  };
  const only = (flag("--only")?.split(",") ?? STEPS) as ReadonlyArray<Step>;
  const unknown = only.filter((step) => !STEPS.includes(step));
  if (unknown.length > 0) {
    console.error(
      `clean-clone: unknown step ${unknown.join(", ")}; steps are ${STEPS.join(", ")}.`,
    );
    process.exit(1);
  }
  const repoRoot = NodePath.resolve(import.meta.dirname, "../../..");
  const dest = NodePath.resolve(
    flag("--dir") ??
      NodeFS.mkdtempSync(NodePath.join(process.env.RUNNER_TEMP ?? NodeOS.tmpdir(), "clean-clone-")),
  );
  if (NodeFS.existsSync(dest) && NodeFS.readdirSync(dest).length > 0) {
    console.error(`clean-clone: ${dest} is not empty.`);
    process.exit(1);
  }

  const tracked = git(repoRoot, "ls-files", "-z")
    .split("\0")
    .filter((file) => file !== "");
  NodeFS.mkdirSync(dest, { recursive: true });
  const files = copyTree(repoRoot, publishedFiles(tracked), dest);
  const needles = droppedNeedles(publishPlan(tracked).dropped);
  if (only.includes("prune")) prunePublishedTree(dest);
  const probes = new Set([
    ...filesNamingDroppedPaths(dest, files, needles),
    ...REPLACED.map((entry) => entry.path),
    ...ROOT_PROBES.filter((path) => NodeFS.existsSync(NodePath.join(dest, path))),
  ]);
  console.log(
    `clean-clone: ${files.length} files in ${dest}; ${probes.size} probes for check:changed.`,
  );

  // No history: one commit without the probes (the base), one with them.
  git(dest, "init", "-q", "-b", "main");
  for (const [key, value] of [
    ["user.email", "clean-clone@example.com"],
    ["user.name", "clean-clone"],
    ["core.autocrlf", "false"],
    ["commit.gpgsign", "false"],
    ["core.hooksPath", "/dev/null"],
  ] as const) {
    git(dest, "config", key, value);
  }
  const pathspecs = (command: ReadonlyArray<string>, paths: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync(
      "git",
      [...command, "--pathspec-from-file=-", "--pathspec-file-nul"],
      { cwd: dest, input: paths.join("\0"), maxBuffer: 256 * 1024 * 1024 },
    );
  const probed = [...probes].filter((path) => NodeFS.existsSync(NodePath.join(dest, path)));
  git(dest, "add", "-A", "-f");
  pathspecs(["rm", "-q", "--cached"], probed);
  git(dest, "commit", "-q", "-m", "base");
  const base = git(dest, "rev-parse", "HEAD");
  git(dest, "add", "-A", "-f");
  git(dest, "commit", "-q", "-m", "published tree");

  if (only.includes("install")) run(dest, "vp", ["install", "--frozen-lockfile"], "install");
  if (only.includes("install")) {
    run(dest, "vp", ["run", "--filter", "@t3tools/desktop", "ensure:electron"], "electron runtime");
  }
  // Type errors come from Oxlint's type-aware pass, through effect-tsgo for the Effect rules.
  if (only.includes("typecheck")) {
    run(dest, "vp", ["exec", "effect-tsgo", "vp", "check", "--no-fmt"], "typecheck");
  }
  if (only.includes("check"))
    run(dest, "node", ["scripts/check-changed.ts", base], "check:changed");
  if (only.includes("scripts")) {
    const scriptTests = NodeFS.readdirSync(NodePath.join(dest, ".github/scripts"))
      .filter((name) => name.endsWith(".test.cjs"))
      .map((name) => `.github/scripts/${name}`);
    run(dest, "node", ["--test", ...scriptTests], "github scripts tests");
  }

  if (!argv.includes("--keep") && flag("--dir") === undefined) {
    NodeFS.rmSync(dest, { recursive: true, force: true });
  }
  console.log(`\nclean-clone: ${only.join(", ")} passed on the published tree.`);
}

if (process.argv[1] === NodeURL.fileURLToPath(import.meta.url)) main(process.argv.slice(2));
