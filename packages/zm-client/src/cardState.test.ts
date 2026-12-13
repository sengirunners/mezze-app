import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { type CardState, cardKind, cardState, decidedTurn } from "./cardState.ts";
import { ZmAsk } from "./schema.ts";

const open: ZmAsk = {
  id: "01M6M3Q3TY7N3XTQYF4X43C1WZ",
  status: "open",
  created: "2026-11-04T20:23:58Z",
  card: {
    question: "Publish the release?",
    choices: [
      { key: "a", label: "Publish" },
      { key: "b", label: "Wait" },
    ],
  },
};
const decided = "2026-11-14T22:14:00Z";
const answered: ZmAsk = {
  ...open,
  status: "answered",
  decision: { decision: "a", time: decided, approver: "ivo", approver_person: "p-ivo" },
};
const ran = (action_state: NonNullable<ZmAsk["action_state"]>): ZmAsk => ({
  ...answered,
  action_state,
});
const decodeAsk = Schema.decodeUnknownSync(ZmAsk);
const stepAsk: ZmAsk = {
  ...answered,
  card: {
    ...open.card!,
    owner_step: {
      label: "Press Install",
      steps: ["Sign in as yourself.", "Press Install."],
      link: "https://www.github.com/apps/release-helper/installations/new",
      domain: "github.com",
      minutes: 1,
    },
  },
};
const ownerStep = {
  label: "Press Install",
  steps: ["Sign in as yourself.", "Press Install."],
  link: "https://www.github.com/apps/release-helper/installations/new",
  domain: "github.com",
  minutes: 1,
};
const ivo = { names: ["ivo"], person: ["p-ivo"] };

describe("cardKind", () => {
  it("reads the kind from the card's fields, owner step first", () => {
    const step = stepAsk.card!.owner_step!;
    const action = { on: "a", kind: "run" };
    const rows = [
      [{ ...open.card! }, "choice"],
      [{ ...open.card!, action }, "agent"],
      [{ ...open.card!, owner_step: step }, "yours"],
      [{ ...open.card!, action, owner_step: step }, "yours"],
    ] as const;
    for (const [card, kind] of rows) expect(cardKind(card)).toBe(kind);
  });
});

describe("cardState", () => {
  it.each<[string, ZmAsk, CardState]>([
    ["waiting for you", open, { kind: "waiting" }],
    [
      "held, not checked",
      { ...open, not_checked: true, not_checked_since: "2026-11-14T21:00:00Z" },
      { kind: "held", since: "2026-11-14T21:00:00Z" },
    ],
    [
      "released unchecked waits for an answer",
      { ...open, not_checked: true, released_unchecked: "ivo" },
      { kind: "waiting" },
    ],
    [
      "working, queued",
      ran({ state: "queued" }),
      { kind: "working", queued: true, since: decided },
    ],
    [
      "working, running",
      ran({ state: "running", started_at: "2026-11-14T22:15:00Z" }),
      { kind: "working", queued: false, since: "2026-11-14T22:15:00Z" },
    ],
    [
      "handed to a fresh agent",
      ran({
        state: "approved",
        relaned_at: "2026-11-14T23:00:00Z",
        relane_task: "t1",
        relane_machine: "ivos-mac",
      }),
      { kind: "handedOver", at: "2026-11-14T23:00:00Z", machine: "ivos-mac" },
    ],
    [
      "relaned, but no lane could start: still waiting on the agent",
      ran({ state: "approved", relaned_at: "2026-11-14T23:00:00Z", relane_reason: "no machine" }),
      { kind: "saidYes", at: decided, checkFailed: false },
    ],
    [
      "done, its check passed",
      ran({ state: "done", ended_at: "2026-11-14T22:20:00Z", verified_at: "2026-11-14T22:21:00Z" }),
      { kind: "done", at: "2026-11-14T22:21:00Z", evidence: undefined, checkedBy: undefined },
    ],
    [
      "done on a person's evidence",
      ran({ state: "done", done_evidence: "the page loads", checked_by: "mac/c872" }),
      { kind: "done", at: undefined, evidence: "the page loads", checkedBy: "mac/c872" },
    ],
    [
      "ran, an owner confirmed it",
      ran({
        state: "done",
        ended_at: "2026-11-14T22:20:00Z",
        confirmed_at: "2026-11-14T22:30:00Z",
      }),
      { kind: "done", at: "2026-11-14T22:30:00Z", evidence: undefined, checkedBy: undefined },
    ],
    [
      "ran, not checked",
      ran({ state: "done", ended_at: "2026-11-14T22:20:00Z" }),
      { kind: "ranNotChecked", at: "2026-11-14T22:20:00Z", objected: false },
    ],
    [
      "ran, an owner said something is wrong",
      {
        ...ran({ state: "done", ended_at: "2026-11-14T22:20:00Z" }),
        objection: { at: "2026-11-14T22:25:00Z", by: "ivo" },
      },
      { kind: "ranNotChecked", at: "2026-11-14T22:20:00Z", objected: true },
    ],
    [
      "did not happen",
      ran({ state: "failed", reason: "no machine took it" }),
      { kind: "didNotHappen", reason: "no machine took it" },
    ],
    [
      "did not happen, in plain words",
      ran({
        state: "failed",
        reason: "run.commit is not what main resolves to",
        outcome: {
          plain: "The page was not deployed because the code changed after you approved.",
          next_who: "agent",
          next_what: "the agent asks you again",
        },
      }),
      {
        kind: "didNotHappen",
        reason: "run.commit is not what main resolves to",
        plain: {
          why: "The page was not deployed because the code changed after you approved.",
          next: "the agent asks you again",
        },
      },
    ],
    [
      "did not happen, a blank plain outcome",
      ran({ state: "failed", outcome: { plain: " ", next_who: "agent", next_what: "retry" } }),
      { kind: "didNotHappen", reason: undefined },
    ],
    [
      "said yes, not finished, check failing",
      ran({ state: "approved", checked_at: "2026-11-14T22:40:00Z", check_exit: 1 }),
      { kind: "saidYes", at: decided, checkFailed: true },
    ],
    [
      "your step",
      { ...stepAsk, your_step: true, action_state: { state: "approved" } },
      { kind: "yourStep", step: ownerStep, checkingSince: undefined },
    ],
    [
      "your step, said done, zm checking",
      { ...stepAsk, action_state: { state: "approved", step_done_at: "2026-11-14T22:30:00Z" } },
      { kind: "yourStep", step: ownerStep, checkingSince: "2026-11-14T22:30:00Z" },
    ],
    [
      "your step, said stuck since they last said they did it",
      {
        ...stepAsk,
        your_step: true,
        action_state: {
          state: "approved",
          step_done_at: "2026-11-14T22:30:00Z",
          check_exit: 1,
          step_stuck_at: "2026-11-14T22:40:00Z",
        },
      },
      {
        kind: "yourStep",
        step: ownerStep,
        checkingSince: undefined,
        stuckSince: "2026-11-14T22:40:00Z",
      },
    ],
    [
      "your step again after a failing check",
      {
        ...stepAsk,
        your_step: true,
        action_state: {
          state: "approved",
          step_done_at: "2026-11-14T22:30:00Z",
          check_exit: 1,
          step_stuck_at: "2026-11-14T22:20:00Z",
        },
      },
      { kind: "yourStep", step: ownerStep, checkingSince: undefined },
    ],
    [
      "your step again after the fresh lane's check failed",
      {
        ...stepAsk,
        your_step: true,
        action_state: {
          state: "approved",
          step_done_at: "2026-11-14T22:30:00Z",
          check_exit: 1,
          relaned_at: "2026-11-14T22:50:00Z",
          relane_task: "t3",
        },
      },
      { kind: "yourStep", step: ownerStep, checkingSince: undefined },
    ],
    [
      "a step whose link is not https is never opened",
      {
        ...stepAsk,
        card: {
          ...stepAsk.card!,
          owner_step: { ...stepAsk.card!.owner_step!, link: "http://github.com/x" },
        },
        your_step: true,
        action_state: { state: "approved" },
      },
      { kind: "saidYes", at: decided, checkFailed: false },
    ],
    ["answered, nothing runs", answered, { kind: "answered" }],
    [
      "someone else answered",
      {
        ...answered,
        decision: { decision: "b", time: decided, approver: "bea", approver_person: "p-bea" },
      },
      { kind: "answeredElsewhere", by: "bea", choice: "Wait" },
    ],
    ["no longer needed", { ...open, status: "withdrawn" }, { kind: "withdrawn" }],
    [
      "an action state this client does not know",
      ran({ state: "paused" }),
      { kind: "other", state: "paused" },
    ],
  ])("%s", (_, ask, expected) => {
    expect(cardState(ask, ivo)).toStrictEqual(expected);
  });

  it("is sending while the reader's answer is held or going out, and not after", () => {
    const pending = (kind: "held" | "sending") => ({ label: "Publish", state: { kind } });
    expect(cardState(open, ivo, pending("held"))).toEqual({
      kind: "sending",
      label: "Publish",
    });
    expect(cardState(open, ivo, pending("sending")).kind).toBe("sending");
    const failed = {
      label: "Publish",
      state: { kind: "failed" as const, problem: { message: "x" } },
    };
    expect(cardState(open, ivo, failed).kind).toBe("waiting");
    const other = { ...answered, decision: { ...answered.decision!, approver_person: "p-bea" } };
    expect(cardState(other, ivo, pending("held")).kind).toBe("answeredElsewhere");
  });

  it("never says someone else answered when it cannot tell who is reading", () => {
    const other = { ...answered, decision: { ...answered.decision!, approver: "bea" } };
    expect(cardState(other).kind).toBe("answered");
  });

  it("decodes the full action state zm sends", () => {
    const wire = {
      ...open,
      status: "answered",
      not_done: true,
      action_state: {
        state: "approved",
        reason: "",
        task: "t1",
        started_at: decided,
        ended_at: decided,
        confirmed_by: "ivo",
        confirmed_at: decided,
        checked_at: decided,
        check_exit: 1,
        check_output: "404",
        verified_at: decided,
        checked_by: "mac/c872",
        reminded_at: decided,
        escalated_at: decided,
        relaned_at: decided,
        relane_task: "t2",
        relane_machine: "ivos-mac",
        relane_reason: "stalled",
        done_evidence: "the page loads",
        step_done_at: decided,
        step_done_by: "human:ivo",
      },
      your_step: false,
    };
    expect(decodeAsk(wire)).toEqual(wire);
  });
});

describe("decidedTurn", () => {
  const now = Date.parse("2026-11-18T20:00:00Z");
  const mineStep: ZmAsk = { ...stepAsk, owner: "ivo", action_state: { state: "approved" } };
  it.each<[string, ZmAsk, "you" | "others" | undefined]>([
    ["still open", open, undefined],
    ["the reader's step, not done", { ...mineStep, your_step: true }, "you"],
    [
      "the reader said their step is done (zm checks, or an outside party is next)",
      { ...mineStep, action_state: { state: "approved", step_done_at: decided } },
      "others",
    ],
    ["another person's step", { ...mineStep, owner: "bea" }, "others"],
    ["queued", ran({ state: "queued" }), "others"],
    ["running", ran({ state: "running" }), "others"],
    ["approved, its check not passed", ran({ state: "approved" }), "others"],
    [
      "failed and can still run again",
      ran({ state: "failed", retryable: true, retry_until: "2026-11-18T20:30:00Z" }),
      "you",
    ],
    [
      "failed, the retry window closed",
      ran({ state: "failed", retryable: true, retry_until: "2026-11-18T19:30:00Z" }),
      undefined,
    ],
    ["failed for good: the asker was told", ran({ state: "failed" }), undefined],
    [
      "failed, confirmed seen",
      ran({
        state: "failed",
        retryable: true,
        retry_until: "2026-11-18T20:30:00Z",
        confirmed_at: decided,
      }),
      undefined,
    ],
    ["done", ran({ state: "done", verified_at: decided }), undefined],
    ["answered, nothing runs", answered, undefined],
    [
      "someone else's answer, still running",
      {
        ...ran({ state: "running" }),
        decision: { ...answered.decision!, approver: "bea", approver_person: "p-bea" },
      },
      undefined,
    ],
  ])("%s", (_name, ask, turn) => {
    expect(decidedTurn(ask, ivo, now)).toBe(turn);
  });
});
