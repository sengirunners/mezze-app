// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- a git-only CLI run by zm-ci.
// The dropped-and-replaced paths list: what the public Mezze app tree leaves out of
// upstream's tree and what it swaps for ours. Private main keeps every upstream path, so upstream
// merges stay conflict-free; the publish step applies this list to the tree it copies. Kept code
// still reads `.github/scripts/` (check:changed), `.github/triage/` (the triage prompt), the app-link
// files (the mobile config test) and the Linux metainfo (the desktop build script).
//   node packages/zm-fork/src/publish-paths.ts          fails when an entry no longer matches
//   node packages/zm-fork/src/publish-paths.ts --list   prints the paths the publish leaves out
//   node packages/zm-fork/src/publish-paths.ts --refs   kept files that name a dropped path, which
//                                                       the publish must fix or drop first
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";

export interface Dropped {
  /** A file, or a directory ending in `/`. */
  readonly path: string;
  /** Paths under `path` that stay. */
  readonly keep?: string;
  readonly reason: string;
}

export interface Replaced {
  readonly path: string;
  /** A new file: private main has nothing at `path`, so the public tree gains it. */
  readonly adds?: true;
  /** Our version, kept in a brick so upstream's file merges untouched. */
  readonly from: string;
  readonly reason: string;
}

export const DROPPED: ReadonlyArray<Dropped> = [
  {
    path: ".github/workflows/",
    keep: ".github/workflows/zm-",
    reason: "T3's own CI, release and bot workflows; the fork's workflows are zm-*",
  },
  { path: ".github/actions/", reason: "used only by T3's workflows" },
  { path: ".github/VOUCHED.td", reason: "T3's list of vouched contributors" },
  { path: ".github/TRIAGE_EXEMPTIONS.td", reason: "T3's triage bot exemptions" },
  { path: ".github/pull_request_template.md", reason: "T3's PR checklist" },
  { path: ".github/readme/", reason: "T3 Code's README artwork" },
  { path: "infra/relay/", reason: "deploys T3 Connect's relay, a T3 hosted service" },
  { path: "apps/marketing/", reason: "the t3.codes website" },
  { path: "apps/docs/", reason: "the t3.codes/docs site, which only apps/marketing serves" },
  { path: "apps/web/vercel.ts", reason: "deploys app.t3.codes, T3's hosted web app" },
  { path: "packaging/aur/", reason: "T3 Code's Arch Linux package" },
  { path: ".agents/skills/contribution-triage/", reason: "T3's contribution policy bot" },
  { path: ".coderabbit.config.ts", reason: "T3's review bot config" },
  { path: ".macroscope/", reason: "T3's review bot config" },
  {
    path: "docs/zm/public/",
    reason: "drafts of the public root files; REPLACED puts each at its public path",
  },
];

export const REPLACED: ReadonlyArray<Replaced> = [
  {
    path: "README.md",
    from: "docs/zm/public/README.md",
    reason: "says what this fork is",
  },
  {
    path: "AGENTS.md",
    from: "packages/zm-fork/publish/AGENTS.md",
    reason: "the fork's agent guide; CLAUDE.md already points at it",
  },
  {
    path: "CONTRIBUTING.md",
    from: "docs/zm/public/CONTRIBUTING.md",
    reason: "the fork's contribution rules",
  },
  {
    path: ".github/SECURITY.md",
    from: "docs/zm/public/SECURITY.md",
    reason: "upstream's names T3's security contact",
  },
  {
    path: "NOTICE",
    adds: true,
    from: "docs/zm/public/NOTICE",
    reason: "says what is ours; upstream's LICENSE stays as it is",
  },
  {
    path: "CODE_OF_CONDUCT.md",
    adds: true,
    from: "docs/zm/public/CODE_OF_CONDUCT.md",
    reason: "the public repository's conduct rules",
  },
  {
    path: ".env.example",
    from: "packages/zm-fork/publish/env.example",
    reason: "upstream's names T3's production sign-in keys and relay; ours leaves each unset",
  },
  {
    path: ".task-cache.json",
    from: "packages/zm-fork/publish/task-cache.json",
    reason: "upstream's names T3's hosted build cache; with no endpoint vite.config uses none",
  },
  {
    path: ".github/workflows/zm-ci.yml",
    from: "packages/zm-fork/publish/zm-ci.yml",
    reason: "private CI routes to our own runners; the public one runs GitHub-hosted only",
  },
];

/**
 * Files private main keeps and the public tree leaves out: enforcement data that must not ship, and
 * files whose only subject is a dropped path (a clean-clone check, packages/zm-fork/src/clean-clone.ts,
 * finds them). Separate from DROPPED, which lists upstream's own hosted-service paths.
 */
export const PRIVATE_ONLY: ReadonlyArray<Dropped> = [
  {
    path: "packages/zm-fork/private-names.txt",
    reason: "the names the public-tree scan refuses; the list itself is private",
  },
  {
    path: ".github/workflows/zm-z3-nightly.yml",
    reason: "publishes private nightly releases of this repository; the public tree has none",
  },
  {
    path: ".github/workflows/zm-public-tree.yml",
    reason: "builds the public tree from private main; the public tree has no private main",
  },
  {
    path: ".github/scripts/mirror-play-apk.cjs",
    reason: "used only by T3's release workflows",
  },
  { path: "apps/web/scripts/verify-built-boot.ts", reason: "used only by T3's CI and release" },
  { path: "scripts/resolve-nightly-release.ts", reason: "used only by T3's release workflow" },
  { path: "scripts/smoke-cli-archive.ts", reason: "used only by T3's desktop release workflow" },
  { path: "scripts/notify-discord-release.ts", reason: "posts T3's release notes to its Discord" },
  { path: "scripts/notify-discord-release.test.ts", reason: "reads T3's release workflow" },
  { path: "scripts/release-smoke.ts", reason: "smoke-tests T3's release workflow and hosted apps" },
  { path: "scripts/generate-release-notes.ts", reason: "used only by T3's release workflow" },
  {
    path: ".github/scripts/mobile-ios-preview-record.cjs",
    reason: "used only by T3's mobile preview workflows",
  },
  {
    path: ".github/scripts/mobile-preview-comment.cjs",
    reason: "used only by T3's mobile preview workflows",
  },
  {
    path: "apps/mobile-nitro/scripts/ios-release-identity.ts",
    reason: "used only by T3's Nitro mobile release workflow",
  },
  { path: ".github/scripts/relay-state-output.test.cjs", reason: "reads T3's release workflow" },
  {
    path: ".github/scripts/vercel-deployment-output.test.cjs",
    reason: "reads T3's web preview workflow",
  },
  {
    path: ".github/scripts/set-mobile-version.cjs",
    reason: "used only by T3's mobile workflows and the workflow-credentials test",
  },
  {
    path: ".github/scripts/set-release-version.cjs",
    reason: "used only by T3's release workflow and the workflow-credentials test",
  },
  {
    path: ".github/scripts/workflow-credentials.test.cjs",
    reason: "reads T3's workflows and actions, which the public tree drops",
  },
];

const matches = (entry: Dropped, file: string) =>
  (entry.path.endsWith("/") ? file.startsWith(entry.path) : file === entry.path) &&
  !(entry.keep !== undefined && file.startsWith(entry.keep));

export interface PublishPlan {
  /** Tracked files the publish leaves out. */
  readonly dropped: ReadonlyArray<string>;
  /** Entries that match no tracked file: upstream moved or removed the path. */
  readonly lapsed: ReadonlyArray<string>;
  /** PRIVATE_ONLY entries that match no tracked file: a rename would otherwise ship the file. */
  readonly lapsedPrivate: ReadonlyArray<string>;
  /** Replacements whose target or source is not tracked. */
  readonly broken: ReadonlyArray<string>;
}

export function publishPlan(files: ReadonlyArray<string>): PublishPlan {
  const tracked = new Set(files);
  return {
    dropped: files.filter((file) =>
      [...DROPPED, ...PRIVATE_ONLY].some((entry) => matches(entry, file)),
    ),
    lapsed: DROPPED.filter((entry) => !files.some((file) => matches(entry, file))).map(
      (entry) => entry.path,
    ),
    lapsedPrivate: PRIVATE_ONLY.filter((entry) => !files.some((file) => matches(entry, file))).map(
      (entry) => entry.path,
    ),
    broken: REPLACED.flatMap((entry) =>
      (entry.adds ? [entry.from] : [entry.path, entry.from]).filter((path) => !tracked.has(path)),
    ),
  };
}

export interface PublishedFile {
  /** Where the file lands in the public tree. */
  readonly path: string;
  /** The tracked file whose bytes it gets: its own, or a replacement's source. */
  readonly source: string;
}

/** The public tree: every tracked file the plan keeps, each replaced path reading its replacement. */
export function publishedFiles(files: ReadonlyArray<string>): ReadonlyArray<PublishedFile> {
  const dropped = new Set(publishPlan(files).dropped);
  const tracked = new Set(files);
  // Where a replaced path's bytes come from; in an already-public tree the draft is gone and the file is its own.
  const replacement = new Map(
    REPLACED.filter((entry) => tracked.has(entry.from)).map((entry) => [entry.path, entry.from]),
  );
  const added = REPLACED.filter(
    (entry) => entry.adds && !tracked.has(entry.path) && tracked.has(entry.from),
  ).map((entry) => ({
    path: entry.path,
    source: entry.from,
  }));
  return [
    ...files
      .filter((file) => !dropped.has(file))
      .map((file) => ({ path: file, source: replacement.get(file) ?? file })),
    ...added,
  ];
}

if (process.argv[1] === NodeURL.fileURLToPath(import.meta.url)) {
  const files = NodeChildProcess.execFileSync("git", ["ls-files"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\n")
    .filter((file) => file !== "");
  const plan = publishPlan(files);
  if (process.argv.includes("--list")) {
    for (const file of plan.dropped) console.log(file);
    process.exit(0);
  }
  if (process.argv.includes("--refs")) {
    const dropped = new Set(plan.dropped);
    for (const entry of DROPPED) {
      let hits = "";
      try {
        hits = NodeChildProcess.execFileSync(
          "git",
          ["grep", "-lF", entry.path, "--", ".", ":!.repos"],
          {
            encoding: "utf8",
          },
        );
      } catch {
        // git grep exits 1 when nothing matches.
      }
      for (const file of hits.split("\n")) {
        if (file !== "" && !dropped.has(file) && !file.endsWith(".md")) {
          console.log(`${file}\t${entry.path}`);
        }
      }
    }
    process.exit(0);
  }
  if (plan.lapsed.length === DROPPED.length) {
    console.log("publish-paths: no upstream-only paths here; this is already the public tree.");
    process.exit(0);
  }
  for (const path of plan.lapsed) {
    console.error(
      `publish-paths: ${path} matches nothing. Find where upstream moved it and update DROPPED in packages/zm-fork/src/publish-paths.ts.`,
    );
  }
  for (const path of plan.lapsedPrivate) {
    console.error(
      `publish-paths: ${path} matches nothing. Find where upstream moved it and update PRIVATE_ONLY in packages/zm-fork/src/publish-paths.ts.`,
    );
  }
  for (const path of plan.broken) {
    console.error(
      `publish-paths: ${path} is not tracked. Update REPLACED in packages/zm-fork/src/publish-paths.ts.`,
    );
  }
  if (plan.lapsed.length > 0 || plan.lapsedPrivate.length > 0 || plan.broken.length > 0) {
    process.exit(1);
  }
  console.log(
    `publish-paths: ${plan.dropped.length} upstream files left out, ${REPLACED.length} replaced.`,
  );
}
