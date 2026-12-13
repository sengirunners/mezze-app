// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-timers -- a git and gh CLI any repo runs as one fetched file.
// The test-prune template's inventory (zm-eakh.16.40, docs/zm/automations.md § Templates), ported
// from harbor's scripts/test-prune-report.mjs without its critical-list config. Read-only. Run it
// from the root of a full clone; it imports only `node:` modules so a fetched copy runs alone:
//   node testPruneReport.ts [--tests <regex>] [--kept <path>] [--upstream <ref>] [--grace 28]
//                           [--days 7] [--churn-days 90] [--ci] [--json]
//   node testPruneReport.ts --ci-jobs [--days 14] [--top 15] [--protect <regex>]... [--follower <regex>]
//                           [--demote-min 5] [--sample 12] [--max-calls 1500] [--json]
// A test file is `kept` (the kept list names it), `upstream` (it exists at --upstream: a fork leaves
// those to upstream), `grace` (first added under --grace days ago) or `unjudged`.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const DAY = 86_400_000;

const DEFAULT_TESTS =
  "(^|/)(__tests__/.*\\.[cm]?[jt]sx?|[^/]*[._-](test|spec)\\.[cm]?[jt]sx?|[^/]*_test\\.(go|sh)|test_[^/]*\\.py|[^/]*_test\\.py)$|(^|/)supabase/tests/.*\\.sql$";

export type TestState = "kept" | "upstream" | "grace" | "unjudged";
export type GateMode = "always" | "changed only";

export interface Gate {
  readonly job: string;
  readonly mode: GateMode;
  readonly required: boolean;
}

export interface InventoryRow {
  readonly path: string;
  readonly state: TestState;
  readonly age: number | null;
  readonly lines: number;
  readonly churn: number;
  readonly shape: boolean;
  readonly gates: ReadonlyArray<Gate>;
}

export interface InventoryInput {
  readonly paths: ReadonlyArray<string>;
  readonly read: (path: string) => string;
  readonly kept: Readonly<Record<string, string>>;
  readonly upstream: ReadonlySet<string>;
  /** Path to the date it was first added, for files added in the grace window. */
  readonly added: ReadonlyMap<string, string>;
  readonly churn: ReadonlyMap<string, number>;
  readonly gates: (path: string) => ReadonlyArray<Gate>;
  readonly graceDays: number;
  readonly today: number;
}

const FS_IMPORT = /\bfrom\s+['"](node:)?fs(\/promises)?['"]|require\(\s*['"](node:)?fs['"]\)/;
const FS_READ = /\b(readFileSync|readFile|readdirSync|readdir)\s*\(/;
const SOURCE_REF = /\breaddir(Sync)?\s*\(|['"`][^'"`\n]*\.(ts|tsx|js|mjs|sql|md)['"`]/;
const CATALOG = /\b(pg_proc|prosrc|pg_get_functiondef)\b/i;

/** A test that reads source or catalog text breaks on a refactor whatever the behaviour. */
const readsSource = (path: string, src: string): boolean =>
  path.endsWith(".sql")
    ? CATALOG.test(src)
    : FS_IMPORT.test(src) && FS_READ.test(src) && SOURCE_REF.test(src);

export const inventory = (input: InventoryInput): ReadonlyArray<InventoryRow> =>
  input.paths.map((path) => {
    const src = input.read(path);
    const addedAt = input.added.get(path);
    const age =
      addedAt === undefined ? null : Math.floor((input.today - Date.parse(addedAt)) / DAY);
    const state: TestState =
      input.kept[path] !== undefined
        ? "kept"
        : input.upstream.has(path)
          ? "upstream"
          : age !== null && age < input.graceDays
            ? "grace"
            : "unjudged";
    return {
      path,
      state,
      age,
      lines: src.split("\n").length,
      churn: input.churn.get(path) ?? 0,
      shape: readsSource(path, src),
      gates: input.gates(path),
    };
  });

export interface WorkflowJob {
  /** `<workflow file>:<job name>`, the name GitHub shows as the check. */
  readonly id: string;
  readonly name: string;
  readonly text: string;
}

/** Jobs of one workflow file: each `jobs:` child and its lines (no YAML parser, so a fetched copy needs no install). */
export const workflowJobs = (file: string, src: string): ReadonlyArray<WorkflowJob> => {
  const lines = src.split("\n");
  const start = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  if (start === -1) return [];
  const jobs: Array<{ key: string; lines: Array<string> }> = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const key = /^ {2}([\w-]+):\s*$/.exec(line)?.[1];
    if (key !== undefined) jobs.push({ key, lines: [] });
    else jobs.at(-1)?.lines.push(line);
  }
  return jobs.map((job) => {
    const named = job.lines
      .map((line) => /^ {4}name:\s*(.+?)\s*$/.exec(line)?.[1])
      .find((name) => name !== undefined);
    const name = (named ?? job.key).replace(/^['"]|['"]$/g, "");
    return { id: `${file}:${name}`, name, text: job.lines.join("\n") };
  });
};

type TestKind = "js" | "go" | "py" | "sql" | "sh";

const kindOf = (path: string): TestKind =>
  path.endsWith(".go")
    ? "go"
    : path.endsWith(".py")
      ? "py"
      : path.endsWith(".sql")
        ? "sql"
        : path.endsWith(".sh")
          ? "sh"
          : "js";

const RUNNERS: ReadonlyArray<{ readonly kind: TestKind; readonly re: RegExp }> = [
  {
    kind: "js",
    re: /\b(?:vitest(?:\s+run)?|vp\s+test(?:\s+run)?|vp\s+run\s+test|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test|node\s+--test|jest)\b(.*)$/,
  },
  { kind: "go", re: /\bgo\s+test\b(.*)$/ },
  { kind: "py", re: /\b(?:pytest|python3?\s+-m\s+(?:pytest|unittest))\b(.*)$/ },
  { kind: "sql", re: /\b(?:pg_prove|run-pgtap(?:\.sh)?)\b(.*)$/ },
];
const CHANGED_ONLY = /\bcheck:changed\b|--changed\b|--only-?[cC]hanged\b/;
const PACKAGE_FILTER = /(?:--filter[= ]|-F\s+)(\S+).*\btest\b/;

export interface GateIndex {
  readonly gatesOf: (path: string) => ReadonlyArray<Gate>;
}

/**
 * A job gates a test file when a runner line names the file or a folder above it, runs its
 * language's runner with no path, or filters to the package that holds it. A job whose runner
 * only runs changed files gates every file `changed only`. Heuristic: the report says so.
 */
export const gateIndex = (input: {
  readonly jobs: ReadonlyArray<WorkflowJob>;
  readonly packageDirs: ReadonlyMap<string, string>;
  readonly required: ReadonlySet<string>;
  readonly isPath: (arg: string) => boolean;
}): GateIndex => {
  const rules = input.jobs.map((job) => {
    const scopes: Array<{ kind: TestKind | null; prefix: string; mode: GateMode }> = [];
    for (const line of job.text.split("\n")) {
      const mode: GateMode = CHANGED_ONLY.test(line) ? "changed only" : "always";
      if (mode === "changed only") scopes.push({ kind: null, prefix: "", mode });
      const pkg = PACKAGE_FILTER.exec(line)?.[1];
      const dir = pkg === undefined ? undefined : input.packageDirs.get(pkg);
      if (dir !== undefined) scopes.push({ kind: null, prefix: `${dir}/`, mode });
      for (const runner of RUNNERS) {
        const rest = runner.re.exec(line)?.[1];
        if (rest === undefined || dir !== undefined) continue;
        const paths = rest
          .split(/\s+/)
          .map((arg) => arg.replace(/^['"]|['"]$/g, "").replace(/^\.\//, ""))
          .filter((arg) => arg !== "" && !arg.startsWith("-") && input.isPath(arg));
        if (paths.length === 0) scopes.push({ kind: runner.kind, prefix: "", mode });
        for (const path of paths) scopes.push({ kind: null, prefix: path, mode });
      }
      for (const token of line.split(/[\s'"`]+/)) {
        const path = token.replace(/^\.\//, "");
        if (path.includes("/") && input.isPath(path))
          scopes.push({ kind: null, prefix: path, mode });
      }
    }
    return { job, scopes };
  });
  return {
    gatesOf: (path) => {
      const gates: Array<Gate> = [];
      for (const { job, scopes } of rules) {
        const hits = scopes.filter(
          (scope) =>
            (scope.kind === null || scope.kind === kindOf(path)) &&
            (scope.prefix === "" ||
              path === scope.prefix ||
              path.startsWith(scope.prefix.endsWith("/") ? scope.prefix : `${scope.prefix}/`)),
        );
        if (hits.length === 0) continue;
        gates.push({
          job: job.id,
          mode: hits.some((hit) => hit.mode === "always") ? "always" : "changed only",
          required: input.required.has(job.name),
        });
      }
      return gates;
    },
  };
};

export interface Run {
  readonly id: string;
  readonly path: string;
  readonly event: string;
  readonly branch: string;
  readonly sha: string;
  readonly status: string;
  readonly conclusion: string;
  readonly attempt: number;
  readonly created: number;
}

export interface WeightedRun extends Run {
  readonly weight: number;
}

export interface Job {
  readonly name: string;
  readonly conclusion: string;
  readonly attempt: number;
  readonly created: number;
  readonly started: number;
  readonly completed: number;
}

export interface JobRow {
  readonly job: string;
  readonly execs: number;
  readonly runnerMin: number;
  readonly queueMin: number;
  readonly last24hMin: number;
  readonly perPrMin: number;
  readonly p50: number;
  readonly p95: number;
  readonly red: number;
  readonly cancelled: number;
  readonly uniqueCatch: number;
  readonly uniqueFlake: number;
  readonly mainRed: number;
  readonly mainFlake: number;
  readonly call: string;
}

/** `test (shard 1/3)` and `lint / lint` (a reusable call) are one job each. */
const jobKey = (path: string, name: string): string =>
  `${path.replace(/^\.github\/workflows\//, "")}:${name.replace(/\s*\(.*\)\s*$/, "").split(" / ")[0]}`;

/** Every red run, and up to `sample` others per workflow and day, each weighted back to the full count. */
const pickRuns = (runs: ReadonlyArray<Run>, sample: number): ReadonlyArray<WeightedRun> => {
  const groups = new Map<string, Array<Run>>();
  for (const run of runs) {
    if (run.status !== "completed" || run.conclusion === "skipped") continue;
    const key =
      run.conclusion === "failure"
        ? `red:${run.id}`
        : `${run.path}|${new Date(run.created).toISOString().slice(0, 10)}`;
    const group = groups.get(key) ?? [];
    group.push(run);
    groups.set(key, group);
  }
  const picked: Array<WeightedRun> = [];
  for (const group of groups.values()) {
    const n = Math.min(sample, group.length);
    for (let i = 0; i < n; i++) {
      const run = group[Math.floor((i * group.length) / n)];
      if (run !== undefined) picked.push({ ...run, weight: group.length / n });
    }
  }
  return picked;
};

const percentile = (xs: ReadonlyArray<number>, p: number): number => {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
};

export interface TallyOptions {
  readonly now: number;
  /** A workflow file's text, or null when the file is gone. */
  readonly workflowSrc: (file: string) => string | null;
  /** Some red run's jobs are unread, so "caught nothing" is unproven and nothing is demoted. */
  readonly incomplete: boolean;
  readonly protect: ReadonlyArray<RegExp>;
  /** Jobs that fail only because another job failed: never "the only red check". */
  readonly follower: RegExp | null;
  readonly demoteMinPerPr: number;
}

interface Tally {
  execs: number;
  runnerMin: number;
  queueMin: number;
  prMin: number;
  dayMin: number;
  durations: Array<number>;
  red: number;
  cancelled: number;
  uniqueCatch: number;
  uniqueFlake: number;
  mainRed: number;
  mainFlake: number;
}

export const tallyJobs = (
  runs: ReadonlyArray<WeightedRun>,
  jobsByRun: ReadonlyMap<string, ReadonlyArray<Job>>,
  options: TallyOptions,
): ReadonlyArray<JobRow> => {
  const byJob = new Map<string, Tally>();
  const tally = (key: string): Tally => {
    const existing = byJob.get(key);
    if (existing !== undefined) return existing;
    const fresh: Tally = {
      execs: 0,
      runnerMin: 0,
      queueMin: 0,
      prMin: 0,
      dayMin: 0,
      durations: [],
      red: 0,
      cancelled: 0,
      uniqueCatch: 0,
      uniqueFlake: 0,
      mainRed: 0,
      mainFlake: 0,
    };
    byJob.set(key, fresh);
    return fresh;
  };
  const isFollower = (name: string) => options.follower?.test(name) ?? false;
  // PRs per workflow by head branch: the API empties a run's pull_requests once its PR closes.
  const prsByWorkflow = new Map<string, Set<string>>();
  for (const run of runs) {
    if (run.event !== "pull_request") continue;
    const branches = prsByWorkflow.get(run.path) ?? new Set();
    branches.add(run.branch);
    prsByWorkflow.set(run.path, branches);
  }
  const redAtSha = new Map<string, { keys: Set<string>; flaky: Set<string>; run: WeightedRun }>();
  for (const run of runs) {
    const jobs = jobsByRun.get(run.id);
    if (jobs === undefined) continue;
    const finalOk = new Set(
      jobs
        .filter((j) => j.attempt === run.attempt && j.conclusion === "success")
        .map((j) => j.name),
    );
    for (const job of jobs) {
      const key = jobKey(run.path, job.name);
      const t = tally(key);
      if (job.conclusion === "skipped" || !job.started || !job.completed) continue;
      const minutes = Math.max(0, (job.completed - job.started) / 60_000);
      t.execs += run.weight;
      t.runnerMin += minutes * run.weight;
      t.queueMin += Math.max(0, (job.started - job.created) / 60_000) * run.weight;
      t.durations.push(minutes);
      if (run.event === "pull_request") t.prMin += minutes * run.weight;
      if (run.created > options.now - DAY) t.dayMin += minutes * run.weight;
      if (job.conclusion === "cancelled") t.cancelled += run.weight;
      if (job.conclusion !== "failure") continue;
      t.red += run.weight;
      const flaky = job.attempt < run.attempt && finalOk.has(job.name);
      if (run.branch === "main" || run.event === "schedule" || run.event === "push") {
        if (flaky) t.mainFlake++;
        else t.mainRed++;
      }
      if (run.event === "pull_request" && !isFollower(job.name)) {
        const atSha = redAtSha.get(run.sha) ?? { keys: new Set(), flaky: new Set(), run };
        atSha.keys.add(key);
        if (flaky) atSha.flaky.add(key);
        redAtSha.set(run.sha, atSha);
      }
    }
  }
  // The only red check on its commit: a later green commit on the branch is a catch, a green rerun
  // of the same commit a flake.
  for (const [sha, atSha] of redAtSha) {
    const [key] = atSha.keys;
    if (atSha.keys.size !== 1 || key === undefined) continue;
    const t = tally(key);
    if (atSha.flaky.has(key)) {
      t.uniqueFlake++;
      continue;
    }
    const red = atSha.run;
    const later = runs.filter(
      (run) =>
        run.path === red.path &&
        run.branch === red.branch &&
        run.created > red.created &&
        run.conclusion === "success",
    );
    if (later.some((run) => run.sha === sha)) t.uniqueFlake++;
    else if (later.length > 0) t.uniqueCatch++;
  }
  const rows = [...byJob.entries()]
    .filter(([, t]) => t.execs > 0)
    .map(([job, t]): JobRow => {
      const file = job.slice(0, job.indexOf(":"));
      const name = job.slice(job.indexOf(":") + 1);
      const src = options.workflowSrc(file);
      const gone =
        src !== null &&
        ![`\n  ${name}:`, `name: ${name}`, `name: '${name}`, `name: "${name}`].some((needle) =>
          src.includes(needle),
        );
      const prCount = prsByWorkflow.get(`.github/workflows/${file}`)?.size ?? 0;
      const perPrMin = prCount > 0 ? t.prMin / prCount : 0;
      const call =
        src === null || gone
          ? "gone"
          : options.protect.some((re) => re.test(job))
            ? "keep (protected)"
            : isFollower(name)
              ? "keep (follower of a gate)"
              : t.uniqueCatch === 0 && perPrMin > options.demoteMinPerPr
                ? options.incomplete
                  ? "undecided: red runs unread"
                  : "demote: PR path to nightly"
                : "keep";
      return {
        job,
        execs: Math.round(t.execs),
        runnerMin: Math.round(t.runnerMin),
        queueMin: Math.round(t.queueMin),
        last24hMin: Math.round(t.dayMin),
        perPrMin: Number(perPrMin.toFixed(1)),
        p50: Number(percentile(t.durations, 0.5).toFixed(1)),
        p95: Number(percentile(t.durations, 0.95).toFixed(1)),
        red: Math.round(t.red),
        cancelled: Math.round(t.cancelled),
        uniqueCatch: t.uniqueCatch,
        uniqueFlake: t.uniqueFlake,
        mainRed: t.mainRed,
        mainFlake: t.mainFlake,
        call,
      };
    });
  return [...rows].sort((a, b) => b.runnerMin + b.queueMin - (a.runnerMin + a.queueMin));
};

const run = (cmd: string, args: ReadonlyArray<string>): string =>
  NodeChildProcess.execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28 });

const git = (...args: ReadonlyArray<string>) => run("git", args);

const ghAsync = async (args: ReadonlyArray<string>, tries = 5): Promise<string> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await new Promise<string>((resolve, reject) =>
        NodeChildProcess.execFile(
          "gh",
          args,
          { encoding: "utf8", maxBuffer: 1 << 28, timeout: 300_000 },
          (error, out) => (error ? reject(error) : resolve(out)),
        ),
      );
    } catch (error) {
      if (attempt >= tries) throw error;
      await new Promise((resolve) => setTimeout(resolve, 5000 * attempt));
    }
  }
};

const pool = async <A, B>(
  items: ReadonlyArray<A>,
  n: number,
  fn: (item: A) => Promise<B>,
): Promise<Array<B>> => {
  const out: Array<B> = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < items.length) {
        const index = next++;
        out[index] = await fn(items[index] as A);
      }
    }),
  );
  return out;
};

/** Each path's date of the newest commit that added it, within the last `days` days. */
const addedWithin = (days: number): Map<string, string> => {
  if (git("rev-parse", "--is-shallow-repository").trim() === "true") {
    throw new Error("shallow clone: file ages are unknown; run from a full clone");
  }
  const added = new Map<string, string>();
  let at = "";
  for (const line of git(
    "log",
    "HEAD",
    `--since=${days}.days`,
    "--diff-filter=A",
    "--no-renames",
    "--name-only",
    "--format=@%cs",
  ).split("\n")) {
    if (line.startsWith("@")) at = line.slice(1);
    else if (line !== "" && !added.has(line)) added.set(line, at);
  }
  return added;
};

const churnWithin = (days: number): Map<string, number> => {
  const churn = new Map<string, number>();
  for (const line of git(
    "log",
    "HEAD",
    `--since=${days}.days`,
    "--no-renames",
    "--format=",
    "--name-only",
  ).split("\n")) {
    if (line !== "") churn.set(line, (churn.get(line) ?? 0) + 1);
  }
  return churn;
};

const ghLines = (args: ReadonlyArray<string>): Array<string> => {
  try {
    return run("gh", args).split("\n").filter(Boolean);
  } catch {
    return [];
  }
};

const currentGates = (tracked: ReadonlyArray<string>): GateIndex => {
  const disabled = new Set(
    ghLines([
      "api",
      "--paginate",
      "repos/{owner}/{repo}/actions/workflows",
      "-q",
      '.workflows[] | select(.state != "active") | .path',
    ]),
  );
  const workflows = tracked.filter(
    (path) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path) && !disabled.has(path),
  );
  const jobs = workflows.flatMap((path) =>
    workflowJobs(NodePath.basename(path), NodeFS.readFileSync(path, "utf8")),
  );
  const branch = ghLines([
    "repo",
    "view",
    "--json",
    "defaultBranchRef",
    "-q",
    ".defaultBranchRef.name",
  ])[0];
  // Classic protection and rulesets; the branch summary needs no admin scope.
  const required = new Set(
    branch === undefined
      ? []
      : [
          ...ghLines([
            "api",
            `repos/{owner}/{repo}/branches/${branch}`,
            "-q",
            ".protection.required_status_checks.contexts[]?",
          ]),
          ...ghLines([
            "api",
            `repos/{owner}/{repo}/rules/branches/${branch}`,
            "-q",
            '.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context',
          ]),
        ],
  );
  const packageDirs = new Map<string, string>();
  for (const path of tracked.filter((p) => p.endsWith("package.json"))) {
    try {
      const name = (JSON.parse(NodeFS.readFileSync(path, "utf8")) as { name?: unknown }).name;
      if (typeof name === "string") packageDirs.set(name, NodePath.dirname(path));
    } catch {}
  }
  const dirs = new Set(
    tracked.flatMap((path) =>
      path
        .split("/")
        .slice(0, -1)
        .map((_, i, parts) => parts.slice(0, i + 1).join("/")),
    ),
  );
  const files = new Set(tracked);
  return gateIndex({
    jobs,
    packageDirs,
    required,
    isPath: (arg) => files.has(arg) || dirs.has(arg.replace(/\/$/, "")),
  });
};

interface CiTally {
  readonly workflows: ReadonlyArray<{ workflow: string; runs: number; min: number; red: number }>;
  readonly mainReruns: ReadonlyArray<string>;
  readonly mainRed: ReadonlyArray<string>;
}

/** Runs per workflow over the window, one day per query (the API stops at 1,000 results). */
const ciTally = (days: number, mainBranch: string): CiTally => {
  const runs: Array<{
    path: string;
    branch: string;
    conclusion: string;
    attempt: number;
    min: number;
    url: string;
  }> = [];
  for (let d = days; d >= 1; d--) {
    const from = new Date(Date.now() - d * DAY).toISOString().slice(0, 10);
    const to = new Date(Date.now() - (d - 1) * DAY).toISOString().slice(0, 10);
    for (const line of run("gh", [
      "api",
      "--paginate",
      `repos/{owner}/{repo}/actions/runs?created=${from}..${to}&per_page=100`,
      "-q",
      ".workflow_runs[] | [.path, .head_branch, .conclusion, .run_attempt, .run_started_at, .updated_at, .html_url] | @tsv",
    ])
      .split("\n")
      .filter(Boolean)) {
      const [
        path = "",
        branch = "",
        conclusion = "",
        attempt = "1",
        start = "",
        end = "",
        url = "",
      ] = line.split("\t");
      runs.push({
        path,
        branch,
        conclusion,
        attempt: Number(attempt),
        min: (Date.parse(end) - Date.parse(start)) / 60_000,
        url,
      });
    }
  }
  const byWorkflow = new Map<
    string,
    { workflow: string; runs: number; min: number; red: number }
  >();
  // Day windows share their boundary date, so a run can come back twice.
  const seen = new Set<string>();
  const unique = runs.filter((r) => !seen.has(r.url) && Boolean(seen.add(r.url)));
  for (const r of unique) {
    const w = byWorkflow.get(r.path) ?? { workflow: r.path, runs: 0, min: 0, red: 0 };
    w.runs++;
    w.min += Number.isFinite(r.min) ? r.min : 0;
    if (r.conclusion === "failure") w.red++;
    byWorkflow.set(r.path, w);
  }
  const main = unique.filter((r) => r.branch === mainBranch);
  return {
    workflows: [...byWorkflow.values()].sort((a, b) => b.min - a.min),
    mainReruns: main.filter((r) => r.attempt > 1).map((r) => r.url),
    mainRed: main.filter((r) => r.conclusion === "failure").map((r) => `${r.path} ${r.url}`),
  };
};

const RUN_TSV =
  "[.id, .path, .event, .head_branch, .head_sha, .status, .conclusion, .run_attempt, .created_at] | @tsv";
const parseRuns = (out: string): Array<Run> =>
  out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [
        id = "",
        path = "",
        event = "",
        branch = "",
        sha = "",
        status = "",
        conclusion = "",
        attempt = "1",
        created = "",
      ] = line.split("\t");
      return {
        id,
        path,
        event,
        branch,
        sha,
        status,
        conclusion,
        attempt: Number(attempt),
        created: Date.parse(created),
      };
    });
const iso = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
const runsQuery = (from: number, to: number, extra = "") =>
  `repos/{owner}/{repo}/actions/runs?created=${iso(from)}..${iso(to - 1000)}${extra}&exclude_pull_requests=true&per_page=100`;

/** Runs over [from, to), split until each window is under the API's 1,000-result cap. */
const listRuns = async (from: number, to: number, cache: string): Promise<Array<Run>> => {
  const file = NodePath.join(cache, `runs-${from}-${to}.json`);
  const old = to < Date.now() - 2 * DAY;
  if (old && NodeFS.existsSync(file)) {
    return refreshRuns(JSON.parse(NodeFS.readFileSync(file, "utf8")) as Array<Run>, from, to, file);
  }
  const query = runsQuery(from, to);
  const total = Number(
    (
      await ghAsync(["api", query.replace("per_page=100", "per_page=1"), "-q", ".total_count"])
    ).trim(),
  );
  let runs: Array<Run>;
  if (total > 900 && to - from > 15 * 60_000) {
    const mid = from + Math.floor((to - from) / 2);
    runs = [...(await listRuns(from, mid, cache)), ...(await listRuns(mid, to, cache))];
  } else {
    runs =
      total > 0
        ? parseRuns(
            await ghAsync(["api", "--paginate", query, "-q", `.workflow_runs[] | ${RUN_TSV}`]),
          )
        : [];
  }
  if (old && runs.every((r) => r.status === "completed"))
    NodeFS.writeFileSync(file, JSON.stringify(runs));
  return runs;
};

/** A finished window still changes when a run is re-run: re-read its red and unfinished runs. */
const refreshRuns = async (
  runs: Array<Run>,
  from: number,
  to: number,
  file: string,
): Promise<Array<Run>> => {
  const red = new Map(
    parseRuns(
      await ghAsync([
        "api",
        "--paginate",
        runsQuery(from, to, "&status=failure"),
        "-q",
        `.workflow_runs[] | ${RUN_TSV}`,
      ]),
    ).map((r) => [r.id, r]),
  );
  let changed = false;
  const out = await pool(runs, 4, async (r) => {
    const now = red.get(r.id);
    if (now !== undefined) {
      if (now.attempt !== r.attempt || now.conclusion !== r.conclusion) changed = true;
      return now;
    }
    if (r.status === "completed" && r.conclusion !== "failure") return r;
    const [fresh] = parseRuns(
      await ghAsync(["api", `repos/{owner}/{repo}/actions/runs/${r.id}`, "-q", RUN_TSV]),
    );
    if (fresh !== undefined) changed = true;
    return fresh ?? r;
  });
  if (changed) NodeFS.writeFileSync(file, JSON.stringify(out));
  return out;
};

interface CiJobsReport {
  readonly days: number;
  readonly runs: number;
  readonly jobRuns: number;
  readonly unread: number;
  readonly unreadRed: number;
  readonly jobs: ReadonlyArray<JobRow>;
}

const ciJobs = async (
  days: number,
  options: { sample: number; maxCalls: number; repo: string } & Omit<
    TallyOptions,
    "now" | "workflowSrc" | "incomplete"
  >,
): Promise<CiJobsReport> => {
  const cache =
    process.env.CI_JOBS_CACHE ??
    NodePath.join(NodeOS.homedir(), ".cache", "test-prune-ci-jobs", options.repo.replace("/", "-"));
  NodeFS.mkdirSync(cache, { recursive: true });
  // Windows on fixed 6-hour UTC boundaries, so last night's cached ones match tonight's.
  const now = Date.now();
  const start = Math.floor((now - days * DAY) / (DAY / 4)) * (DAY / 4);
  const windows: Array<[number, number]> = [];
  for (let t = start; t < now; t += DAY / 4) windows.push([t, Math.min(now, t + DAY / 4)]);
  const seen = new Set<string>();
  const runs = (await pool(windows, 4, ([a, b]) => listRuns(a, b, cache)))
    .flat()
    .filter((r) => !seen.has(r.id) && Boolean(seen.add(r.id)));
  const picked = pickRuns(runs, options.sample);
  let budget = options.maxCalls;
  try {
    const left = (
      JSON.parse(await ghAsync(["api", "rate_limit"])) as {
        resources: { core: { remaining: number } };
      }
    ).resources.core.remaining;
    budget = Math.min(options.maxCalls, Math.max(0, left - 1000));
  } catch {}
  const jobsByRun = new Map<string, ReadonlyArray<Job>>();
  const todo: Array<WeightedRun> = [];
  for (const r of picked) {
    const file = NodePath.join(cache, `jobs-${r.id}-${r.attempt}.json`);
    if (NodeFS.existsSync(file))
      jobsByRun.set(r.id, JSON.parse(NodeFS.readFileSync(file, "utf8")) as Array<Job>);
    else todo.push(r);
  }
  // Red runs first (the catches), then newest: when the budget runs out, the last day is read.
  todo.sort(
    (a, b) =>
      Number(b.conclusion === "failure") - Number(a.conclusion === "failure") ||
      b.created - a.created,
  );
  const work = todo.slice(0, budget);
  let unread = todo.length - work.length;
  let unreadRed = todo.slice(budget).filter((r) => r.conclusion === "failure").length;
  const time = (s: string | undefined) => (s ? Date.parse(s) : 0);
  await pool(work, 6, async (r) => {
    try {
      const out = await ghAsync([
        "api",
        "--paginate",
        `repos/{owner}/{repo}/actions/runs/${r.id}/jobs?filter=all&per_page=100`,
        "-q",
        ".jobs[] | [.name, .conclusion, .run_attempt, .created_at, .started_at, .completed_at] | @tsv",
      ]);
      const jobs = out
        .split("\n")
        .filter(Boolean)
        .map((line): Job => {
          const [name = "", conclusion = "", attempt = "1", c, s, e] = line.split("\t");
          return {
            name,
            conclusion,
            attempt: Number(attempt),
            created: time(c),
            started: time(s),
            completed: time(e),
          };
        });
      jobsByRun.set(r.id, jobs);
      NodeFS.writeFileSync(
        NodePath.join(cache, `jobs-${r.id}-${r.attempt}.json`),
        JSON.stringify(jobs),
      );
    } catch {
      unread++;
      if (r.conclusion === "failure") unreadRed++;
    }
  });
  console.error(
    `ci-jobs: ${runs.length} runs, ${picked.length} picked, ${work.length} read now, ${unread} unread`,
  );
  const read = new Map(picked.filter((r) => jobsByRun.has(r.id)).map((r) => [r.id, r]));
  const weighted = runs.map((r) => read.get(r.id) ?? { ...r, weight: 0 });
  const workflowSrc = (file: string) => {
    const path = NodePath.join(".github", "workflows", file);
    return NodeFS.existsSync(path) ? NodeFS.readFileSync(path, "utf8") : null;
  };
  return {
    days,
    runs: runs.length,
    jobRuns: read.size,
    unread,
    unreadRed,
    jobs: tallyJobs(weighted, jobsByRun, {
      now,
      workflowSrc,
      incomplete: unreadRed > 0,
      protect: options.protect,
      follower: options.follower,
      demoteMinPerPr: options.demoteMinPerPr,
    }),
  };
};

const printCiJobs = (r: CiJobsReport, top: number, demoteMin: number) => {
  console.log(
    `# CI trim: jobs by cost, last ${r.days} days\n\n${r.runs} runs; jobs read for ${r.jobRuns} (every red run, a sample of the rest, scaled).` +
      (r.unread
        ? ` ${r.unread} runs not read (API budget or errors): minutes are low by that much.`
        : "") +
      (r.unreadRed ? ` ${r.unreadRed} of them red: no job is demoted this run.` : "") +
      `\nA demotion candidate caught nothing as the only red check and costs over ${demoteMin} runner-min per PR. Protected jobs are never demoted.\n`,
  );
  console.log(
    "| job | runner min | queue min | 24 h min | per PR | p50/p95 min | red | only-red caught / flake | main red / flake | cancelled | call |",
  );
  console.log("|---|---|---|---|---|---|---|---|---|---|---|");
  for (const j of r.jobs.filter((x) => x.call !== "gone").slice(0, top)) {
    console.log(
      `| ${j.job} | ${j.runnerMin} | ${j.queueMin} | ${j.last24hMin} | ${j.perPrMin} | ${j.p50}/${j.p95} | ${j.red} | ${j.uniqueCatch}/${j.uniqueFlake} | ${j.mainRed}/${j.mainFlake} | ${j.cancelled} | ${j.call} |`,
    );
  }
  const gone = r.jobs.filter((x) => x.call === "gone");
  if (gone.length > 0) {
    console.log(
      `\nNo longer in the workflow files: ${gone
        .slice(0, 15)
        .map((j) => `${j.job} ${j.runnerMin} min`)
        .join(", ")}`,
    );
  }
};

const gateText = (gates: ReadonlyArray<Gate>) =>
  gates.length === 0
    ? "no CI job"
    : gates
        .map(
          (g) =>
            `${g.job}${g.required ? " (required)" : ""}${g.mode === "changed only" ? " (changed only)" : ""}`,
        )
        .join(", ");

const main = async (argv: ReadonlyArray<string>): Promise<number> => {
  const arg = (name: string, fallback: string) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1]! : fallback;
  };
  const args = (name: string) =>
    argv.flatMap((a, i) => (a === name && argv[i + 1] ? [argv[i + 1]!] : []));
  process.chdir(git("rev-parse", "--show-toplevel").trim());
  if (argv.includes("--ci-jobs")) {
    const demoteMinPerPr = Number(arg("--demote-min", "5"));
    const follower = arg("--follower", "");
    const report = await ciJobs(Number(arg("--days", "14")), {
      sample: Number(arg("--sample", "12")),
      maxCalls: Number(arg("--max-calls", "1500")),
      repo: run("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"]).trim(),
      protect: args("--protect").map((re) => new RegExp(re)),
      follower: follower === "" ? null : new RegExp(follower),
      demoteMinPerPr,
    });
    if (argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
    else printCiJobs(report, Number(arg("--top", "15")), demoteMinPerPr);
    return 0;
  }
  const days = Number(arg("--days", "7"));
  const graceDays = Number(arg("--grace", "28"));
  const keptPath = arg("--kept", "test-prune-kept.json");
  const upstreamRef = arg("--upstream", "");
  const tests = new RegExp(arg("--tests", DEFAULT_TESTS));
  const tracked = git("ls-files").split("\n").filter(Boolean);
  const keptFile = NodeFS.existsSync(keptPath);
  const kept = keptFile
    ? ((JSON.parse(NodeFS.readFileSync(keptPath, "utf8")) as { files?: Record<string, string> })
        .files ?? {})
    : {};
  const upstream = new Set(
    upstreamRef === ""
      ? []
      : git("ls-tree", "-r", "--name-only", upstreamRef).split("\n").filter(Boolean),
  );
  const paths = tracked.filter((path) => tests.test(path));
  const gates = currentGates(tracked);
  const added = addedWithin(Math.max(graceDays, days) + 1);
  const rows = inventory({
    paths,
    read: (path) => NodeFS.readFileSync(path, "utf8"),
    kept,
    upstream,
    added,
    churn: churnWithin(Number(arg("--churn-days", "90"))),
    gates: (path) => gates.gatesOf(path),
    graceDays,
    today: Date.now(),
  });
  const judged = rows.filter((r) => r.state !== "upstream");
  const byJob = new Map<string, { always: number; changed: number; required: boolean }>();
  for (const row of judged) {
    for (const gate of row.gates) {
      const n = byJob.get(gate.job) ?? { always: 0, changed: 0, required: gate.required };
      if (gate.mode === "always") n.always++;
      else n.changed++;
      byJob.set(gate.job, n);
    }
  }
  const mainBranch =
    ghLines(["repo", "view", "--json", "defaultBranchRef", "-q", ".defaultBranchRef.name"])[0] ??
    "main";
  const report = {
    counts: Object.fromEntries(
      (["kept", "upstream", "grace", "unjudged"] as const).map((s) => [
        s,
        rows.filter((r) => r.state === s).length,
      ]),
    ),
    unjudged: rows.filter((r) => r.state === "unjudged"),
    grace: rows.filter((r) => r.state === "grace"),
    sourceShape: judged.filter((r) => r.shape).map((r) => ({ path: r.path, state: r.state })),
    addedThisWindow: judged
      .filter((r) => r.age !== null && r.age <= days)
      .map((r) => ({ path: r.path, age: r.age })),
    staleKept: Object.keys(kept).filter((path) => !NodeFS.existsSync(path)),
    gates: [...byJob.entries()].sort((a, b) => b[1].always - a[1].always),
    ungated: judged.filter((r) => r.gates.length === 0).length,
    ci: argv.includes("--ci") ? ciTally(days, mainBranch) : null,
  };
  if (argv.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
    return 0;
  }
  const list = (title: string, xs: ReadonlyArray<string>) =>
    console.log(`\n## ${title} (${xs.length})\n${xs.map((x) => `- ${x}`).join("\n")}`);
  console.log(
    `# Test prune inventory\n\n${Object.entries(report.counts)
      .map(([k, v]) => `${k} ${v}`)
      .join(" · ")} (${rows.length} test files)` +
      (keptFile
        ? ""
        : `\nNo kept list at ${keptPath} yet: create it as {"files": {}} when the first file is kept.`) +
      (upstreamRef === ""
        ? ""
        : `\nFiles that exist at ${upstreamRef} are upstream's and are not judged.`),
  );
  list(
    "Unjudged: judge each against the doctrine (lines, commits in the churn window, CI jobs that run it)",
    report.unjudged.map(
      (r) => `${r.path}\t${r.lines} lines\t${r.churn} commits\t${gateText(r.gates)}`,
    ),
  );
  list(
    `In grace (added under ${graceDays} days ago): judged once ${graceDays} days old`,
    report.grace.map((r) => `${r.path}\t${r.age} days`),
  );
  list(
    "Source-shape tests (read source or catalog text): a refactor PR may delete them",
    report.sourceShape.map((r) => `${r.path}\t${r.state}`),
  );
  list(
    `Test files added in the last ${days} days`,
    report.addedThisWindow.map((r) => `${r.path}\t${r.age} days`),
  );
  list("Kept entries whose file is gone: remove them", report.staleKept);
  list("CI jobs that run these tests (heuristic over the workflow text; upstream files left out)", [
    ...report.gates.map(
      ([job, n]) =>
        `${job}${n.required ? " (required)" : ""}\t${n.always} files always, ${n.changed} only when changed`,
    ),
    `no CI job\t${report.ungated} files`,
  ]);
  if (report.ci !== null) {
    list(
      `CI wall minutes per workflow, last ${days} days`,
      report.ci.workflows
        .slice(0, 15)
        .map((w) => `${w.workflow}\t${w.runs} runs\t${Math.round(w.min)} min\t${w.red} red`),
    );
    list(`Reruns on ${mainBranch} (flake signal)`, report.ci.mainReruns);
    list(`Red runs on ${mainBranch}`, report.ci.mainRed);
  }
  return 0;
};

if (
  process.argv[1] !== undefined &&
  NodeURL.fileURLToPath(import.meta.url) === NodePath.resolve(process.argv[1])
) {
  process.exit(await main(process.argv.slice(2)));
}
