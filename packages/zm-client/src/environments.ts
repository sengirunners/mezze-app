import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ZmError, ZmId } from "./schema.ts";

// zm machines as T3 environments (the zm environments plan, section 1):
// zm starts or reuses Z3 on a machine and mints a one-time pairing credential there; the client
// spends it with T3's own pairing, so the result is an ordinary saved environment.

/** A T3 scope name, as `auth pairing create --scope` takes it; never a flag. */
const ZmT3Scope = Schema.String.check(Schema.isPattern(/^[a-z][a-z-]*:[a-z]+$/));

/** `zm.environmentEnsure`: start or reuse Z3 on `machine`, asked through team `project`. */
export const ZmEnvironmentEnsureInput = Schema.Struct({
  machine: ZmId,
  project: ZmId,
  /** Scopes for the new client; none: every scope this session may grant. */
  scopes: Schema.optionalKey(Schema.Array(ZmT3Scope)),
});
export type ZmEnvironmentEnsureInput = typeof ZmEnvironmentEnsureInput.Type;

/** The machine's Z3 server and a pairing credential for it: single use, good for minutes. */
export const ZmEnvironment = Schema.Struct({
  machine: Schema.String,
  environmentId: Schema.String,
  version: Schema.String,
  commit: Schema.String,
  port: Schema.Number,
  /** `http://<ip>:<port>` for each private or tailnet address there, tailnet first. */
  urls: Schema.Array(Schema.String),
  /** This ensure started the server (else it already ran). */
  started: Schema.Boolean,
  credential: Schema.String,
  scopes: Schema.Array(Schema.String),
  expiresAt: Schema.String,
});
export type ZmEnvironment = typeof ZmEnvironment.Type;

/** `zm t3 <machine> --json` (API.md `T3Environment`). */
export const ZmT3Environment = Schema.Struct({
  machine: Schema.String,
  environment_id: Schema.String,
  version: Schema.String,
  commit: Schema.String,
  port: Schema.Number,
  urls: Schema.NullOr(Schema.Array(Schema.String)),
  started: Schema.optionalKey(Schema.Boolean),
  credential: Schema.String,
  scopes: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  expires_at: Schema.String,
});

export const toZmEnvironment = (raw: typeof ZmT3Environment.Type): ZmEnvironment => ({
  machine: raw.machine,
  environmentId: raw.environment_id,
  version: raw.version,
  commit: raw.commit,
  port: raw.port,
  urls: raw.urls ?? [],
  started: raw.started ?? false,
  credential: raw.credential,
  scopes: raw.scopes ?? [],
  expiresAt: raw.expires_at,
});

// Internal to T3 and never grantable (contracts' AuthGrantScope leaves it out).
const UNGRANTABLE = new Set(["review:write"]);

/**
 * The scopes a new client gets: what was asked for, never more than the asking session holds.
 * zm and the target trust the brick here, because the brick calls zm as its owner.
 */
export function credentialScopes(
  held: ReadonlyArray<string>,
  requested: ReadonlyArray<string> | undefined,
): Effect.Effect<ReadonlyArray<string>, ZmError> {
  const scopes = [...new Set(requested ?? held.filter((scope) => !UNGRANTABLE.has(scope)))];
  if (scopes.length === 0) {
    return Effect.fail(
      new ZmError({ reason: "command_failed", message: "Name at least one scope to grant." }),
    );
  }
  const missing = scopes.find((scope) => !held.includes(scope) || UNGRANTABLE.has(scope));
  return missing === undefined
    ? Effect.succeed(scopes)
    : Effect.fail(
        new ZmError({
          reason: "command_failed",
          message: `This session cannot grant ${missing} to another environment: it does not hold it.`,
        }),
      );
}

export const ensureArgs = (
  input: ZmEnvironmentEnsureInput,
  scopes: ReadonlyArray<string>,
): ReadonlyArray<string> => [
  "t3",
  input.machine,
  `--project=${input.project}`,
  ...scopes.map((scope) => `--scope=${scope}`),
  "--json",
];

/** `GET /v0/machines` (socket only; no CLI prints it), with the fields Compute reads. */
export const ZmPresence = Schema.Struct({
  machines: Schema.Array(
    Schema.Struct({
      machine: Schema.String,
      /** Team project ids it heartbeats for; absent for the answering machine and an authority's own row. */
      projects: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
      stats: Schema.optionalKey(
        Schema.Struct({
          /** When the machine last reported. */
          at: Schema.optionalKey(Schema.String),
          memory_used_mb: Schema.optionalKey(Schema.Number),
          memory_total_mb: Schema.optionalKey(Schema.Number),
          disk_free_mb: Schema.optionalKey(Schema.Number),
          disk_total_mb: Schema.optionalKey(Schema.Number),
          t3_enabled: Schema.optionalKey(Schema.Boolean),
          t3: Schema.optionalKey(
            Schema.Struct({
              environment_id: Schema.String,
              version: Schema.String,
              port: Schema.Number,
            }),
          ),
        }),
      ),
    }),
  ),
});
export type ZmPresence = typeof ZmPresence.Type;

/** `zm remotes --json`: the team projects this machine joined, with their authority machine. */
export const ZmRemotes = Schema.Array(
  Schema.Struct({
    authority: Schema.optionalKey(Schema.String),
    project: Schema.Struct({ id: Schema.String }),
    cap: Schema.optionalKey(
      Schema.NullOr(Schema.Struct({ slug: Schema.optionalKey(Schema.NullOr(Schema.String)) })),
    ),
    role: Schema.optionalKey(Schema.String),
    /** "ok", "revoked" or "purged"; absent from older zm, which lists only good joins. */
    state: Schema.optionalKey(Schema.String),
  }),
);
export type ZmRemotes = typeof ZmRemotes.Type;

const MAY_ASK = new Set(["owner", "admin"]);

/**
 * Per machine with a zm `t3` block: its running Z3 server, and the team project to ask through
 * when this person owns or administers one (a hosted project makes this machine its owner). A
 * machine's rows, one per authority, merge; an authority's own row gets its remotes' projects.
 */
export function z3Machines(presence: ZmPresence, remotes: ZmRemotes) {
  const roles = new Map(remotes.map((remote) => [remote.project.id, remote.role]));
  const out = new Map<
    string,
    { readonly project?: string; readonly environmentId?: string; readonly version?: string }
  >();
  for (const row of presence.machines) {
    if (row.stats?.t3_enabled !== true) continue;
    const t3 = row.stats.t3;
    const held = out.get(row.machine);
    const projects = [
      ...(row.projects ?? []),
      ...remotes.flatMap((remote) => (remote.authority === row.machine ? [remote.project.id] : [])),
    ];
    const mayAsk = (id: string) => {
      const role = roles.get(id);
      return role === undefined || MAY_ASK.has(role);
    };
    const project = held?.project ?? projects.find(mayAsk);
    out.set(row.machine, {
      ...held,
      ...(project === undefined ? {} : { project }),
      ...(t3 === undefined ? {} : { environmentId: t3.environment_id, version: t3.version }),
    });
  }
  return out;
}
