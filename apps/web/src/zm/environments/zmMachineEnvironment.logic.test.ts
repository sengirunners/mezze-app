import type { ZmComputeMachine } from "@t3tools/zm-client/schema";
import { describe, expect, it } from "vite-plus/test";

import { zmComputeRows, zmMachineEnvironments } from "./zmMachineEnvironment.logic";

const machine = (name: string, overrides: Partial<ZmComputeMachine> = {}): ZmComputeMachine => ({
  machine: name,
  local: false,
  online: true,
  drift: false,
  full: false,
  needsYou: 0,
  running: 0,
  idle: 0,
  leases: 0,
  sessions: [],
  ...overrides,
});

const machines = [
  machine("mac", { local: true, z3: { project: "p", environmentId: "env-mac" } }),
  machine("dev-01", { z3: { project: "p" } }),
  machine("dev-02", { z3: { project: "p", environmentId: "env-02" } }),
  machine("dev-03", { z3: { project: "p", environmentId: "env-03" } }),
  machine("dev-04", { z3: { project: "p", environmentId: "env-04" } }),
  machine("dev-05"),
  machine("dev-06", { online: false, z3: { project: "p" } }),
  machine("dev-07", { online: false, z3: { project: "p", environmentId: "env-07" } }),
  machine("dev-08", { z3: { environmentId: "env-08" } }),
];

const saved = [
  { environmentId: "env-mac", connection: { phase: "connected" } },
  { environmentId: "env-03", connection: { phase: "disconnected" } },
  { environmentId: "env-04", connection: { phase: "connected" } },
  { environmentId: "env-07", connection: { phase: "connected" } },
];

const kinds = (rows: ReturnType<typeof zmMachineEnvironments>) =>
  rows.map(({ machine, state }) => [machine.machine, state.kind]);

describe("zmMachineEnvironments", () => {
  it("states every other machine for Add Environment", () => {
    expect(kinds(zmMachineEnvironments(machines, saved, "env-mac"))).toEqual([
      ["dev-01", "start"],
      ["dev-02", "connect"],
      ["dev-03", "re-pair"],
      ["dev-04", "connected"],
      ["dev-05", "not-enabled"],
      ["dev-06", "offline"],
      ["dev-07", "connected"],
      ["dev-08", "no-access"],
    ]);
  });

  it("keeps online machines this client has not saved for Settings", () => {
    expect(
      kinds(zmMachineEnvironments(machines, saved, "env-mac", undefined, { unsaved: true })),
    ).toEqual([
      ["dev-01", "start"],
      ["dev-02", "connect"],
      ["dev-05", "not-enabled"],
      ["dev-08", "no-access"],
    ]);
  });

  it("lists a saved machine this person cannot set up once, as saved", () => {
    const member = [machine("dev-09", { z3: { environmentId: "env-09" } })];
    const disconnected = [{ environmentId: "env-09", connection: { phase: "disconnected" } }];
    expect(kinds(zmMachineEnvironments(member, disconnected, "env-mac"))).toEqual([
      ["dev-09", "saved"],
    ]);
    expect(
      zmMachineEnvironments(member, disconnected, "env-mac", undefined, { unsaved: true }),
    ).toEqual([]);
  });

  it("asks through the machine's team project", () => {
    const [row] = zmMachineEnvironments(
      [machine("dev-01", { z3: { project: "team" } })],
      [],
      "env-mac",
    );
    expect(row?.state).toEqual({ kind: "start", project: "team" });
  });
});

describe("zmComputeRows", () => {
  const environments = [
    { environmentId: "env-elsewhere", connection: { phase: "connected" } },
    { environmentId: "env-07", connection: { phase: "connected" } },
    { environmentId: "env-03", connection: { phase: "disconnected" } },
    { environmentId: "env-asking", connection: { phase: "connected" } },
    { environmentId: "env-08", connection: { phase: "connected" } },
  ];

  it("joins each saved environment to its machine and keeps the rest apart", () => {
    const { saved, unsaved } = zmComputeRows(machines, environments, "env-asking");
    expect(
      saved.map(({ environment, presence }) => [
        environment.environmentId,
        presence?.machine.machine,
        presence?.state.kind,
      ]),
    ).toEqual([
      ["env-asking", "mac", "connected"],
      ["env-03", "dev-03", "re-pair"],
      ["env-07", "dev-07", "connected"],
      ["env-08", "dev-08", "connected"],
      ["env-elsewhere", undefined, undefined],
    ]);
    expect(kinds(unsaved)).toEqual([
      ["dev-01", "start"],
      ["dev-02", "connect"],
      ["dev-04", "connect"],
      ["dev-05", "not-enabled"],
      ["dev-06", "offline"],
    ]);
  });

  it("lets the answering machine, then an online one, hold a contested environment", () => {
    const environments = [{ environmentId: "env-x", connection: { phase: "connected" } }];
    const holder = (rows: ReadonlyArray<ZmComputeMachine>, asking: string) =>
      zmComputeRows(rows, environments, asking).saved[0]?.presence?.machine.machine;
    const stale = machine("old-name", { online: false, z3: { environmentId: "env-x" } });
    const live = machine("new-name", { z3: { environmentId: "env-x" } });
    expect(holder([stale, live], "env-y")).toBe("new-name");
    const answering = machine("self", { local: true, online: false });
    expect(holder([live, answering], "env-x")).toBe("self");
  });

  it("joins an environment to the machine it names itself, over what presence says", () => {
    // dev-05 runs a Z3 zm did not start, so presence names no environment there.
    const rows = [
      machine("mac", { local: true }),
      machine("dev-05"),
      machine("dev-02", { z3: { environmentId: "env-05" } }),
    ];
    const saved = [
      { environmentId: "env-asking", connection: { phase: "connected" } },
      { environmentId: "env-05", connection: { phase: "connected" } },
    ];
    const self = new Map([["env-05", "dev-05"]]);
    const { saved: joined, unsaved } = zmComputeRows(rows, saved, "env-asking", self);
    expect(
      joined.map((row) => [row.environment.environmentId, row.presence?.machine.machine]),
    ).toEqual([
      ["env-asking", "mac"],
      ["env-05", "dev-05"],
    ]);
    expect(unsaved.map((row) => [row.machine.machine, row.state.kind])).toEqual([
      ["dev-02", "no-access"],
    ]);
    // dev-02 still names env-05 from an old run, but dev-05 holds it: dev-02 is not saved here.
    expect(
      kinds(zmMachineEnvironments(rows, saved, "env-asking", self, { unsaved: true })),
    ).toEqual([["dev-02", "no-access"]]);
  });

  it("shows no machine twice", () => {
    const { saved, unsaved } = zmComputeRows(machines, environments, "env-asking");
    const shown = [
      ...saved.flatMap((row) => (row.presence ? [row.presence.machine.machine] : [])),
      ...unsaved.map((row) => row.machine.machine),
    ];
    expect(shown.toSorted()).toEqual(machines.map((entry) => entry.machine).toSorted());
  });
});
