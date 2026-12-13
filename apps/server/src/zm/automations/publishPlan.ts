/**
 * What publishing would do, read before anything is published (docs/zm/automations.md, "Team
 * automations"): where each job is now, where it would go, what a reader of that zm project
 * would see and who they are. Writes nothing. Also the rules for the choices that change it.
 */
import type { ScheduledTask } from "@t3tools/contracts";
import {
  type AutomationPublishItem,
  type AutomationPublishState,
  ZM_PROJECT_SLUG,
  type ZmAutomationProjectsSetInput,
  type ZmAutomationPublishPlan,
} from "@t3tools/zm-client/automations";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as AutomationStore from "./AutomationStore.ts";
import type { HomeClaimShape } from "./HomeClaim.ts";
import type { PublishLookupsShape } from "./publishLookups.ts";
import * as RecordLinks from "./RecordLinks.ts";
import { keptHere, projectOf, taskProject } from "./StoreMode.ts";

export class AutomationFileError extends Schema.TaggedError<AutomationFileError>()(
  "AutomationFileError",
  { message: Schema.String },
) {}

const NOT_A_SLUG = "A zm project is named by its slug, such as `harbor`.";

const TEAM_CHOICE_NEEDED =
  'This install publishes jobs into zm projects, so a new job needs a choice: put `team: <zm project>` in its file to publish it there, or pass `visibility: "this_machine"` to keep it on this machine.';

const TEAM_CHOICE_BOTH = 'The file names a `team` and `visibility` is "this_machine": choose one.';

/** The refusal for a new job saved by an agent with no say on who reads it, or null. */
export const teamChoiceRefusal = (input: {
  readonly listed: ReadonlyArray<string>;
  readonly team: string | null;
  readonly thisMachine: boolean;
}): string | null => {
  if (input.thisMachine && input.team !== null) return TEAM_CHOICE_BOTH;
  if (input.listed.length > 0 && input.team === null && !input.thisMachine) {
    return TEAM_CHOICE_NEEDED;
  }
  return null;
};

/** The `team` to set: a slug, or null to keep the job on this machine. */
export const checkedTeam = Effect.fn("zm.automations.checkedTeam")(function* (team: string | null) {
  if (team !== null && !ZM_PROJECT_SLUG.test(team)) {
    return yield* new AutomationFileError({ message: NOT_A_SLUG });
  }
  return team;
});

// Run results are left to `share`, which the review screen lets a person change before publishing.
const exposedTo = (project: string): ReadonlyArray<string> => [
  `Its name, schedule and full prompt, to people in zm project ${project}.`,
  "Its past versions, up to 50.",
];

const statusOf = (task: Pick<ScheduledTask, "enabled" | "schedule">) =>
  task.enabled ? "active" : task.schedule.type === "once" ? "finished" : "disabled";

const whyOf = (input: {
  readonly status: AutomationPublishItem["status"];
  readonly state: AutomationPublishState;
  readonly team: string | null;
  readonly suggested: string | null;
}): string => {
  if (input.state.kind === "kept") return input.state.reason;
  if (input.state.kind === "unpublishing") {
    return `The next pass takes it off ${input.state.project}.`;
  }
  if (input.state.kind === "moving") {
    return `The next pass moves it from ${input.state.from} to ${input.state.to}.`;
  }
  if (input.team !== null) return `Its file names team ${input.team}.`;
  if (input.status === "finished")
    return "A finished one-time job: never suggested for publishing.";
  if (input.status === "disabled") return "Turned off: never suggested for publishing.";
  if (input.suggested === null) {
    return "Its folder belongs to no zm project, so nothing is suggested and it stays on this machine.";
  }
  return `Its folder belongs to zm project ${input.suggested}; nothing is published until a team is chosen.`;
};

export const publishPlan = Effect.fn("zm.automations.publishPlan")(function* (input: {
  readonly tasks: ReadonlyArray<ScheduledTask>;
  readonly taskIds: ReadonlyArray<string> | undefined;
  /** The projects this server publishes into now. */
  readonly projects: ReadonlyArray<string>;
  readonly lookups: Option.Option<PublishLookupsShape>;
}) {
  const sql = yield* SqlClient.SqlClient;
  const { lookups } = input;
  const wanted = input.taskIds === undefined ? null : new Set(input.taskIds);
  const missing = (input.taskIds ?? []).filter((id) => !input.tasks.some((task) => task.id === id));
  if (missing.length > 0) {
    return yield* new AutomationFileError({ message: `No task ${missing.join(", ")}.` });
  }
  const tasks = input.tasks.filter((task) => wanted === null || wanted.has(task.id));
  const metas = yield* AutomationStore.readAllMeta();
  const links = new Map((yield* RecordLinks.readLinks()).map((link) => [link.taskId, link]));
  const roots = new Map(
    (yield* sql<{ readonly id: string; readonly root: string }>`
      SELECT project_id AS id, workspace_root AS root FROM projection_projects
    `).map((row) => [row.id, row.root]),
  );

  const activeRoots = [
    ...new Set(
      tasks.flatMap((task) => {
        const root = roots.get(task.projectId);
        return statusOf(task) === "active" && root !== undefined ? [root] : [];
      }),
    ),
  ];
  const suggestions = new Map(
    yield* Effect.forEach(
      activeRoots,
      (root) =>
        Option.isSome(lookups)
          ? lookups.value.zmProjectOf(root).pipe(Effect.map((slug) => [root, slug] as const))
          : Effect.succeed([root, undefined] as const),
      { concurrency: 4 },
    ),
  );

  const items = tasks.map((task): AutomationPublishItem => {
    const meta = metas.get(task.id)?.meta ?? AutomationStore.DEFAULT_META;
    const link = links.get(task.id) ?? null;
    const status = statusOf(task);
    const held = keptHere({ projects: input.projects }, meta);
    const linked = taskProject({ projects: input.projects }, task, meta, link);
    const wanted = projectOf({ projects: input.projects }, task, meta);
    const state: AutomationPublishState =
      link !== null && linked !== null
        ? wanted === linked
          ? { kind: "published", project: linked }
          : wanted === null
            ? { kind: "unpublishing", project: linked }
            : { kind: "moving", from: linked, to: wanted }
        : held !== null
          ? { kind: "kept", reason: held }
          : wanted !== null
            ? { kind: "publishing", project: wanted }
            : { kind: "local" };
    const root = roots.get(task.projectId);
    const suggested =
      status === "active" && root !== undefined ? (suggestions.get(root) ?? null) : null;
    const target = meta.team ?? suggested;
    return {
      taskId: task.id,
      title: task.title,
      status,
      state,
      team: meta.team,
      suggested,
      share: meta.share,
      why: whyOf({ status, state, team: meta.team, suggested }),
      exposed: target === null ? [] : exposedTo(target),
    };
  });

  const targets = [
    ...new Set(
      items.flatMap((item) => item.team ?? (item.suggested === null ? [] : [item.suggested])),
    ),
  ];
  const readers = yield* Effect.forEach(
    targets,
    (project) =>
      Option.isSome(lookups)
        ? lookups.value.readers(project).pipe(Effect.map((names) => ({ project, names })))
        : Effect.succeed({ project, names: null }),
    { concurrency: 4 },
  );
  const file = Option.isSome(lookups) ? yield* lookups.value.projectsFile.read : undefined;
  return {
    items,
    readers,
    runningProjects: input.projects,
    fileProjects: file === undefined || file === "unreadable" ? null : file,
    fileUnreadable: file === "unreadable",
    envWins: Option.isSome(lookups) && lookups.value.envProjects !== undefined,
    storeFile: Option.isSome(lookups) ? ((yield* lookups.value.storeFile) ?? null) : null,
    storeEnvWins: Option.isSome(lookups) && lookups.value.envStore,
  } satisfies ZmAutomationPublishPlan;
});

/**
 * Adds and removes zm projects on the brick's file and hands the new list to the running claim,
 * so the next look publishes into an added project and takes a removed one's jobs back.
 */
export const setPublishProjects = Effect.fn("zm.automations.setPublishProjects")(function* (
  input: ZmAutomationProjectsSetInput,
  claim: Pick<HomeClaimShape, "projects" | "setProjects"> | null,
  found: Option.Option<PublishLookupsShape>,
) {
  if (Option.isNone(found)) {
    return yield* new AutomationFileError({
      message: "This server cannot change its publish list.",
    });
  }
  const lookups = found.value;
  if (lookups.envProjects !== undefined) {
    return yield* new AutomationFileError({
      message:
        "The list is set by Z3_AUTOMATION_PROJECTS, which wins over the file; change it there and restart.",
    });
  }
  const add = input.add ?? [];
  if (add.some((name) => !ZM_PROJECT_SLUG.test(name))) {
    return yield* new AutomationFileError({ message: NOT_A_SLUG });
  }
  const gone = new Set(input.remove ?? []);
  const before = claim === null ? [] : yield* claim.projects;
  const { projects, live } = yield* lookups.projectsFile.update(
    (file) =>
      file === "unreadable"
        ? Effect.fail(
            new AutomationFileError({
              message: "The projects file is unreadable; fix or remove it first.",
            }),
          )
        : Effect.succeed([
            ...new Set([...(file ?? before).filter((name) => !gone.has(name)), ...add]),
          ]),
    // Under the file's lock, so two setters leave the claim on the list the file kept.
    (written) =>
      (claim === null ? Effect.succeed(false) : claim.setProjects(written)).pipe(
        Effect.map((live) => ({ projects: written, live })),
      ),
  );
  const running = live ? projects : before;
  return {
    projects,
    runningProjects: running,
    restartNeeded:
      projects.length !== running.length || projects.some((name, at) => name !== running[at]),
    ...(projects.length === 0
      ? {
          warning:
            "With no projects listed, every published job comes off zm; they keep running on this machine.",
        }
      : {}),
  };
});
