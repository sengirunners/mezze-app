import type { ZmComputeMachine } from "@t3tools/zm-client/schema";

/** What this client can do about Z3 on one zm machine. */
export type ZmZ3State =
  | { readonly kind: "offline" }
  | { readonly kind: "not-enabled" }
  | { readonly kind: "no-access" }
  | { readonly kind: "saved" }
  | { readonly kind: "connected" }
  | { readonly kind: "start" | "connect" | "re-pair"; readonly project: string };

export type ZmZ3Action = Extract<ZmZ3State, { readonly project: string }>;

interface SavedEnvironment {
  readonly environmentId: string;
  readonly connection: { readonly phase: string };
}

/** What this client can do about Z3 on a machine no saved environment runs on. */
function unjoinedState(
  machine: ZmComputeMachine,
  environments: ReadonlyArray<SavedEnvironment>,
  joined: ReadonlyMap<string, ZmComputeMachine>,
): ZmZ3State {
  const z3 = machine.z3;
  if (!machine.online) return { kind: "offline" };
  // zm refuses to start Z3 without a `t3` block, and refuses a person who neither owns nor
  // administers one of the machine's team projects.
  if (z3 === undefined) return { kind: "not-enabled" };
  // An environment another machine holds is not this one's, whatever stale presence says.
  const saved = environments.some(
    (environment) =>
      environment.environmentId === z3.environmentId && !joined.has(environment.environmentId),
  );
  if (z3.project === undefined) return { kind: saved ? "saved" : "no-access" };
  return {
    kind: z3.environmentId === undefined ? "start" : saved ? "re-pair" : "connect",
    project: z3.project,
  };
}

/** A machine some saved environment runs on: connected, else what would reconnect it. */
function joinedState(machine: ZmComputeMachine, environment: SavedEnvironment): ZmZ3State {
  if (environment.connection.phase === "connected") return { kind: "connected" };
  if (!machine.online) return { kind: "offline" };
  const project = machine.z3?.project;
  return project === undefined ? { kind: "saved" } : { kind: "re-pair", project };
}

/**
 * The machine each saved environment runs on. The asking environment runs on the answering
 * (`local`) machine; another one names its machine itself (`selfMachines`: its own zm's answer);
 * else zm presence names the environment, the online machine winning a tie. Each machine joins
 * at most one environment, the asking one first, then a self-named one, then in list order.
 */
function joinEnvironments<Environment extends SavedEnvironment>(
  machines: ReadonlyArray<ZmComputeMachine>,
  environments: ReadonlyArray<Environment>,
  askingEnvironmentId: string,
  selfMachines: ReadonlyMap<string, string>,
) {
  const claim = (environment: Environment) => {
    if (environment.environmentId === askingEnvironmentId) {
      return { machine: machines.find((machine) => machine.local), strength: 0 };
    }
    const named = selfMachines.get(environment.environmentId);
    if (named !== undefined) {
      return { machine: machines.find((machine) => machine.machine === named), strength: 1 };
    }
    const claimants = machines.filter(
      (machine) => machine.z3?.environmentId === environment.environmentId,
    );
    return { machine: claimants.find((machine) => machine.online) ?? claimants[0], strength: 2 };
  };
  const claims = environments
    .map((environment, index) => ({ environment, index, ...claim(environment) }))
    .toSorted((left, right) => left.strength - right.strength || left.index - right.index);
  const byEnvironment = new Map<string, ZmComputeMachine>();
  const taken = new Set<ZmComputeMachine>();
  for (const { environment, machine } of claims) {
    if (machine === undefined || taken.has(machine)) continue;
    taken.add(machine);
    byEnvironment.set(environment.environmentId, machine);
  }
  return byEnvironment;
}

const NO_SELF_MACHINES: ReadonlyMap<string, string> = new Map();

export const isZmZ3Action = (state: ZmZ3State): state is ZmZ3Action =>
  state.kind === "start" || state.kind === "connect" || state.kind === "re-pair";

/** Run on a machine to let its team projects' owners start Z3 there (zm-eakh.19.14). */
export const ZM_Z3_ENABLE_COMMAND = "zm t3 enable";

export const ZM_Z3_STATUS: Record<ZmZ3State["kind"], string> = {
  offline: "Offline",
  "not-enabled": `Mezze not enabled. Run ${ZM_Z3_ENABLE_COMMAND} on that machine`,
  "no-access": "Only a project owner or admin can set up Mezze here",
  connected: "Saved here",
  saved: "Saved here, not connected",
  start: "Mezze not running",
  connect: "Mezze running, not saved here",
  "re-pair": "Saved here, not connected",
};

/**
 * The machines zm knows besides the one answering (that is the environment asking), each with its
 * Z3 state. `unsaved` keeps the online ones no saved environment runs on, for Settings >
 * Environments.
 */
export function zmMachineEnvironments(
  machines: ReadonlyArray<ZmComputeMachine>,
  environments: ReadonlyArray<SavedEnvironment>,
  askingEnvironmentId: string,
  selfMachines: ReadonlyMap<string, string> = NO_SELF_MACHINES,
  options: { readonly unsaved?: boolean } = {},
) {
  const joined = joinEnvironments(machines, environments, askingEnvironmentId, selfMachines);
  const environmentOf = new Map(
    environments.flatMap((environment) => {
      const machine = joined.get(environment.environmentId);
      return machine === undefined ? [] : [[machine, environment] as const];
    }),
  );
  return machines.flatMap((machine) => {
    if (machine.local) return [];
    const environment = environmentOf.get(machine);
    if (environment !== undefined) {
      return options.unsaved ? [] : [{ machine, state: joinedState(machine, environment) }];
    }
    const state = unjoinedState(machine, environments, joined);
    return options.unsaved && !UNSAVED.has(state.kind) ? [] : [{ machine, state }];
  });
}

const UNSAVED = new Set<ZmZ3State["kind"]>(["start", "connect", "not-enabled", "no-access"]);

/**
 * Compute's rows: every saved environment with the zm machine it runs on, then the machines no
 * saved environment runs on, each with its Z3 state. A machine joins at most one environment, so
 * none shows twice.
 */
export function zmComputeRows<Environment extends SavedEnvironment>(
  machines: ReadonlyArray<ZmComputeMachine>,
  environments: ReadonlyArray<Environment>,
  askingEnvironmentId: string,
  selfMachines: ReadonlyMap<string, string> = NO_SELF_MACHINES,
) {
  const joined = joinEnvironments(machines, environments, askingEnvironmentId, selfMachines);
  const rank = new Map(machines.map((machine, index) => [machine, index]));
  const order = (machine: ZmComputeMachine | undefined) =>
    (machine && rank.get(machine)) ?? machines.length;
  const saved = environments
    .map((environment) => {
      const machine = joined.get(environment.environmentId);
      return {
        environment,
        presence:
          machine === undefined ? undefined : { machine, state: joinedState(machine, environment) },
      };
    })
    // zm's order (needs you, offline, busiest) first; environments off zm keep theirs, after.
    .toSorted((left, right) => order(left.presence?.machine) - order(right.presence?.machine));
  const taken = new Set(joined.values());
  const unsaved = machines.flatMap((machine) =>
    taken.has(machine) ? [] : [{ machine, state: unjoinedState(machine, environments, joined) }],
  );
  return { saved, unsaved };
}
