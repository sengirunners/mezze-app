import * as DateTime from "effect/DateTime";
import type * as Rpc from "effect/rpc/Rpc";

import type { ZM_WS_METHODS, ZM_WS_RPCS } from "../rpc.ts";
import type { ZmAsk, ZmDecision, ZmErrorReason } from "../schema.ts";

export type ZmMethod = (typeof ZM_WS_METHODS)[keyof typeof ZM_WS_METHODS];
type ZmRpcOf<M extends ZmMethod> = Extract<(typeof ZM_WS_RPCS)[number], { readonly _tag: M }>;
export type ZmRpcSuccess<M extends ZmMethod> = Rpc.Success<ZmRpcOf<M>>;

/** A method that fails the way a real zm would, with the text zm would send. */
export interface ZmFixtureFailure {
  readonly fail: ZmErrorReason;
  readonly message: string;
}

export const zmFails = (fail: ZmErrorReason, message: string): ZmFixtureFailure => ({
  fail,
  message,
});

export const isZmFixtureFailure = (answer: unknown): answer is ZmFixtureFailure =>
  typeof answer === "object" && answer !== null && "fail" in answer && "message" in answer;

/** What one machine's zm answers, per RPC. A write with no entry succeeds; a read with none fails. */
export type ZmFixtureAnswers = {
  readonly [M in ZmMethod]?: ZmRpcSuccess<M> | ZmFixtureFailure;
};

export interface ZmFixtureMachine {
  /** zm's name for the machine. */
  readonly machine: string;
  /** Who is signed in to zm there. */
  readonly person: string;
  readonly answers: ZmFixtureAnswers;
}

export interface ZmFixtureScenario {
  /** kebab-case; what `?zmFixture=` and the shot runner take. */
  readonly name: string;
  /** One line: what a screenshot of it should show. */
  readonly about: string;
  /** The first machine is the one the web app is connected to; the rest are other connected machines. */
  readonly machines: readonly [ZmFixtureMachine, ...ZmFixtureMachine[]];
}

/** Every fixture time is relative to this, and the shot runner freezes the page clock at it. */
export const FIXTURE_NOW = "2026-11-16T22:00:00.000Z";

/** `minutes` before FIXTURE_NOW, as zm writes times. */
export const ago = (minutes: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(Date.parse(FIXTURE_NOW) - minutes * 60_000));

export const PEOPLE = {
  ivo: { id: "p_ivo", names: ["ivo", "ivo-account"], github: "ivo-example" },
  bea: { id: "p_bea", names: ["bea", "bea-account"], github: "bea-example" },
} as const;

export const MACHINES = {
  mac: "ivos-mac",
  studio: "studio-box",
  beasmac: "beas-mac",
} as const;

export const PROJECT_IDS: Readonly<Record<string, string>> = {
  zm: "01KFIXTUREPROJECTZM0000000",
  z3: "01KFIXTUREPROJECTZ30000000",
  sengi: "01KFIXTUREPROJECTSENGI0000",
  garden: "01KFIXTUREPROJECTGARDEN000",
};

let askCounter = 0;
/** A 26-character id like zm's, stable for one scenario file's load order. */
const nextAskId = () => `01KFIXTUREASK${String(++askCounter).padStart(13, "0")}`;

export interface AskInput extends Partial<Omit<ZmAsk, "card">> {
  readonly project?: string;
  readonly question: string;
  readonly context?: string;
  readonly choices?: ReadonlyArray<{
    readonly key: string;
    readonly label: string;
    readonly effect?: string;
    readonly pros?: string;
    readonly cons?: string;
  }>;
  readonly recommend?: string;
  readonly why?: string;
  readonly background?: string;
  readonly afterPress?: string;
  readonly cardAction?: NonNullable<ZmAsk["card"]>["action"];
  readonly ownerStep?: NonNullable<ZmAsk["card"]>["owner_step"];
  readonly title?: string;
  readonly owner?: string;
}

const DEFAULT_CHOICES = [
  { key: "a", label: "Yes, go ahead" },
  { key: "b", label: "No, leave it" },
];

/** One Decisions row holding an ask, with zm's defaults filled in. */
export function askRow(input: AskInput, extra: Partial<Omit<ZmDecision, "ask">> = {}): ZmDecision {
  const {
    project = "zm",
    question,
    context,
    choices = DEFAULT_CHOICES,
    recommend,
    why,
    background,
    afterPress,
    cardAction,
    ownerStep,
    title,
    owner = "ivo",
    ...ask
  } = input;
  const id = ask.id ?? nextAskId();
  return {
    kind: "ask",
    project_slug: project,
    owner_name: owner,
    ...extra,
    ask: {
      id,
      status: "open",
      created: ago(45),
      project: PROJECT_IDS[project]!,
      card_sha256: "a".repeat(64),
      receipt_key: `rk-${project}`,
      asked_by: "agent:claude",
      owner,
      ...(owner in PEOPLE ? { owner_person: PEOPLE[owner as keyof typeof PEOPLE].id } : {}),
      ...ask,
      card: {
        question,
        ...(title === undefined ? {} : { title }),
        ...(context === undefined ? {} : { context }),
        choices,
        ...(recommend === undefined ? {} : { recommend }),
        ...(why === undefined ? {} : { why }),
        ...(background === undefined ? {} : { background }),
        ...(afterPress === undefined ? {} : { after_press: afterPress }),
        ...(cardAction === undefined ? {} : { action: cardAction }),
        ...(ownerStep === undefined ? {} : { owner_step: ownerStep }),
      },
    },
  };
}

/** A work item labelled for a person: the other kind of Decisions row. */
export function workRow(input: {
  readonly id: string;
  readonly title: string;
  readonly project?: string;
  readonly owner?: string;
  readonly body?: string;
}): ZmDecision {
  return {
    kind: "work",
    project_slug: input.project ?? "zm",
    owner_name: input.owner ?? "ivo",
    work: {
      id: input.id,
      title: input.title,
      status: "open",
      labels: [`owner:${input.owner ?? "ivo"}`],
      updated: ago(90),
      ...(input.body === undefined ? {} : { body: input.body }),
    },
  };
}

/** The `zm.decisions` answer for a reader signed in as `person`. */
export function decisionList(
  decisions: ReadonlyArray<ZmDecision>,
  options: {
    readonly person?: keyof typeof PEOPLE;
    readonly machine?: string;
    /** zm cut the list (its 500-row cap): the count is "at least". */
    readonly skipped?: boolean;
  } = {},
): ZmRpcSuccess<"zm.decisions"> {
  const reader = PEOPLE[options.person ?? "ivo"];
  return {
    decisions,
    reader: [...reader.names],
    readerPerson: [reader.id],
    people: [PEOPLE.ivo, PEOPLE.bea].map((person) => ({
      ...person,
      names: [...person.names],
    })),
    machine: options.machine ?? MACHINES.mac,
    ...(options.skipped
      ? {
          skipped: [
            { source: "decisions", error: "more decisions available; narrow project or status" },
          ],
        }
      : {}),
  };
}

/** What a signed-in, working machine answers outside Decisions. Scenarios spread and override it. */
export function baseAnswers(machine: string = MACHINES.mac): ZmFixtureAnswers {
  return {
    "zm.projects": [
      { id: PROJECT_IDS.zm!, slug: "zm", name: "zm" },
      { id: PROJECT_IDS.z3!, slug: "z3", name: "Z3" },
      { id: PROJECT_IDS.sengi!, slug: "sengi", name: "Sengi" },
    ],
    "zm.decisions": decisionList([], { machine }),
    "zm.inbox": { mail: [] },
    "zm.mail": { mail: [], me: "human:ivo", people: ["bea"] },
    "zm.sessions": { sessions: [] },
    "zm.agentDecisions": { decisions: [] },
    "zm.approver": {
      state: "active",
      approver: "ivo",
      fingerprint: "p256:0123456789abcdef",
      project: "zm",
      receiptKey: "rk-zm",
    },
    "zm.owner": {
      projects: ["zm", "z3", "sengi"].map((project) => ({
        project,
        decides: true,
        github: PEOPLE.ivo.github,
        identity: "ivo",
      })),
    },
    "zm.owed": { for: "ivo", subject: "this chat", sessions: [], items: [], unknown: [] },
    "zm.issues": [],
    "zm.automations": { automations: [], timeZone: "America/Los_Angeles" },
    "zm.cloudRuns": { runs: [] },
    "zm.cloudEnvironments": {
      environments: [],
      adapters: [{ target: "claude-cloud", logins: [], captures: true, discovers: true }],
    },
    "zm.cloudReach": { logins: [] },
    "zm.machines": {
      machines: [
        {
          machine,
          local: true,
          online: true,
          version: "0.9.0",
          drift: false,
          full: false,
          needsYou: 0,
          running: 0,
          idle: 0,
          leases: 0,
          sessions: [],
        },
      ],
    },
  };
}
