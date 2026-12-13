/**
 * Where an automation's definition is kept (docs/zm/automations.md): `z3` keeps today's behaviour,
 * `zm` makes the project's zm records the store. One switch per server, `Z3_AUTOMATION_STORE` else
 * the brick's store file, read at start; `Z3_AUTOMATION_PROJECTS` lists the projects it publishes into.
 */
import { type AutomationStoreMode, ZM_PROJECT_SLUG } from "@t3tools/zm-client/automations";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";
import type { AutomationMeta } from "./AutomationStore.ts";
import type { Link } from "./RecordLinks.ts";

export type { AutomationStoreMode };

export interface StoreSettings {
  readonly mode: AutomationStoreMode;
  /**
   * The zm projects this install may publish into (`Z3_AUTOMATION_PROJECTS`, else the brick's
   * projects file in the state dir), in order. Each has its own claim and records.
   */
  readonly projects: ReadonlyArray<string>;
  /**
   * Whether this server claims homes at all: no dev server unless told to, and in `z3` mode only
   * with a project listed.
   */
  readonly claims: boolean;
  /** Why `zm` mode was asked for but is not on, said once at start. */
  readonly misconfigured: string | null;
}

/** What a running server never changes: its list is the claim's (`HomeClaimShape.projects`). */
export type FixedStoreSettings = Omit<StoreSettings, "projects">;

export const PROJECTS_FILE_UNREADABLE =
  "The zm automation projects file is unreadable; automations stay in Mezze until it is fixed.";

export const ZM_PROJECT_NOT_SLUG =
  "Z3_AUTOMATION_PROJECTS names zm projects by slug, such as `harbor`; the list is ignored until every name is one.";

/** A list as typed: names split by commas or spaces, so `zm, sengi` and `zm sengi` agree. */
export const parseProjects = (text: string | undefined): ReadonlyArray<string> | undefined => {
  const names = (text ?? "").split(/[\s,]+/).filter((name) => name !== "");
  return names.length === 0 ? undefined : names;
};

export const readStoreSettings = (input: {
  readonly store: string | undefined;
  /** The env list, which wins over the file. */
  readonly projects: ReadonlyArray<string> | undefined;
  /** The brick's file: its list, or "unreadable". */
  readonly projectsFile?: ReadonlyArray<string> | "unreadable" | undefined;
  /** `Z3_ZM_PROJECT`, the one project of an install from before the list: the last fallback. */
  readonly zmProject?: string | undefined;
  readonly sync: string | undefined;
  readonly devServer: boolean;
}): StoreSettings => {
  const file = input.projectsFile === "unreadable" ? [] : input.projectsFile;
  const named = input.projects ?? file ?? parseProjects(input.zmProject) ?? [];
  // A list that can't be read is not an empty one: an empty list in `zm` mode unpublishes
  // every job, so a typo or a broken file keeps the store in Z3 instead.
  const misread =
    input.projectsFile === "unreadable" && input.projects === undefined
      ? PROJECTS_FILE_UNREADABLE
      : named.some((name) => !ZM_PROJECT_SLUG.test(name))
        ? ZM_PROJECT_NOT_SLUG
        : null;
  const projects = misread === null ? [...new Set(named)] : [];
  const wantsZm = input.store?.trim().toLowerCase() === "zm";
  // A dev server's seeded tasks carry the real install's ids: it never claims unless told to.
  const allowed = !input.devServer || input.sync?.trim() === "1";
  if (wantsZm && misread !== null) {
    return { mode: "z3", projects, claims: false, misconfigured: misread };
  }
  // `zm` mode with nothing listed publishes nothing, and claims only what links still hold.
  const claims = allowed && (wantsZm || projects.length > 0);
  return { mode: wantsZm ? "zm" : "z3", projects, claims, misconfigured: misread };
};

/**
 * The one seam that decides which zm project a task is published into: the job's `team` when it
 * is on this install's list, else null, a job that stays on this machine.
 */
export const projectOf = (
  settings: Pick<StoreSettings, "projects">,
  _task: { readonly id: string },
  meta: Pick<AutomationMeta, "team"> | null,
): string | null => {
  const team = meta?.team?.trim() ?? "";
  return team !== "" && settings.projects.includes(team) ? team : null;
};

/** Why a job that names a team stays on this machine, or null. */
export const keptHere = (
  settings: Pick<StoreSettings, "projects">,
  meta: Pick<AutomationMeta, "team">,
): string | null => {
  const team = meta.team?.trim() ?? "";
  if (team === "" || settings.projects.includes(team)) return null;
  return `Kept on this machine: zm project ${team} is not on this install's list.`;
};

/**
 * A link's project; a link from before links kept one is from the one-project install, so the
 * first listed; a task with no link is its `team`'s (`projectOf`).
 */
export const taskProject = (
  settings: Pick<StoreSettings, "projects">,
  task: { readonly id: string },
  meta: Pick<AutomationMeta, "team"> | null,
  link: Pick<Link, "zmProject"> | null,
): string | null => {
  if (link === null) return projectOf(settings, task, meta);
  return link.zmProject !== "" ? link.zmProject : (settings.projects[0] ?? null);
};

export class ZmAutomationStoreSettings extends Context.Service<
  ZmAutomationStoreSettings,
  StoreSettings
>()("t3/zm/automations/StoreMode/ZmAutomationStoreSettings") {}

export const env = (name: string) =>
  Config.option(Config.String(name)).pipe(Effect.map(Option.getOrUndefined));

/** The brick's own list, beside the install file, for an install started where env can't be set. */
export const PROJECTS_FILE = "zm-automation-projects.json";

const decodeProjectsFile = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ projects: Schema.Array(Schema.String) })),
);

/** The file's list; a missing file is none, and an unreadable one is said. */
export const readProjectsFile = Effect.fn("zm.automations.storeMode.readProjectsFile")(function* (
  file: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const read = yield* Effect.result(fileSystem.readFileString(file));
  if (read._tag === "Failure") {
    if (read.failure.reason._tag === "NotFound") return undefined;
    // One that can't be read must not read as an empty list, which would take every job back.
    yield* Effect.logError("zm automations: the projects file can't be read", {
      file,
      error: read.failure.message,
    });
    return "unreadable" as const;
  }
  const decoded = decodeProjectsFile(read.success);
  if (Option.isNone(decoded)) {
    yield* Effect.logError("zm automations: the projects file is unreadable", { file });
    return "unreadable" as const;
  }
  return decoded.value.projects.map((name) => name.trim()).filter((name) => name !== "");
});

/** The brick's own mode file, beside the projects file; `Z3_AUTOMATION_STORE` wins over it. */
export const STORE_FILE = "zm-automation-store.json";

const decodeStoreFile = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ mode: Schema.Literals(["zm", "z3"]) })),
);

export const encodeStoreFile = Schema.encodeSync(
  Schema.fromJsonString(Schema.Struct({ mode: Schema.Literals(["zm", "z3"]) })),
);

/**
 * The file's mode; none when it is missing or unreadable. An unreadable file keeps the store in
 * Z3, the mode that unpublishes nothing.
 */
export const readStoreFile = Effect.fn("zm.automations.storeMode.readStoreFile")(function* (
  file: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const read = yield* Effect.result(fileSystem.readFileString(file));
  if (read._tag === "Failure") {
    if (read.failure.reason._tag !== "NotFound") {
      yield* Effect.logError("zm automations: the store file can't be read", { file });
    }
    return undefined;
  }
  const decoded = decodeStoreFile(read.success);
  if (Option.isNone(decoded)) {
    yield* Effect.logError("zm automations: the store file is unreadable", { file });
    return undefined;
  }
  return decoded.value.mode;
});

export const layer = Layer.effect(
  ZmAutomationStoreSettings,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const settings = readStoreSettings({
      store:
        (yield* env("Z3_AUTOMATION_STORE")) ??
        (yield* readStoreFile(path.join(config.stateDir, STORE_FILE))),
      projects: parseProjects(yield* env("Z3_AUTOMATION_PROJECTS")),
      projectsFile: yield* readProjectsFile(path.join(config.stateDir, PROJECTS_FILE)),
      zmProject: yield* env("Z3_ZM_PROJECT"),
      sync: yield* env("Z3_AUTOMATION_SYNC"),
      devServer: config.devUrl !== undefined,
    });
    if (settings.misconfigured !== null) yield* Effect.logError(settings.misconfigured);
    return settings;
  }),
);
