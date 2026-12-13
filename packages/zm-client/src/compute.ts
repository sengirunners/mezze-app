import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { type ZmPresence, type ZmRemotes, z3Machines } from "./environments.ts";
import type { ZmSessionError } from "./sessions.ts";
import {
  type ZmComputeMachine,
  type ZmComputeSession,
  type ZmError,
  ZmInflightList,
  ZmInflightOutput,
  type ZmBoxes,
  type ZmComputeHostRefusal,
  type ZmComputeBoxRun,
  type ZmComputeBoxSize,
  type ZmMachines,
  ZmProjectList,
  ZmSession,
} from "./schema.ts";

const ZmStatus = Schema.Struct({
  machine: Schema.String,
  version: Schema.optionalKey(Schema.String),
  ok: Schema.Boolean,
});

const ZmPeer = Schema.Struct({
  machine: Schema.String,
  online: Schema.Boolean,
  last_seen: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
});

/** `zm ls --json` with the fields only Compute reads. */
const ComputeSession = Schema.Struct({
  ...ZmSession.fields,
  /** A name the session was given. */
  title: Schema.optionalKey(Schema.String),
  /** When this machine last heard from a session on another machine. */
  seen: Schema.optionalKey(Schema.String),
  subagents: Schema.optionalKey(Schema.Array(Schema.Struct({ state: Schema.String }))),
  outcome: Schema.optionalKey(
    Schema.Struct({
      kind: Schema.optionalKey(Schema.String),
      note: Schema.optionalKey(Schema.String),
    }),
  ),
});
type ComputeSession = typeof ComputeSession.Type;
const ComputeSessionList = Schema.Struct({ sessions: Schema.Array(ComputeSession) });

const Admission = Schema.Struct({ ok: Schema.Boolean });
const WhoAmI = Schema.Struct({
  identity: Schema.optionalKey(Schema.Struct({ name: Schema.String })),
});

export interface FleetInput {
  readonly status: typeof ZmStatus.Type;
  readonly peers: ReadonlyArray<typeof ZmPeer.Type>;
  readonly sessions: ReadonlyArray<ComputeSession>;
  readonly inflight: ZmInflightList;
  readonly projects: ReadonlyArray<{ readonly id: string; readonly slug: string }>;
  /** Whether zm would start a new session on this machine now; undefined when it cannot say. */
  readonly admitted: boolean | undefined;
  /** This machine's person. */
  readonly me: string | undefined;
  readonly now: number;
  /** Presence (`GET /v0/machines`) and joined projects; empty when zm cannot say. */
  readonly presence?: ZmPresence;
  readonly remotes?: ZmRemotes;
  /** `zm ls --state ended`: every ended session zm still knows, across the team. */
  readonly ended?: ReadonlyArray<ComputeSession>;
}

// A machine known only through its sessions counts as up while it reported recently.
const SEEN_FRESH_MS = 3 * 60_000;
const PRESENCE_KEPT_MS = 24 * 60 * 60_000;
const TITLE_CHARS = 160;
const ENDED_KEPT_MS = 24 * 60 * 60_000;
const ENDED_SHOWN = 5;
const STATE_RANK: Record<string, number> = { needs_human: 0, running: 1, idle: 2 };
const stateRank = (state: string) => STATE_RANK[state] ?? 3;

// Terminal titles carry a spinner glyph; some activities name a tool or the agent, not the work.
const GLYPHS = /^[\s◐◑◒◓✳✶✻✽·•⠁-⣿]+/u;
const NOISE = /^(?:Claude Code|Codex|Thinking|Working|Running a command|\S+__\S+)$/;
const said = (text: string | undefined) => {
  const clean = text?.replace(GLYPHS, "").trim();
  return clean && !NOISE.test(clean) ? clean : undefined;
};
const folder = (cwd: string | undefined) => cwd?.split("/").filter(Boolean).at(-1);
const clip = (text: string) =>
  text.length <= TITLE_CHARS ? text : `${text.slice(0, TITLE_CHARS).trimEnd()}…`;

/** zm prints builds as `main-<sha>` at different lengths; one being a prefix is the same build. */
export const sameVersion = (left: string, right: string) =>
  left.startsWith(right) || right.startsWith(left);

const latest = (values: ReadonlyArray<string | undefined>) =>
  values.reduce<string | undefined>(
    (max, value) => (value !== undefined && (max === undefined || value > max) ? value : max),
    undefined,
  );

const machineOf = (address: string) => address.slice(0, address.indexOf("/"));

/** Folds each session's helpers (child sessions, a shell's agent) into one agent row. */
function agents(
  sessions: ReadonlyArray<ComputeSession>,
  inflight: ZmInflightList,
  slugs: ReadonlyMap<string, string>,
): ZmComputeSession[] {
  const byAddress = new Map(sessions.map((session) => [session.address, session]));
  const rootOf = (session: ComputeSession) => {
    let root = session;
    for (let depth = 0; depth < 16; depth++) {
      const parent = root.parent === undefined ? undefined : byAddress.get(root.parent);
      if (parent === undefined || parent === session) break;
      root = parent;
    }
    return root;
  };
  const families = new Map<string, ComputeSession[]>();
  for (const session of sessions) {
    const root = rootOf(session).address;
    families.set(root, [...(families.get(root) ?? []), session]);
  }
  return [...families.entries()]
    .map(([address, family]) => {
      const root = byAddress.get(address)!;
      const agent =
        root.agent === "shell"
          ? (family.find((entry) => entry.parent === address && entry.agent !== "shell") ?? root)
          : root;
      const addresses = new Set(family.map((entry) => entry.address));
      const leases = inflight.filter(
        (entry) => entry.lease !== undefined && addresses.has(entry.lease.holder),
      );
      const lease = leases.length === 1 ? leases[0] : undefined;
      const title =
        lease?.item.title ??
        root.title ??
        agent.title ??
        said(agent.activity) ??
        said(root.activity) ??
        said(root.term_title) ??
        said(agent.term_title) ??
        leases[0]?.item.title ??
        folder(agent.cwd ?? root.cwd) ??
        root.id;
      const project = slugs.get(agent.project ?? root.project ?? "");
      const at = latest(family.map((entry) => entry.activity_at ?? entry.updated));
      const helpers =
        family.length -
        (agent === root ? 1 : 2) +
        family
          .flatMap((entry) => entry.subagents ?? [])
          .filter((subagent) => subagent.state === "running").length;
      const state = family
        .map((entry) => entry.state)
        .reduce((worst, next) => (stateRank(next) < stateRank(worst) ? next : worst));
      return {
        address,
        agent: agent.agent,
        state,
        title: clip(title),
        ...(project === undefined ? {} : { project }),
        ...(lease === undefined ? {} : { work: lease.item.id.replace(/^bd:/, "") }),
        helpers,
        ...(at === undefined ? {} : { at }),
      };
    })
    .sort(
      (left, right) =>
        stateRank(left.state) - stateRank(right.state) ||
        (right.at ?? "").localeCompare(left.at ?? ""),
    );
}

/** A machine's newest top-level sessions that ended in the last day, with how each finished. */
function recentlyEnded(
  ended: ReadonlyArray<ComputeSession>,
  machine: string,
  now: number,
  slugs: ReadonlyMap<string, string>,
): ZmComputeSession[] {
  return ended
    .filter(
      (session) =>
        session.machine === machine &&
        session.parent === undefined &&
        session.updated !== undefined &&
        now - Date.parse(session.updated) < ENDED_KEPT_MS,
    )
    .sort((left, right) => Date.parse(right.updated ?? "") - Date.parse(left.updated ?? ""))
    .slice(0, ENDED_SHOWN)
    .map((session) => {
      const project = slugs.get(session.project ?? "");
      const kind = session.outcome?.kind;
      const note = session.outcome?.note;
      return {
        address: session.address,
        agent: session.agent,
        state: "ended",
        title: clip(
          session.title ??
            said(session.activity) ??
            said(session.term_title) ??
            folder(session.cwd) ??
            session.id,
        ),
        ...(project === undefined ? {} : { project }),
        helpers: 0,
        ...(session.updated === undefined ? {} : { at: session.updated }),
        ...(kind === undefined
          ? {}
          : { outcome: { kind, ...(note === undefined ? {} : { note }) } }),
      };
    });
}

const problem = (machine: ZmComputeMachine) =>
  machine.needsYou > 0 ? 0 : !machine.online ? 1 : machine.drift || machine.full ? 2 : 3;

/** Machines needing a person first, then offline, then out of date or full, then the busiest. */
const byAttention = (left: ZmComputeMachine, right: ZmComputeMachine) =>
  problem(left) - problem(right) ||
  right.needsYou - left.needsYou ||
  right.running - left.running ||
  right.leases - left.leases ||
  right.idle - left.idle ||
  Number(right.local) - Number(left.local) ||
  left.machine.localeCompare(right.machine);

/** Every machine zm knows (this one, its peers, any running a visible session or lease). */
export function fleet(input: FleetInput): ZmMachines {
  const local = input.status.machine;
  const peers = new Map(input.peers.map((peer) => [peer.machine, peer]));
  const slugs = new Map(input.projects.map((project) => [project.id, project.slug]));
  const holders = input.inflight.flatMap((entry) =>
    entry.lease === undefined ? [] : [machineOf(entry.lease.holder)],
  );
  const z3 = z3Machines(input.presence ?? { machines: [] }, input.remotes ?? []);
  // A machine has a row per authority; the newest report wins, older ones fill its gaps.
  const stats = new Map<string, NonNullable<ZmPresence["machines"][number]["stats"]>>();
  for (const row of input.presence?.machines ?? []) {
    const held = stats.get(row.machine);
    const next = row.stats ?? {};
    stats.set(
      row.machine,
      held === undefined
        ? next
        : (next.at ?? "") >= (held.at ?? "")
          ? { ...held, ...next }
          : { ...next, ...held },
    );
  }
  const names = new Set([
    local,
    ...peers.keys(),
    ...input.sessions.map((session) => session.machine),
    ...holders.filter(Boolean),
    // A machine that only reports presence, such as a build host with no tailnet peer, while it
    // reported in the last day; one retired long ago does not linger.
    ...[...stats].flatMap(([machine, row]) =>
      row.at !== undefined && input.now - Date.parse(row.at) < PRESENCE_KEPT_MS ? [machine] : [],
    ),
  ]);
  const machines = [...names].map((machine): ZmComputeMachine => {
    const isLocal = machine === local;
    const peer = peers.get(machine);
    const sessions = input.sessions.filter((session) => session.machine === machine);
    const rows = agents(sessions, input.inflight, slugs);
    const ended = recentlyEnded(input.ended ?? [], machine, input.now, slugs);
    const seen = latest([...sessions.map((session) => session.seen), stats.get(machine)?.at]);
    const lastSeen = isLocal ? undefined : (peer?.last_seen ?? seen);
    const online = isLocal
      ? input.status.ok
      : peer !== undefined
        ? peer.online
        : seen !== undefined
          ? input.now - Date.parse(seen) < SEEN_FRESH_MS
          : sessions.length > 0;
    const version = isLocal ? input.status.version : peer?.version;
    const people = sessions.flatMap((session) =>
      session.who?.kind === "human" && session.who.name !== machine && session.who.name !== input.me
        ? [session.who.name]
        : [],
    );
    const count = (state: string) => rows.filter((row) => row.state === state).length;
    const machineZ3 = z3.get(machine);
    const machineStats = stats.get(machine);
    // potluck sends -1 for memory it could not read, not an omitted field.
    const memory =
      machineStats?.memory_total_mb === undefined ||
      machineStats.memory_used_mb === undefined ||
      machineStats.memory_total_mb <= 0 ||
      machineStats.memory_used_mb < 0
        ? undefined
        : { usedMb: machineStats.memory_used_mb, totalMb: machineStats.memory_total_mb };
    const disk =
      machineStats?.disk_total_mb === undefined || machineStats.disk_free_mb === undefined
        ? undefined
        : { freeMb: machineStats.disk_free_mb, totalMb: machineStats.disk_total_mb };
    return {
      ...(machineZ3 === undefined ? {} : { z3: machineZ3 }),
      ...(memory === undefined ? {} : { memory }),
      ...(disk === undefined ? {} : { disk }),
      machine,
      local: isLocal,
      online,
      ...(lastSeen === undefined ? {} : { lastSeen }),
      ...(version === undefined ? {} : { version }),
      drift:
        !isLocal &&
        version !== undefined &&
        input.status.version !== undefined &&
        !sameVersion(version, input.status.version),
      ...(people[0] === undefined ? {} : { person: people[0] }),
      full: isLocal && input.admitted === false,
      needsYou: count("needs_human"),
      running: count("running"),
      idle: count("idle"),
      leases: holders.filter((holder) => holder === machine).length,
      sessions: rows,
      ...(ended.length === 0 ? {} : { ended }),
    };
  });
  return { machines: machines.sort(byAttention) };
}

/** Every ended session this machine's zm knows; Compute keeps the last day's few per machine. */
export const readEndedSessions = (json: ZmJson) =>
  json(["ls", "--state", "ended", "--json"], ComputeSessionList).pipe(
    Effect.map((list) => list.sessions),
  );

/**
 * Every ended session zm knows is megabytes and seconds on a busy team, so it is read at most once
 * a minute behind the polls: each poll gets the last read (none until the first lands), never waits.
 */
export const endedSessionsBehindPolls = Effect.fnUntraced(function* (json: ZmJson) {
  const read = yield* readEndedSessions(json).pipe(Effect.cachedWithTTL(() => "60 seconds"));
  const last = yield* Ref.make<ReadonlyArray<ComputeSession>>([]);
  return read.pipe(
    Effect.flatMap((sessions) => Ref.set(last, sessions)),
    Effect.ignore,
    Effect.forkDetach,
    Effect.andThen(Ref.get(last)),
  );
});

type ZmJson = <S extends Schema.Top>(
  args: ReadonlyArray<string>,
  schema: S,
) => Effect.Effect<S["Type"], ZmError, S["DecodingServices"]>;

/** Reads the fleet from this machine's zm; only status, peers and sessions are required. */
export const readMachines = Effect.fn("zm.machines")(function* (
  json: ZmJson,
  z3: {
    readonly presence: Effect.Effect<ZmPresence, ZmSessionError>;
    readonly remotes: Effect.Effect<ZmRemotes, ZmError>;
    /** Read through a cache: zm lists every ended session it knows, megabytes on a busy team. */
    readonly ended?: Effect.Effect<ReadonlyArray<ComputeSession>, ZmError>;
  } = { presence: Effect.succeed({ machines: [] }), remotes: Effect.succeed([]) },
) {
  const input = yield* Effect.all(
    {
      status: json(["status", "--json"], ZmStatus),
      peers: json(["peers", "--json"], Schema.Array(ZmPeer)),
      sessions: json(
        ["ls", "--json"],
        Schema.Struct({ sessions: Schema.Array(ComputeSession) }),
      ).pipe(Effect.map((list) => list.sessions)),
      inflight: json(["inflight", "--json"], ZmInflightOutput).pipe(Effect.orElseSucceed(() => [])),
      projects: json(["project", "ls", "--json"], ZmProjectList).pipe(
        Effect.orElseSucceed(() => []),
      ),
      admitted: json(["session", "admission", "--json"], Admission).pipe(
        Effect.map((admission): boolean | undefined => admission.ok),
        Effect.orElseSucceed(() => undefined),
      ),
      me: json(["whoami", "--json"], WhoAmI).pipe(
        Effect.map((who) => who.identity?.name),
        Effect.orElseSucceed(() => undefined),
      ),
      // Only Start Z3 here and Connect need these; a zm older than t3_ensure has neither.
      presence: z3.presence.pipe(Effect.orElseSucceed((): ZmPresence => ({ machines: [] }))),
      remotes: z3.remotes.pipe(Effect.orElseSucceed((): ZmRemotes => [])),
      ended: (z3.ended ?? Effect.succeed([])).pipe(
        Effect.orElseSucceed((): ReadonlyArray<ComputeSession> => []),
      ),
    },
    { concurrency: "unbounded" },
  );
  const now = yield* Clock.currentTimeMillis;
  return fleet({ ...input, now });
});

const ZmTargets = Schema.Struct({
  targets: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      kind: Schema.optionalKey(Schema.String),
      host: Schema.optionalKey(Schema.String),
      driver: Schema.optionalKey(Schema.String),
      config: Schema.optionalKey(
        Schema.NullOr(Schema.Struct({ size: Schema.optionalKey(Schema.String) })),
      ),
      // Read per target below, so one odd describe drops only its own host's refusal.
      describe: Schema.optionalKey(Schema.Unknown),
    }),
  ),
});
const decodeRefusal = Schema.decodeUnknownOption(
  Schema.Struct({
    host: Schema.Struct({
      refused: Schema.Struct({
        reason: Schema.String,
        until: Schema.String,
        since: Schema.optionalKey(Schema.String),
        pushed: Schema.optionalKey(Schema.Number),
      }),
    }),
  }),
);
const ZmHandles = Schema.Struct({
  handles: Schema.Array(
    Schema.Struct({
      handle: Schema.String,
      target: Schema.String,
      state: Schema.String,
      actor: Schema.optionalKey(Schema.String),
      size: Schema.optionalKey(Schema.String),
      ended: Schema.optionalKey(Schema.String),
      expires_at: Schema.optionalKey(Schema.String),
      request_id: Schema.optionalKey(Schema.String),
    }),
  ),
});
type ProjectBoxes = {
  readonly project: string;
  readonly targets: (typeof ZmTargets.Type)["targets"];
  readonly handles: (typeof ZmHandles.Type)["handles"];
};

const LIVE = new Set(["acquiring", "ready"]);
// Box names end in their size (dev-05-c1m2, build-c4m16@build).
const SIZE = /-(c\d+m\d+)(?:@|$)/;
const hostOf = (target: string) =>
  target.includes("@") ? target.slice(target.indexOf("@") + 1) : undefined;

/** Each machine's lent VM sizes and running VMs, once each, across projects. */
export function boxes(projects: ReadonlyArray<ProjectBoxes>, now: number): ZmBoxes {
  const hosts = new Map<string, string>();
  const lent = new Map<string, ZmComputeBoxSize>();
  const refused = new Map<string, ZmComputeHostRefusal>();
  for (const { targets } of projects) {
    for (const target of targets) {
      if (target.kind !== undefined && target.kind !== "box") continue;
      const host = target.host ?? hostOf(target.name);
      if (host === undefined) continue;
      hosts.set(target.name, host);
      // A refusal stands only until its retry time.
      const refusal = Option.getOrUndefined(decodeRefusal(target.describe))?.host.refused;
      if (
        refusal !== undefined &&
        Date.parse(refusal.until) > now &&
        !(Date.parse(refused.get(host)?.until ?? "") >= Date.parse(refusal.until))
      ) {
        refused.set(host, { host, ...refusal });
      }
      const size = target.config?.size ?? SIZE.exec(target.name)?.[1];
      if (size === undefined) continue;
      // A remote binding names the lending host's box; its own binding names the real driver.
      const key = `${host}/${size}`;
      if (target.driver === "remote" && lent.has(key)) continue;
      lent.set(key, { host, size, driver: target.driver ?? "box" });
    }
  }
  const running = new Map<string, ZmComputeBoxRun>();
  for (const { project, handles } of projects) {
    for (const handle of handles) {
      if (handle.ended !== undefined || !LIVE.has(handle.state)) continue;
      // Past its deadline it is gone, whatever zm has not reaped yet (a host that dropped off).
      if (handle.expires_at !== undefined && Date.parse(handle.expires_at) < now) continue;
      const host = hosts.get(handle.target) ?? hostOf(handle.target);
      if (host === undefined) continue;
      const size = handle.size ?? SIZE.exec(handle.target)?.[1];
      // A sandbox still acquiring has no handle yet; its request names it.
      const id = handle.handle || `${project}/${handle.request_id ?? handle.target}`;
      running.set(id, {
        handle: id,
        host,
        ...(size === undefined ? {} : { size }),
        state: handle.state,
        holder: (handle.actor ?? "").replace(/^\w+:/, ""),
        project,
        ...(handle.expires_at === undefined ? {} : { expiresAt: handle.expires_at }),
      });
    }
  }
  return {
    lent: [...lent.values()].sort(
      (left, right) => left.host.localeCompare(right.host) || left.size.localeCompare(right.size),
    ),
    running: [...running.values()],
    refused: [...refused.values()],
  };
}

/**
 * Reads every visible project's run targets and live sandboxes. A project zm refuses is skipped;
 * when every read fails, that is the answer, not an empty fleet.
 */
export const readBoxes = Effect.fn("zm.boxes")(function* (json: ZmJson) {
  const projects = yield* json(["project", "ls", "--json"], ZmProjectList);
  const reads = yield* Effect.forEach(
    projects,
    (project) =>
      Effect.all({
        // Describe asks each driver, which can fail where a plain list does not.
        targets: json(
          ["target", "ls", `--project=${project.slug}`, "--describe", "--json"],
          ZmTargets,
        ).pipe(
          Effect.catch(() =>
            json(["target", "ls", `--project=${project.slug}`, "--json"], ZmTargets),
          ),
        ),
        handles: json(
          ["sandbox", "ls", "--live", `--project=${project.slug}`, "--json"],
          ZmHandles,
        ),
      }).pipe(
        Effect.map((found) => ({
          project: project.slug,
          targets: found.targets.targets,
          handles: found.handles.handles,
        })),
        Effect.result,
      ),
    { concurrency: 4 },
  );
  const read = reads.flatMap((result) => (Result.isSuccess(result) ? [result.success] : []));
  const failure = reads.find(Result.isFailure);
  if (read.length === 0 && failure !== undefined) return yield* failure.failure;
  return boxes(read, yield* Clock.currentTimeMillis);
});
