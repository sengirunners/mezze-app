import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ZmError, ZmId } from "./schema.ts";

/**
 * Who can reach this machine's zm (zm-eakh.5.6): `zm token ls`, `zm approver ls` and
 * `zm invite ls`, shown beside T3's Authorized clients. zm stays the store; nothing is merged.
 * Approvers are this daemon's own; a joined project's asks are decided at its authority, which
 * keeps its own approvers (zm-6stk), so each authority is listed with a way to pair there.
 */

const OptionalString = Schema.optionalKey(Schema.String);

export const ZmAccessToken = Schema.Struct({
  id: Schema.String,
  identity: Schema.String,
  project: OptionalString,
  area: OptionalString,
  role: Schema.String,
  note: OptionalString,
  created: Schema.String,
  expires: OptionalString,
  revoked: OptionalString,
  last_used: OptionalString,
  machine: OptionalString,
});
export type ZmAccessToken = typeof ZmAccessToken.Type;

export const ZmAccessApprover = Schema.Struct({
  name: Schema.String,
  state: Schema.String,
  node_name: OptionalString,
  login: OptionalString,
  created: Schema.String,
  paired: OptionalString,
  key: OptionalString,
  /** The machine whose zm this approver is paired on (zm 2026-11-11 and later). */
  daemon: OptionalString,
});
export type ZmAccessApprover = typeof ZmAccessApprover.Type;

export const ZmAccessInvite = Schema.Struct({
  id: Schema.String,
  project: Schema.String,
  area: OptionalString,
  as: Schema.String,
  role: Schema.String,
  created: Schema.String,
  expires: Schema.String,
  state: Schema.String,
  machine: OptionalString,
});
export type ZmAccessInvite = typeof ZmAccessInvite.Type;

/** A machine that decides asks for team projects this one joined (`zm remotes`). */
export const ZmAccessAuthority = Schema.Struct({
  authority: Schema.String,
  /** Project slugs, sorted. */
  projects: Schema.Array(Schema.String),
  /** Approvers paired there for the person; absent when this zm can't say. */
  mine: Schema.optionalKey(
    Schema.Struct({ active: Schema.Array(Schema.String), waiting: Schema.Array(Schema.String) }),
  ),
});
export type ZmAccessAuthority = typeof ZmAccessAuthority.Type;

export const ZmAccess = Schema.Struct({
  tokens: Schema.Array(ZmAccessToken),
  approvers: Schema.Array(ZmAccessApprover),
  invites: Schema.Array(ZmAccessInvite),
  authorities: Schema.Array(ZmAccessAuthority),
});
export type ZmAccess = typeof ZmAccess.Type;

/** `zm.accessRevoke`: an approver by its exact name, a token or an invite by id. */
export const ZmAccessRevokeInput = Schema.Struct({
  kind: Schema.Literals(["token", "approver", "invite"]),
  // An approver's name is free text; never a flag, never a control character.
  id: Schema.String.check(Schema.isPattern(/^[^\x00-\x1f-][^\x00-\x1f]{0,127}$/)),
});
export type ZmAccessRevokeInput = typeof ZmAccessRevokeInput.Type;

export const accessRevokeArgs = (input: ZmAccessRevokeInput): ReadonlyArray<string> =>
  input.kind === "token"
    ? ["token", "revoke", "--", input.id]
    : input.kind === "approver"
      ? ["approver", "rm", "--", input.id]
      : ["invite", "rm", "--", input.id];

/** A token stays listed after it is revoked; only the live ones are anyone's way in. */
export const isLiveToken = (token: ZmAccessToken, now: number) =>
  token.revoked === undefined && (token.expires === undefined || Date.parse(token.expires) > now);

type Json = <S extends Schema.Top>(
  args: ReadonlyArray<string>,
  schema: S,
) => Effect.Effect<S["Type"], ZmError, S["DecodingServices"]>;

/** `zm remotes --json`, reduced to where each joined project is decided and its page's base. */
const AccessRemotes = Schema.NullOr(
  Schema.Array(
    Schema.Struct({
      authority: OptionalString,
      url: OptionalString,
      project: Schema.Struct({ id: Schema.String, slug: OptionalString }),
    }),
  ),
);
type AccessRemotes = typeof AccessRemotes.Type;

/** Each authority once, with the joined projects it decides. */
export function accessAuthorities(remotes: AccessRemotes): ReadonlyArray<ZmAccessAuthority> {
  const byAuthority = new Map<string, Array<string>>();
  for (const remote of remotes ?? []) {
    if (!remote.authority) continue;
    const projects = byAuthority.get(remote.authority) ?? [];
    projects.push(remote.project.slug ?? remote.project.id);
    byAuthority.set(remote.authority, projects);
  }
  return [...byAuthority]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([authority, projects]) => ({ authority, projects: [...projects].sort() }));
}

/**
 * `zm approver ls -P <project> --json`: where the project's asks are decided and the person's
 * approvers there. A zm older than that answers this machine's own list (an array) instead.
 */
const ProjectApprovers = Schema.Union([
  Schema.Struct({
    decided_at: Schema.String,
    joined: Schema.optionalKey(Schema.Boolean),
    approvers: Schema.Array(Schema.Struct({ name: Schema.String, state: Schema.String })),
  }),
  Schema.Array(Schema.Unknown),
]);

/** Only an answer from `authority` about a joined project says who is paired there. */
export function mineAt(
  answer: typeof ProjectApprovers.Type | null,
  authority: string,
): { active: ReadonlyArray<string>; waiting: ReadonlyArray<string> } | null {
  if (answer === null || !("decided_at" in answer)) return null;
  if (answer.joined === false || answer.decided_at !== authority) return null;
  const named = (active: boolean) =>
    answer.approvers
      .filter((approver) => (approver.state === "active") === active)
      .map((approver) => approver.name);
  return { active: named(true), waiting: named(false) };
}

const withMine = (json: Json, authority: ZmAccessAuthority) =>
  json(["approver", "ls", "-P", authority.projects[0]!, "--json"], ProjectApprovers).pipe(
    // It asks the authority over the network; an asleep one must not hold up the section.
    Effect.timeoutOption("3 seconds"),
    Effect.map(Option.getOrNull),
    Effect.orElseSucceed(() => null),
    Effect.map((answer) => {
      const mine = mineAt(answer, authority.authority);
      return mine === null ? authority : { ...authority, mine };
    }),
  );

const readRemotes = (json: Json) =>
  json(["remotes", "--json"], AccessRemotes).pipe(Effect.map((remotes) => remotes ?? []));

export const readAccess = (json: Json) =>
  Effect.all(
    {
      tokens: json(["token", "ls", "--json"], Schema.NullOr(Schema.Array(ZmAccessToken))),
      approvers: json(["approver", "ls", "--json"], Schema.NullOr(Schema.Array(ZmAccessApprover))),
      invites: json(["invite", "ls", "--json"], Schema.NullOr(Schema.Array(ZmAccessInvite))),
      // A machine that joined nothing, or a zm without remotes, still lists the rest.
      remotes: readRemotes(json).pipe(Effect.orElseSucceed((): AccessRemotes => [])),
    },
    { concurrency: 4 },
  ).pipe(
    Effect.flatMap(({ tokens, approvers, invites, remotes }) =>
      Effect.forEach(accessAuthorities(remotes), (authority) => withMine(json, authority), {
        concurrency: 4,
      }).pipe(
        Effect.map((authorities) => ({
          tokens: tokens ?? [],
          approvers: approvers ?? [],
          invites: invites ?? [],
          authorities,
        })),
      ),
    ),
  );

/** `zm.approverPairMe`: pair the person's own phone at the authority that decides `project`. */
export const ZmPairMeInput = Schema.Struct({ project: ZmId });
export type ZmPairMeInput = typeof ZmPairMeInput.Type;

export const pairMeArgs = (input: ZmPairMeInput): ReadonlyArray<string> => [
  "approver",
  "pair-me",
  "-P",
  input.project,
  "--json",
];

/** `zm approver pair-me --json` (zm's NewApproverResponse). */
const PairMeRaw = Schema.Struct({
  approver: Schema.Struct({ name: Schema.String }),
  code: Schema.String,
  expires: Schema.String,
  pair_path: Schema.String,
  confirm: Schema.optionalKey(Schema.Boolean),
  note: OptionalString,
});

export const ZmPairMe = Schema.Struct({
  name: Schema.String,
  code: Schema.String,
  expires: Schema.String,
  /** The authority's pairing page, opened on the phone over the tailnet. */
  url: Schema.String,
  /** An approver already paired there must tap Confirm. */
  confirm: Schema.Boolean,
  /** zm's warning when nobody there can confirm. */
  note: OptionalString,
});
export type ZmPairMe = typeof ZmPairMe.Type;

export const pairMe = Effect.fn("zm.access.pairMe")(function* (json: Json, input: ZmPairMeInput) {
  // The page lives at the authority; read where it is first, so a failed read pairs nothing.
  const remote = (yield* readRemotes(json)).find(
    (row) => row.project.slug === input.project || row.project.id === input.project,
  );
  if (!remote?.url) {
    return yield* new ZmError({
      reason: "command_failed",
      message: `zm doesn't list where ${input.project} is decided; run zm remotes.`,
    });
  }
  const raw = yield* json(pairMeArgs(input), PairMeRaw);
  return {
    name: raw.approver.name,
    code: raw.code,
    expires: raw.expires,
    url: `${remote.url.replace(/\/+$/, "")}${raw.pair_path}`,
    confirm: raw.confirm ?? false,
    ...(raw.note ? { note: raw.note } : {}),
  };
});
