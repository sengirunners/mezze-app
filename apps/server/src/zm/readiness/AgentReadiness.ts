import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../../processRunner.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";

/** Claude Code uploads a local bundle when it cannot clone from GitHub, and caps it here. */
export const AGENT_REPO_SIZE_LIMIT_BYTES = 100 * 1024 * 1024;

/** Any of these is a setup entry a cloud environment, Codex, a VM or a farm box can call. */
const AGENT_SETUP_ENTRY_PATHS = [
  ".devcontainer/devcontainer.json",
  ".devcontainer.json",
  "scripts/agent-setup.sh",
  "scripts/cloud-setup.sh",
] as const;

/** Each platform's repo-level allowlist. Add one when a platform gains a repo-level format. */
const PLATFORM_ALLOWLISTS = [
  {
    platform: "claude",
    path: ".claude/settings.json",
    count: Schema.decodeUnknownOption(
      Schema.fromJsonString(
        Schema.Struct({
          permissions: Schema.Struct({ allow: Schema.Array(Schema.String) }),
        }),
      ),
    ),
  },
] as const;

/** GitHub apps a cloud agent clones through. Add one per hosted platform. */
const CLOUD_AGENT_GITHUB_APPS = [{ slug: "claude", label: "Claude" }] as const;

export type AgentReadinessCheckId =
  | "app-access"
  | "setup-entry"
  | "allowlist"
  | "repo-size"
  | "private-deps";

export interface AgentReadinessCheck {
  readonly id: AgentReadinessCheckId;
  readonly status: "ready" | "needs-fix" | "unknown";
  readonly summary: string;
  readonly fix?: string;
  readonly fixUrl?: string;
}

export interface AgentReadinessReport {
  readonly ready: boolean;
  readonly checks: ReadonlyArray<AgentReadinessCheck>;
}

export interface GitHubAppInstallation {
  readonly id: number;
  readonly slug: string;
  readonly repositorySelection: "all" | "selected";
}

export interface AgentReadinessFacts {
  /** GitHub owner and name of the clone source, or null for a non-GitHub repo. */
  readonly repository: { readonly owner: string; readonly name: string } | null;
  readonly setupEntries: ReadonlyArray<string>;
  readonly allowlists: ReadonlyArray<{ readonly path: string; readonly entries: number }>;
  readonly repoBytes: number | null;
  /** null when GitHub could not say. */
  readonly ownerType: "Organization" | "User" | null;
  /** The owner org's app installations; null when unreadable (not an org admin, offline). */
  readonly appInstallations: ReadonlyArray<GitHubAppInstallation> | null;
  readonly dependencies: ReadonlyArray<{
    readonly repo: string;
    readonly isPrivate: boolean | null;
  }>;
}

export interface GitHubRepositoryInfo {
  readonly isPrivate: boolean;
  readonly ownerType: "Organization" | "User";
}

/** The GitHub reads the check needs; null means unknown, never "no". */
export interface AgentReadinessGitHub {
  readonly repository: (fullName: string) => Effect.Effect<GitHubRepositoryInfo | null>;
  readonly orgAppInstallations: (
    org: string,
  ) => Effect.Effect<ReadonlyArray<GitHubAppInstallation> | null>;
}

export class AgentReadiness extends Context.Service<
  AgentReadiness,
  { readonly check: (cwd: string) => Effect.Effect<AgentReadinessReport> }
>()("t3/zm/readiness/AgentReadiness") {}

const GITHUB_REPO_PATH = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[#/?].*)?$/i;
const NPM_GITHUB_SHORTHAND = /^(?:github:)?(\w[\w.-]*)\/([\w.-]+?)(?:\.git)?(?:#.*)?$/i;
// Lockfiles name git sources only in these forms; plain github.com URLs there are funding links.
const LOCKFILE_GITHUB_SOURCE =
  /(?:git\+(?:ssh|https):\/\/(?:git@)?github\.com[:/]|codeload\.github\.com\/|github:|repo:\s*(?:git@github\.com:|https:\/\/github\.com\/))(\w[\w.-]*)\/([\w.-]+?)(?:\.git)?(?=[#/"'\s@?,}]|$)/gim;
/** Root lockfiles cover every workspace package, which root manifests alone would miss. */
const LOCKFILE_PATHS = [
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "bun.lock",
  "Cargo.lock",
] as const;
const NPM_DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

const NpmDependencyMap = Schema.optionalKey(Schema.Record(Schema.String, Schema.String));
const decodePackageJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      dependencies: NpmDependencyMap,
      devDependencies: NpmDependencyMap,
      optionalDependencies: NpmDependencyMap,
      peerDependencies: NpmDependencyMap,
    }),
  ),
);

/**
 * GitHub repos the manifests fetch over git. Go modules count only under the repo's own owner:
 * a go.mod lists every public module too, and same-owner modules are the likely private ones.
 */
export function dependencyRepositories(input: {
  readonly owner: string;
  readonly self: string;
  readonly goMod?: string | undefined;
  readonly packageJson?: string | undefined;
  readonly cargoToml?: string | undefined;
  readonly lockfiles?: ReadonlyArray<string>;
}): ReadonlyArray<string> {
  const found = new Set<string>();
  const add = (owner: string | undefined, name: string | undefined) => {
    if (!owner || !name) return;
    const repo = `${owner}/${name}`.toLowerCase();
    if (repo !== input.self.toLowerCase()) found.add(repo);
  };

  for (const match of (input.goMod ?? "").matchAll(/\bgithub\.com\/([\w.-]+)\/([\w.-]+)/g)) {
    if (match[1]?.toLowerCase() === input.owner.toLowerCase()) add(match[1], match[2]);
  }

  const packageJson = input.packageJson ? decodePackageJson(input.packageJson) : Option.none();
  if (Option.isSome(packageJson)) {
    for (const field of NPM_DEPENDENCY_FIELDS) {
      for (const spec of Object.values(packageJson.value[field] ?? {})) {
        const match = GITHUB_REPO_PATH.exec(spec) ?? NPM_GITHUB_SHORTHAND.exec(spec);
        // npm aliases (`npm:@scope/x`) and workspace links are registry or local, not git.
        if (match && !/^(?:npm|workspace|file|link|catalog):/.test(spec)) add(match[1], match[2]);
      }
    }
  }

  for (const match of (input.cargoToml ?? "").matchAll(/\bgit\s*=\s*"([^"]+)"/g)) {
    const repo = GITHUB_REPO_PATH.exec(match[1] ?? "");
    add(repo?.[1], repo?.[2]);
  }

  for (const lockfile of input.lockfiles ?? []) {
    for (const match of lockfile.matchAll(LOCKFILE_GITHUB_SOURCE)) add(match[1], match[2]);
  }
  return [...found].toSorted();
}

/** Bytes git stores for the repo, from `git count-objects -v` (KiB fields). */
export function parseCountObjects(stdout: string): number | null {
  let kib: number | null = null;
  for (const line of stdout.split("\n")) {
    const match = /^(size|size-pack):\s*(\d+)\s*$/.exec(line.trim());
    if (match) kib = (kib ?? 0) + Number(match[2]);
  }
  return kib === null ? null : kib * 1024;
}

const formatMegabytes = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;

function appAccessCheck(facts: AgentReadinessFacts): AgentReadinessCheck {
  const { repository } = facts;
  if (repository === null) {
    return { id: "app-access", status: "unknown", summary: "Not a GitHub repository." };
  }
  const fullName = `${repository.owner}/${repository.name}`;
  if (facts.ownerType === "User") {
    return {
      id: "app-access",
      status: "unknown",
      summary: `GitHub does not show app access for personal repos; confirm the ${CLOUD_AGENT_GITHUB_APPS[0].label} app can see ${fullName}.`,
      fixUrl: "https://github.com/settings/installations",
    };
  }
  if (facts.ownerType === null) {
    return {
      id: "app-access",
      status: "unknown",
      summary: `Could not read ${fullName} from GitHub; is gh installed and signed in?`,
    };
  }
  if (facts.appInstallations === null) {
    return {
      id: "app-access",
      status: "unknown",
      summary: `Could not read ${repository.owner}'s GitHub app installations (needs org admin).`,
    };
  }
  const missing: Array<string> = [];
  const selected: Array<GitHubAppInstallation> = [];
  for (const app of CLOUD_AGENT_GITHUB_APPS) {
    const installation = facts.appInstallations.find((entry) => entry.slug === app.slug);
    if (!installation) missing.push(app.slug);
    else if (installation.repositorySelection === "selected") selected.push(installation);
  }
  const [firstMissing] = missing;
  if (firstMissing !== undefined) {
    return {
      id: "app-access",
      status: "needs-fix",
      summary: `The ${missing.join(", ")} GitHub app is not installed on ${repository.owner}.`,
      fix: `Install it on ${repository.owner} for all repositories, or at least ${fullName}.`,
      fixUrl: `https://github.com/apps/${firstMissing}/installations/new`,
    };
  }
  const [firstSelected] = selected;
  if (firstSelected !== undefined) {
    // GitHub only lists an installation's repos to the app itself, so "selected" stays unverified.
    return {
      id: "app-access",
      status: "unknown",
      summary: `The ${firstSelected.slug} app is limited to selected repositories on ${repository.owner}.`,
      fix: `Make sure ${fullName} and its private dependencies are selected, or switch it to all repositories.`,
      fixUrl: `https://github.com/organizations/${repository.owner}/settings/installations/${firstSelected.id}`,
    };
  }
  return {
    id: "app-access",
    status: "ready",
    summary: `Installed on all of ${repository.owner}'s repositories.`,
  };
}

/** Pure verdicts over gathered facts, one check per readiness concern, each with its fix. */
export function evaluateAgentReadiness(facts: AgentReadinessFacts): AgentReadinessReport {
  const checks: Array<AgentReadinessCheck> = [appAccessCheck(facts)];

  checks.push(
    facts.setupEntries.length > 0
      ? {
          id: "setup-entry",
          status: "ready",
          summary: `Setup entry: ${facts.setupEntries.join(", ")}.`,
        }
      : {
          id: "setup-entry",
          status: "needs-fix",
          summary: "No platform-neutral setup entry.",
          fix: "Add .devcontainer/devcontainer.json or an idempotent scripts/agent-setup.sh that installs the toolchain and dependencies.",
        },
  );

  const allowlists = facts.allowlists.filter((list) => list.entries > 0);
  checks.push(
    allowlists.length > 0
      ? {
          id: "allowlist",
          status: "ready",
          summary: allowlists.map((list) => `${list.path}: ${list.entries} rules`).join(", "),
        }
      : {
          id: "allowlist",
          status: "needs-fix",
          summary: "No allowlist for routine tools.",
          fix: "Add .claude/settings.json permissions.allow for routine commands (tests, lint, git reads), generated from one source list.",
        },
  );

  checks.push(
    checks[0]?.status === "ready"
      ? {
          id: "repo-size",
          status: "ready",
          summary: "Cloud agents clone from GitHub, so the upload size limit does not apply.",
        }
      : facts.repoBytes === null
        ? { id: "repo-size", status: "unknown", summary: "Could not measure the repository." }
        : facts.repoBytes > AGENT_REPO_SIZE_LIMIT_BYTES
          ? {
              id: "repo-size",
              status: "needs-fix",
              summary: `${formatMegabytes(facts.repoBytes)} of git objects; without GitHub app access a cloud run uploads a bundle capped at ${formatMegabytes(AGENT_REPO_SIZE_LIMIT_BYTES)}.`,
              fix: "Give the agent's GitHub app access so runs clone instead, or move large files to Git LFS or out of history.",
            }
          : {
              id: "repo-size",
              status: "ready",
              summary: `${formatMegabytes(facts.repoBytes)} of git objects, under the upload limit.`,
            },
  );

  const privateDeps = facts.dependencies.filter((dep) => dep.isPrivate === true);
  const unknownDeps = facts.dependencies.filter((dep) => dep.isPrivate === null);
  checks.push(
    privateDeps.length > 0
      ? {
          id: "private-deps",
          status: "needs-fix",
          summary: `Private dependencies: ${privateDeps.map((dep) => dep.repo).join(", ")}.`,
          fix: "Give the agent's GitHub app access to them and have the setup entry fetch them (Go: set GOPRIVATE), so no run stops to ask.",
        }
      : unknownDeps.length > 0
        ? {
            id: "private-deps",
            status: "unknown",
            summary: `Could not check: ${unknownDeps.map((dep) => dep.repo).join(", ")}.`,
          }
        : {
            id: "private-deps",
            status: "ready",
            summary:
              facts.repository === null
                ? "No GitHub dependencies checked."
                : "No private git dependencies.",
          },
  );

  return { ready: checks.every((check) => check.status === "ready"), checks };
}

const GhRepository = Schema.Struct({
  private: Schema.Boolean,
  owner: Schema.Struct({ type: Schema.Literals(["Organization", "User"]) }),
});
const decodeGhRepository = Schema.decodeUnknownOption(Schema.fromJsonString(GhRepository));
const decodeGhInstallation = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.Number,
      app_slug: Schema.String,
      repository_selection: Schema.Literals(["all", "selected"]),
    }),
  ),
);

/** Reads GitHub through the user's `gh` login; any failure is unknown, never a verdict. */
const makeGhGitHub = Effect.fn("AgentReadiness.makeGhGitHub")(function* () {
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const gh = (args: ReadonlyArray<string>) =>
    processRunner
      .run({
        command: "gh",
        args: ["api", ...args],
        env: { ...process.env, GH_PROMPT_DISABLED: "1" },
        timeout: "15 seconds",
        timeoutBehavior: "timedOutResult",
      })
      .pipe(
        Effect.map((result) => (result.code === 0 && !result.timedOut ? result.stdout : null)),
        Effect.orElseSucceed(() => null),
      );

  return {
    repository: (fullName) =>
      gh([`repos/${fullName}`]).pipe(
        Effect.map((stdout) =>
          stdout === null
            ? null
            : Option.match(decodeGhRepository(stdout), {
                onNone: () => null,
                onSome: (repo) => ({ isPrivate: repo.private, ownerType: repo.owner.type }),
              }),
        ),
      ),
    orgAppInstallations: (org) =>
      gh(["--paginate", `orgs/${org}/installations?per_page=100`, "--jq", ".installations[]"]).pipe(
        Effect.map((stdout) => {
          if (stdout === null) return null;
          const installations: Array<GitHubAppInstallation> = [];
          for (const line of stdout.split("\n")) {
            if (line.trim() === "") continue;
            const entry = decodeGhInstallation(line);
            // A half-read list would turn "not found" into a false verdict.
            if (Option.isNone(entry)) return null;
            installations.push({
              id: entry.value.id,
              slug: entry.value.app_slug,
              repositorySelection: entry.value.repository_selection,
            });
          }
          return installations;
        }),
      ),
  } satisfies AgentReadinessGitHub;
});

export const make = Effect.fn("AgentReadiness.make")(function* (options?: {
  readonly github?: AgentReadinessGitHub;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const resolver = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const github = options?.github ?? (yield* makeGhGitHub());

  const readText = (file: string) =>
    fileSystem.readFileString(file).pipe(Effect.orElseSucceed(() => undefined));

  const check = Effect.fn("AgentReadiness.check")(function* (cwd: string) {
    const identity = yield* resolver.resolve(cwd);
    const root = identity?.rootPath ?? cwd;
    // A fork's cloud clone comes from origin, which the resolver reports separately.
    const [host, owner, name] = (
      identity?.origin?.canonicalKey ??
      identity?.canonicalKey ??
      ""
    ).split("/");
    const repository = host === "github.com" && owner && name ? { owner, name } : null;

    const setupEntries = yield* Effect.filter(AGENT_SETUP_ENTRY_PATHS, (entry) =>
      fileSystem.exists(path.join(root, entry)).pipe(Effect.orElseSucceed(() => false)),
    );

    const allowlists = yield* Effect.forEach(PLATFORM_ALLOWLISTS, (platform) =>
      readText(path.join(root, platform.path)).pipe(
        Effect.map((text) => ({
          path: platform.path,
          entries:
            text === undefined
              ? 0
              : Option.match(platform.count(text), {
                  onNone: () => 0,
                  onSome: (settings) => settings.permissions.allow.length,
                }),
        })),
      ),
    );

    const repoBytes = yield* processRunner
      .run({
        command: "git",
        args: ["-C", root, "count-objects", "-v"],
        timeoutBehavior: "timedOutResult",
      })
      .pipe(
        Effect.map((result) => (result.code === 0 ? parseCountObjects(result.stdout) : null)),
        Effect.orElseSucceed(() => null),
      );

    if (repository === null) {
      return evaluateAgentReadiness({
        repository,
        setupEntries,
        allowlists,
        repoBytes,
        ownerType: null,
        appInstallations: null,
        dependencies: [],
      });
    }

    const fullName = `${repository.owner}/${repository.name}`;
    const [repoInfo, manifests] = yield* Effect.all(
      [
        github.repository(fullName),
        Effect.all({
          goMod: readText(path.join(root, "go.mod")),
          packageJson: readText(path.join(root, "package.json")),
          cargoToml: readText(path.join(root, "Cargo.toml")),
          lockfiles: Effect.forEach(LOCKFILE_PATHS, (file) => readText(path.join(root, file))).pipe(
            Effect.map((texts) => texts.filter((text) => text !== undefined)),
          ),
        }),
      ],
      { concurrency: "unbounded" },
    );
    const ownerType = repoInfo?.ownerType ?? null;
    const [appInstallations, dependencies] = yield* Effect.all(
      [
        ownerType === "Organization"
          ? github.orgAppInstallations(repository.owner)
          : Effect.succeed(null),
        Effect.forEach(
          dependencyRepositories({ owner: repository.owner, self: fullName, ...manifests }),
          (repo) =>
            github
              .repository(repo)
              .pipe(Effect.map((info) => ({ repo, isPrivate: info?.isPrivate ?? null }))),
          { concurrency: 4 },
        ),
      ],
      { concurrency: "unbounded" },
    );

    return evaluateAgentReadiness({
      repository,
      setupEntries,
      allowlists,
      repoBytes,
      ownerType,
      appInstallations,
      dependencies,
    });
  });

  return AgentReadiness.of({ check });
});

export const layer = Layer.effect(AgentReadiness, make()).pipe(
  Layer.provide(ProcessRunner.layer),
  Layer.provide(RepositoryIdentityResolver.layer),
);
