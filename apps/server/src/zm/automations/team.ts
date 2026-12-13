/**
 * `zm.automationTeam`: every automation record in the zm projects this machine reads, whichever
 * home fires it (zm-7amz.5.3, zm-7amz.4). The socket reads as this machine, so a client sees
 * what this machine may read.
 */
import { zmSocketRequest } from "@t3tools/zm-client/approver";
import {
  makeZmAutomationRecords,
  type ZmAutomationEnvelope,
} from "@t3tools/zm-client/automationRecords";
import { ZmError } from "@t3tools/zm-client/schema";
import type { ZmTeamAutomation, ZmTeamAutomations } from "@t3tools/zm-client/teamAutomations";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { zmMachine } from "./HomeClaim.ts";

const Health = Schema.Struct({
  state: Schema.String,
  last_run_at: Schema.optionalKey(Schema.String),
  last_run_status: Schema.optionalKey(Schema.String),
  next_run_at: Schema.optionalKey(Schema.String),
  as_of: Schema.optionalKey(Schema.String),
});
const decodeHealth = Schema.decodeUnknownOption(Health);

const Projects = Schema.Struct({
  projects: Schema.NullOr(Schema.Array(Schema.Struct({ slug: Schema.String }))),
});
const decodeProjects = Schema.decodeUnknownEffect(Projects);

export const teamAutomationOf = (record: ZmAutomationEnvelope): ZmTeamAutomation => {
  const health = record.health === undefined ? Option.none() : decodeHealth(record.health);
  return {
    id: record.id,
    project: record.project,
    name: record.name,
    owner: record.owner ?? null,
    home: record.home,
    taskId: record.task_id,
    enabled: record.enabled,
    desk: record.desk ?? null,
    health: Option.isNone(health)
      ? null
      : {
          state: health.value.state,
          lastRunAt: health.value.last_run_at ?? null,
          lastRunStatus: health.value.last_run_status ?? null,
          nextRunAt: health.value.next_run_at ?? null,
          asOf: health.value.as_of ?? null,
        },
  };
};

const projectSlugs = Effect.gen(function* () {
  const answer = yield* zmSocketRequest("GET", "/v0/projects");
  if (answer.status < 200 || answer.status >= 300) {
    return yield* new ZmError({ reason: "command_failed", message: "zm did not list projects." });
  }
  const listed = yield* decodeProjects(answer.body).pipe(
    Effect.mapError(
      () =>
        // oxlint-disable-next-line t3code/require-error-cause -- ZmError goes to clients, and the cause would quote zm's raw output.
        new ZmError({ reason: "unexpected_output", message: "zm's project list is unreadable." }),
    ),
  );
  return (listed.projects ?? []).map((project) => project.slug);
});

/** Every project zm lists for this machine, whichever this home publishes into. */
export const readTeamAutomations = Effect.fn("zm.automations.readTeam")(function* () {
  const records = makeZmAutomationRecords();
  const thisHome = yield* zmMachine.pipe(Effect.orElseSucceed(() => null));
  const slugs = yield* projectSlugs;
  const projects = yield* Effect.forEach(
    slugs,
    (project) =>
      records.list({ project }).pipe(
        Effect.map((listed) => ({
          project,
          automations: listed.automations.map(teamAutomationOf),
          truncated: listed.truncated,
          error: null,
        })),
        Effect.catch((cause) =>
          Effect.succeed({ project, automations: [], truncated: false, error: cause.message }),
        ),
      ),
    { concurrency: 4 },
  );
  return { thisHome, projects } satisfies ZmTeamAutomations;
});
