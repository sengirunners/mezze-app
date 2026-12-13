import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { ZmError } from "./schema.ts";

/** One workflow whose latest run on main failed. */
export const ZmMainRedWorkflow = Schema.Struct({
  workflow: Schema.String,
  url: Schema.String,
  at: Schema.String,
  /** The failed jobs' names; empty when GitHub did not say. */
  jobs: Schema.Array(Schema.String),
});
export type ZmMainRedWorkflow = typeof ZmMainRedWorkflow.Type;

export const ZmMainCi = Schema.Struct({
  /** Only repos whose main is red; a green or unreadable repo is absent. */
  red: Schema.Array(
    Schema.Struct({
      project: Schema.String,
      repo: Schema.String,
      workflows: Schema.Array(ZmMainRedWorkflow),
    }),
  ),
});
export type ZmMainCi = typeof ZmMainCi.Type;

const GhRun = Schema.Struct({
  databaseId: Schema.Number,
  workflowName: Schema.String,
  status: Schema.String,
  conclusion: Schema.String,
  createdAt: Schema.String,
  url: Schema.String,
  event: Schema.String,
});
export type GhRun = typeof GhRun.Type;

const GhJobs = Schema.Struct({
  jobs: Schema.Array(Schema.Struct({ name: Schema.String, conclusion: Schema.String })),
});

const RED = new Set(["failure", "timed_out", "startup_failure"]);
// A cancelled or skipped run says nothing about main; the run before it does.
const SILENT = new Set(["cancelled", "skipped", "neutral", "stale", ""]);

/**
 * Workflows whose latest finished push run on main failed, newest first. Scheduled and
 * dispatched runs are left out: a nightly backup failing is not main being red.
 */
export function redWorkflows(runs: ReadonlyArray<GhRun>): GhRun[] {
  const latest = new Map<string, GhRun>();
  for (const run of [...runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    if (run.event !== "push" || run.status !== "completed" || SILENT.has(run.conclusion)) continue;
    if (!latest.has(run.workflowName)) latest.set(run.workflowName, run);
  }
  return [...latest.values()].filter((run) => RED.has(run.conclusion));
}

export const ProjectRemotes = Schema.Array(
  Schema.Struct({
    slug: Schema.String,
    remotes: Schema.optionalKey(Schema.Array(Schema.String)),
    areas: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          name: Schema.String,
          remotes: Schema.optionalKey(Schema.Array(Schema.String)),
        }),
      ),
    ),
  }),
);

const GITHUB_REMOTE = /^github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/;

/** Each GitHub repo a zm project (or one of its areas) names, once, with the project it belongs to. */
export function projectRepos(
  projects: typeof ProjectRemotes.Type,
): Array<{ project: string; repo: string }> {
  const seen = new Map<string, string>();
  for (const project of projects) {
    const remotes = [
      ...(project.remotes ?? []).map((remote) => ({ label: project.slug, remote })),
      ...(project.areas ?? []).flatMap((area) =>
        (area.remotes ?? []).map((remote) => ({ label: `${project.slug}/${area.name}`, remote })),
      ),
    ];
    for (const { label, remote } of remotes) {
      const repo = GITHUB_REMOTE.exec(remote)?.[1];
      if (repo && !seen.has(repo)) seen.set(repo, label);
    }
  }
  return [...seen].map(([repo, project]) => ({ project, repo }));
}

type Json = <S extends Schema.Top>(
  args: ReadonlyArray<string>,
  schema: S,
  bin?: string,
) => Effect.Effect<S["Type"], ZmError, S["DecodingServices"]>;

const RUNS_LOOKED_AT = 40;
/** gh calls are a few per repo; every client shares one look this often. */
export const MAIN_CI_TTL = Duration.minutes(2);

/** Reads main's CI for every repo zm knows through `gh`; a repo gh cannot read is skipped. */
export const readMainCi = Effect.fn("zm.mainCi")(function* (json: Json, gh: string) {
  const projects = yield* json(["project", "ls", "--json"], ProjectRemotes);
  const red = yield* Effect.forEach(
    projectRepos(projects),
    ({ project, repo }) =>
      json(
        [
          "run",
          "list",
          `--repo=${repo}`,
          "--branch=main",
          `--limit=${RUNS_LOOKED_AT}`,
          "--json=databaseId,workflowName,status,conclusion,createdAt,url,event",
        ],
        Schema.Array(GhRun),
        gh,
      ).pipe(
        Effect.flatMap((runs) =>
          Effect.forEach(redWorkflows(runs), (run) =>
            json(
              ["run", "view", String(run.databaseId), `--repo=${repo}`, "--json=jobs"],
              GhJobs,
              gh,
            ).pipe(
              Effect.map((view) =>
                view.jobs.filter((job) => RED.has(job.conclusion)).map((job) => job.name),
              ),
              Effect.orElseSucceed((): string[] => []),
              Effect.map((jobs) => ({
                workflow: run.workflowName,
                url: run.url,
                at: run.createdAt,
                jobs,
              })),
            ),
          ),
        ),
        Effect.map((workflows) => (workflows.length > 0 ? [{ project, repo, workflows }] : [])),
        Effect.orElseSucceed(() => []),
      ),
    { concurrency: 4 },
  );
  return { red: red.flat() };
});
