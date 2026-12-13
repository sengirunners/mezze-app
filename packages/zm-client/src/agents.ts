import type { ZmAgent, ZmInflightList, ZmProjectList, ZmSession } from "./schema.ts";
import { withoutGlyphs } from "./sessionGroups.ts";

// A terminal titled after its program says nothing about the work.
const PROGRAM_TITLES = new Set(["claude code", "codex", "zsh", "bash", "sh", "fish"]);

const activityOf = (session: ZmSession) => {
  for (const raw of [session.activity, session.term_title]) {
    const text = raw === undefined ? "" : withoutGlyphs(raw);
    if (text && !PROGRAM_TITLES.has(text.toLowerCase())) return text;
  }
  return undefined;
};

/** Each session with the work items it leases and its project's slug; zm's extra fields dropped. */
export function joinAgents(input: {
  readonly sessions: ReadonlyArray<ZmSession>;
  readonly inflight: ZmInflightList;
  readonly projects: ZmProjectList;
}): ZmAgent[] {
  const slugs = new Map(input.projects.map((project) => [project.id, project.slug]));
  const work = new Map<string, Array<ZmAgent["work"][number]>>();
  for (const entry of input.inflight) {
    if (!entry.lease) continue;
    const item = {
      id: entry.item.id,
      title: entry.item.title,
      ...(entry.lease.claimed === undefined ? {} : { claimed: entry.lease.claimed }),
    };
    work.set(entry.lease.holder, [...(work.get(entry.lease.holder) ?? []), item]);
  }
  return input.sessions.map((session) => {
    const project =
      session.project && session.project !== "none"
        ? (slugs.get(session.project) ?? session.project)
        : undefined;
    const activity = activityOf(session);
    const folder = session.cwd?.split("/").filter(Boolean).at(-1);
    const held = [...(work.get(session.address) ?? [])].sort((a, b) =>
      (b.claimed ?? "").localeCompare(a.claimed ?? ""),
    );
    return {
      address: session.address,
      machine: session.machine,
      agent: session.agent,
      state: session.state,
      managed: session.managed,
      ...(session.mode === "pipe" ? { pipe: true } : {}),
      ...(project === undefined ? {} : { project }),
      ...(session.model === undefined ? {} : { model: session.model }),
      ...(session.parent === undefined ? {} : { parent: session.parent }),
      ...(activity === undefined ? {} : { activity }),
      ...(session.activity_at === undefined ? {} : { activity_at: session.activity_at }),
      ...(folder === undefined ? {} : { folder }),
      ...(session.started === undefined ? {} : { started: session.started }),
      ...(session.updated === undefined ? {} : { updated: session.updated }),
      work: held,
    };
  });
}

export type AgentStatus = "needs" | "working" | "stuck" | "idle";

/** Running with nothing new for this long reads as stuck: hooks fire on every tool call. */
export const STUCK_AFTER_MS = 20 * 60_000;

const RANK: Record<AgentStatus, number> = { needs: 0, working: 1, stuck: 2, idle: 3 };

export const AGENT_SECTION_LABELS: Record<AgentStatus, string> = {
  needs: "Needs you",
  working: "Working",
  stuck: "Stuck",
  idle: "Idle",
};

// Typed into a shell by `zm attach`, so only zm's own address shape gets through.
const ATTACHABLE_ADDRESS = /^[A-Za-z0-9._-]+\/[A-Za-z0-9]+$/;

const time = (iso: string | undefined) => {
  const ms = iso === undefined ? Number.NaN : Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
};

const latest = (...isos: ReadonlyArray<string | undefined>) =>
  isos.reduce<string | undefined>(
    (best, iso) => (iso !== undefined && time(iso) > time(best) ? iso : best),
    undefined,
  );

/** The newest sign of life zm reports: activity, a state change, or the start. */
export const lastActive = (agent: ZmAgent) =>
  latest(agent.activity_at, agent.updated, agent.started) ?? "";

export function agentStatus(
  agent: ZmAgent,
  now: number,
  seen: string = lastActive(agent),
): AgentStatus {
  if (agent.state === "needs_human") return "needs";
  if (agent.state !== "running") return "idle";
  const quiet = now - time(seen) > STUCK_AFTER_MS;
  // A shell left running is a terminal someone opened, not work that stalled.
  if (quiet) return agent.agent === "shell" ? "idle" : "stuck";
  return "working";
}

export interface AgentRow {
  readonly agent: ZmAgent;
  readonly status: AgentStatus;
  /** The address `zm attach` takes: the terminal the agent runs in. */
  readonly attach: string | undefined;
  readonly title: string;
  /** What the age column counts from: waiting, on its work, or quiet since. */
  readonly since: string | undefined;
  /** Its own last sign of life, or its dispatcher's when it reports no activity itself. */
  readonly seen: string;
  readonly children: readonly AgentRow[];
}

export interface AgentSection {
  readonly status: AgentStatus;
  readonly label: string;
  readonly rows: readonly AgentRow[];
  /** Agents in the section, nested ones included. */
  readonly count: number;
}

export interface AgentFilter {
  readonly project?: string | undefined;
  readonly machine?: string | undefined;
  readonly query?: string | undefined;
}

interface Merged {
  readonly agent: ZmAgent;
  readonly attach: string | undefined;
}

/**
 * A zm-managed terminal running one agent is that agent: one row, attached through the
 * terminal. Other sessions stay as they are.
 */
export function mergeTerminals(agents: ReadonlyArray<ZmAgent>): Merged[] {
  const childrenOf = new Map<string, ZmAgent[]>();
  for (const agent of agents) {
    if (agent.parent === undefined) continue;
    childrenOf.set(agent.parent, [...(childrenOf.get(agent.parent) ?? []), agent]);
  }
  // A pipe session refuses a terminal; it opens as a thread instead.
  const attachable = (agent: ZmAgent) =>
    agent.managed && !agent.pipe && ATTACHABLE_ADDRESS.test(agent.address)
      ? agent.address
      : undefined;
  const absorbed = new Set<string>();
  const merged = new Map<string, Merged>();
  for (const agent of agents) {
    const only = childrenOf.get(agent.address);
    if (agent.agent !== "shell" || only?.length !== 1 || only[0] === undefined) continue;
    const child = only[0];
    const urgent = RANK[stateStatus(agent.state)] < RANK[stateStatus(child.state)];
    absorbed.add(agent.address);
    merged.set(child.address, {
      agent: {
        ...child,
        ...(agent.parent === undefined ? {} : { parent: agent.parent }),
        ...(child.activity === undefined && agent.activity !== undefined
          ? { activity: agent.activity }
          : {}),
        state: urgent ? agent.state : child.state,
        ...optional("activity_at", latest(child.activity_at, agent.activity_at)),
        ...optional("updated", latest(child.updated, agent.updated)),
        work: [...child.work, ...agent.work],
      },
      attach: attachable(agent) ?? attachable(child),
    });
  }
  return agents
    .filter((agent) => !absorbed.has(agent.address))
    .map((agent) => merged.get(agent.address) ?? { agent, attach: attachable(agent) });
}

const optional = <K extends string>(key: K, value: string | undefined) =>
  (value === undefined ? {} : { [key]: value }) as { [P in K]?: string };

const stateStatus = (state: string): AgentStatus =>
  state === "needs_human" ? "needs" : state === "running" ? "working" : "idle";

export function agentTitle(agent: ZmAgent): string {
  return agent.work[0]?.title ?? agent.activity ?? agent.folder ?? agent.agent;
}

const matches = (filter: AgentFilter, agent: ZmAgent) => {
  if (filter.project !== undefined && agent.project !== filter.project) return false;
  if (filter.machine !== undefined && agent.machine !== filter.machine) return false;
  const words = (filter.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = [
    agent.activity,
    agent.folder,
    agent.agent,
    agent.model,
    agent.machine,
    agent.project,
    agent.address,
    ...agent.work.flatMap((item) => [item.id, item.title]),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return words.every((word) => haystack.includes(word));
};

const sinceOf = (agent: ZmAgent, status: AgentStatus, seen: string) =>
  status === "working" ? (agent.work[0]?.claimed ?? agent.started) : seen || undefined;

const subtreeRank = (row: AgentRow): number =>
  Math.min(RANK[row.status], ...row.children.map(subtreeRank));

const subtreeSize = (row: AgentRow): number =>
  1 + row.children.reduce((sum, child) => sum + subtreeSize(child), 0);

// Waiting and stuck: longest first. Working and idle: latest first.
const byUrgency = (left: AgentRow, right: AgentRow) => {
  const rank = subtreeRank(left) - subtreeRank(right);
  if (rank !== 0) return rank;
  const oldestFirst = left.status === "needs" || left.status === "stuck";
  return oldestFirst ? time(left.since) - time(right.since) : time(right.seen) - time(left.seen);
};

/**
 * The Agents surface: sections by what each needs from a person (needs you, working, stuck,
 * idle), lanes nested under the session that dispatched them. A tree goes to the section of
 * its most urgent member.
 */
export function agentBoard(
  agents: ReadonlyArray<ZmAgent>,
  now: number,
  filter: AgentFilter = {},
): AgentSection[] {
  const shown = mergeTerminals(agents).filter((entry) => matches(filter, entry.agent));
  const byAddress = new Map(shown.map((entry) => [entry.agent.address, entry]));
  const childrenOf = new Map<string, Merged[]>();
  for (const entry of shown) {
    const parent = entry.agent.parent;
    if (parent === undefined || parent === entry.agent.address || !byAddress.has(parent)) continue;
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), entry]);
  }
  const placed = new Set<string>();
  // A lane that reports no activity of its own is as alive as the session that runs it, and
  // its "running" outlives the work, so quiet reads as idle rather than stuck.
  const build = (entry: Merged, parentSeen?: string): AgentRow => {
    placed.add(entry.agent.address);
    const own = lastActive(entry.agent);
    const silentLane = parentSeen !== undefined && entry.agent.activity_at === undefined;
    const seen = silentLane ? (latest(own, parentSeen) ?? own) : own;
    const judged = agentStatus(entry.agent, now, seen);
    const status = silentLane && judged === "stuck" ? "idle" : judged;
    return {
      agent: entry.agent,
      status,
      attach: entry.attach,
      title: agentTitle(entry.agent),
      since: sinceOf(entry.agent, status, seen),
      seen,
      children: (childrenOf.get(entry.agent.address) ?? [])
        .flatMap((child) => (placed.has(child.agent.address) ? [] : [build(child, seen)]))
        .sort(byUrgency),
    };
  };
  const isRoot = (entry: Merged) =>
    entry.agent.parent === undefined || !byAddress.has(entry.agent.parent);
  const roots = shown.filter(isRoot).map((entry) => build(entry));
  // A parent loop has no root; its members still show.
  for (const entry of shown) if (!placed.has(entry.agent.address)) roots.push(build(entry));

  const sections = new Map<AgentStatus, AgentRow[]>();
  for (const row of roots) {
    const status = (Object.keys(RANK) as AgentStatus[])[subtreeRank(row)] ?? "idle";
    sections.set(status, [...(sections.get(status) ?? []), row]);
  }
  return (Object.keys(RANK) as AgentStatus[]).flatMap((status) => {
    const rows = sections.get(status);
    if (!rows) return [];
    return [
      {
        status,
        label: AGENT_SECTION_LABELS[status],
        rows: rows.sort(byUrgency),
        count: rows.reduce((sum, row) => sum + subtreeSize(row), 0),
      },
    ];
  });
}

export interface AgentFacet {
  readonly value: string;
  readonly count: number;
}

/** Projects and machines to filter by, busiest first; this machine leads its list. */
export function agentFacets(agents: ReadonlyArray<ZmAgent>, localMachine: string | undefined) {
  const count = (values: ReadonlyArray<string | undefined>) => {
    const counts = new Map<string, number>();
    for (const value of values) {
      if (value !== undefined) counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    return [...counts].map(([value, n]) => ({ value, count: n }));
  };
  const busiest = (a: AgentFacet, b: AgentFacet) =>
    b.count - a.count || a.value.localeCompare(b.value);
  const merged = mergeTerminals(agents).map((entry) => entry.agent);
  return {
    projects: count(merged.map((agent) => agent.project)).sort(busiest),
    machines: count(merged.map((agent) => agent.machine)).sort(
      (a, b) =>
        Number(b.value === localMachine) - Number(a.value === localMachine) || busiest(a, b),
    ),
  };
}
