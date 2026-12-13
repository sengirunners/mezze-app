import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  accountChip,
  accountLines,
  closingRoute,
  actionBlocked,
  actionGate,
  confirmTyped,
  agentDecisionParts,
  askAbout,
  submitSelectedAsk,
  selectedAsk,
  replyReach,
  reportSender,
  personMail,
  askAction,
  askDefault,
  asksForReader,
  groupAsks,
  heldBoxes,
  heldFor,
  isPullRequestAsk,
  lastGood,
  refreshNotices,
  openAsks,
  addressedTo,
  askForLabel,
  askFromLabel,
  readerFrom,
  readerHeader,
  answerRoute,
  answeredByReader,
  canSendBack,
  isNotChecked,
  releaseRoute,
  repeatLine,
  notDoneAskIds,
  notDoneCard,
  uncheckedLine,
  NOTE_MAX_BYTES,
  newAskGroups,
  noteTooLong,
  noteBytes,
  answerVia,
  answerViaLine,
  notOwnerLine,
  type AnswerVia,
  signInLine,
  pullRequestSubject,
  refusal,
  settledRefusal,
  signedProblem,
  workAction,
} from "./decisions.ts";
import {
  ZmChooseInput,
  ZmDecideInput,
  ZmDecisionList,
  type ZmApproverStatus,
  type ZmAsk,
  type ZmMail,
  type ZmOwnerStatus,
} from "./schema.ts";

const decodeDecide = Schema.decodeSync(ZmDecideInput);
const decodeChoose = Schema.decodeSync(ZmChooseInput);

const owner: ZmOwnerStatus = { project: "harbor", decides: true, github: "ic" };
const member: ZmOwnerStatus = { ...owner, decides: false };
const fresh = { refused: false, linked: null };
const ask: ZmAsk = {
  id: "01M6M3Q3TY7N3XTQYF4X43C1WZ",
  status: "open",
  created: "2026-11-04T20:23:58Z",
  project: "01M67TDT7RA24PC1JXTSW01VEC",
  card_sha256: "a".repeat(64),
  receipt_key: "zm:a1",
  card: { question: "Q", choices: [{ key: "a", label: "A" }] },
  subject: { work: "bd:harbor-1" },
};

describe("askAction", () => {
  it.each([
    ["the project's owner", ask, owner, fresh, "decide"],
    ["a zm that cannot say yet", ask, { ...owner, decides: null, github: null }, fresh, "decide"],
    ["a member not linked to GitHub", ask, { ...member, github: null }, fresh, "sign-in"],
    ["a linked member", ask, member, fresh, "not-owner"],
    [
      "just linked, zm not caught up",
      ask,
      { ...member, github: null },
      { refused: false, linked: "ic" },
      "not-owner",
    ],
    [
      "refused by zm, owner read unknown",
      ask,
      undefined,
      { refused: true, linked: null },
      "sign-in",
    ],
    [
      "a pull request's ask",
      { ...ask, subject: { repo: "github.com/a/b", pr: 7 } },
      owner,
      fresh,
      "elsewhere",
    ],
    ["an answered ask", { ...ask, status: "answered" }, owner, fresh, "elsewhere"],
  ] as const)("%s", (_name, input, status, options, kind) => {
    expect(askAction(input, status, options).kind).toBe(kind);
  });
});

describe("answerVia", () => {
  const mac = (owners: AnswerVia["owners"]): AnswerVia => ({
    environmentId: "mac",
    label: "Ivo's Mac",
    owners,
  });
  const dev05 = (owners: AnswerVia["owners"]): AnswerVia => ({
    environmentId: "dev05",
    label: "dev-05",
    owners,
  });
  const other = { ...member, identity: "cyd-account", github: null };
  const silent = { ...owner, decides: null, github: null };
  const routed = (candidates: ReadonlyArray<AnswerVia>, refused: ReadonlyArray<string> = []) => {
    const route = answerVia("harbor", candidates, refused);
    return [
      route?.via.environmentId,
      askAction(ask, route?.owner, { refused: route?.refused ?? false, linked: null }).kind,
    ];
  };

  it.each([
    [
      "the tab's zm is another user: the Mac's owner zm answers",
      [mac([owner]), dev05([other])],
      ["mac", "decide"],
    ],
    [
      "the tab's zm doesn't answer: the Mac's owner zm answers",
      [mac([owner]), dev05([silent])],
      ["mac", "decide"],
    ],
    [
      "the tab's zm decides and the Mac's can't say: the tab answers",
      [mac([silent]), dev05([owner])],
      ["dev05", "decide"],
    ],
    [
      "the Mac is still reading: it answers, never the other user's zm",
      [mac(undefined), dev05([other])],
      ["mac", "decide"],
    ],
    ["the Mac has no zm: the tab answers", [mac(null), dev05([owner])], ["dev05", "decide"]],
    [
      "zm refused the Mac as not the owner: the tab's owner zm answers",
      [mac([owner]), dev05([owner])],
      ["dev05", "decide"],
      ["mac\u0000harbor"],
    ],
    [
      "no zm is the owner: the first one's not-owner line",
      [mac([member]), dev05([other])],
      ["mac", "not-owner"],
    ],
    ["no zm read at all", [mac(null), dev05(null)], [undefined, "decide"]],
  ] as const)("%s", (_name, candidates, expected, refused?: ReadonlyArray<string>) => {
    expect(routed(candidates, refused)).toEqual(expected);
  });

  it("says the tab's zm is someone else only when its identity differs from the answering one", () => {
    expect(answerViaLine(dev05([other]), mac([owner]), "harbor")).toBe(
      "zm on dev-05 is cyd-account, not you; answering from Ivo's Mac.",
    );
    const sameMe = { ...member, identity: "ivo-account" };
    expect(
      answerViaLine(dev05([sameMe]), mac([{ ...owner, identity: "ivo-account" }]), "harbor"),
    ).toBe("Answering from Ivo's Mac.");
    expect(answerViaLine(mac([owner]), mac([owner]), "harbor")).toBeUndefined();
    // No identity from an older zm: the GitHub login names it.
    expect(notOwnerLine(dev05([member]), member, "harbor")).toMatch(/^zm on dev-05 is ic, which/);
  });
});

describe("askDefault", () => {
  const deadline: ZmAsk = {
    ...ask,
    card: {
      question: "Q",
      choices: [
        { key: "a", label: "Ship it" },
        { key: "b", label: "Hold" },
      ],
      recommend: "a",
    },
    apply_default: true,
    by: "2026-11-06T23:04:00Z",
  };
  it.each([
    [
      "before the deadline",
      deadline,
      "pending",
      "I will do Ship it at Fri 3:04 PM PST unless you say no.",
    ],
    [
      "after zm applied it",
      { ...deadline, default_applied: "2026-11-06T23:04:05Z" },
      "applied",
      "Done by default at Fri 3:04 PM PST: Ship it. Nobody answered in time.",
    ],
    [
      "after the owner undid it",
      {
        ...deadline,
        default_applied: "2026-11-06T23:04:05Z",
        default_undone: "2026-11-06T23:10:00Z",
        default_undone_by: "ic",
      },
      "undone",
      "Default undone; waiting for your answer.",
    ],
  ] as const)("%s", (_name, input, kind, line) => {
    expect(askDefault(input, "America/Los_Angeles")).toMatchObject({ kind, line });
  });

  it("reads the deadline in the reader's own zone", () => {
    expect(askDefault(deadline, "America/New_York")?.line).toBe(
      "I will do Ship it at Fri 6:04 PM EST unless you say no.",
    );
  });

  const { by: _by, ...noDeadline } = deadline;
  it.each([
    ["no default", { ...deadline, apply_default: false }],
    ["no deadline", noDeadline],
    [
      "a recommendation that names no choice",
      { ...deadline, card: { ...deadline.card!, recommend: "z" } },
    ],
    ["an answered ask", { ...deadline, status: "answered" }],
    ["a card released without zm's check", { ...deadline, released_unchecked: "ana-z3" }],
  ] as const)("says nothing for %s", (_name, input) => {
    expect(askDefault(input, "America/Los_Angeles")).toBeUndefined();
  });
});

describe("cards zm's judge could not check", () => {
  const held: ZmAsk = { ...ask, not_checked: true, not_checked_reason: "the model is down" };
  const active: ZmApproverStatus = {
    state: "active",
    bindings: [
      {
        receiptKey: "zm:a1",
        project: "proj",
        approver: "ana-z3",
        state: "active",
        via: "login",
        boundAt: "2026-11-14T00:00:00Z",
      },
    ],
  };

  it("holds an open card only, and says why and what Release does", () => {
    expect(isNotChecked(held)).toBe(true);
    expect(isNotChecked({ ...held, status: "withdrawn" })).toBe(false);
    expect(isNotChecked(ask)).toBe(false);
    expect(uncheckedLine(held)).toBe(
      "Not checked: zm's card checker could not read this card (the model is down), so nobody it is for has seen it. Release sends it to them as it is.",
    );
    expect(uncheckedLine({ ...ask, released_unchecked: "ana-z3" })).toBe(
      "Sent on by ana-z3 without zm's card check.",
    );
    expect(uncheckedLine(ask)).toBeUndefined();
  });

  it("releases with Mezze's signed answer, or asks to sign in", () => {
    expect(releaseRoute(held, "proj", active)).toEqual({
      kind: "decide",
      input: {
        id: held.id,
        project: "proj",
        projectId: held.project,
        cardSha256: held.card_sha256,
        receiptKey: "zm:a1",
        decision: "release-unchecked",
      },
    });
    expect(releaseRoute(held, "proj", undefined)).toMatchObject({
      kind: "sign-in",
      reason: "none",
    });
    expect(releaseRoute({ ...held, receipt_key: "zm:b2" }, "proj", active)).toMatchObject({
      kind: "sign-in",
      reason: "none",
    });
  });
});

describe("repeatLine", () => {
  it("counts a card's broken thing once it came back", () => {
    const repeat = { seen: 4, last_seen: "2026-11-06T23:04:00Z", latest: "the deploy still fails" };
    expect(repeatLine({ ...ask, repeat }, "America/Los_Angeles")).toBe(
      "Happened 4 times while this card was open, last Fri 3:04 PM PST: the deploy still fails",
    );
    expect(repeatLine({ ...ask, repeat: { ...repeat, seen: 1 } })).toBeUndefined();
    expect(repeatLine(ask)).toBeUndefined();
  });
});

describe("notDoneCard", () => {
  const reminder = (id: string, title: string) =>
    `APPROVED, NOT DONE: you approved ask ${id} ("${title}") at 2026-11-13 23:47 UTC, and it is still not done. Approved, not done: the asker's check has not passed yet.`;

  it("reads every ask a reminder names, once each, and nothing from other mail", () => {
    const other = "01M7EW9185GW1C7KD1GVE3C8K4";
    expect(
      notDoneAskIds(`${reminder(ask.id, "Q")}, ${reminder(other, "R")} ${reminder(ask.id, "Q")}`),
    ).toEqual([ask.id, other]);
    // zm's line to an agent after a decision names the ask too, but is not a reminder.
    expect(notDoneAskIds(`APPROVED, NOT DONE: zm keeps ask ${ask.id} open in Decisions`)).toEqual(
      [],
    );
  });

  it("says what was approved, that it is not done and who is on it, with raw facts in details", () => {
    const approved: ZmAsk = {
      ...ask,
      status: "recorded",
      card: {
        question: "Make the images public?",
        choices: [{ key: "a", label: "Make them public" }],
      },
      decision: { decision: "a", time: "2026-11-13T23:47:00Z" },
      asked_by: "mac/c87276f3",
      action_state: {
        state: "approved",
        checked_at: "2026-11-13T23:47:38Z",
        check_exit: 1,
        check_output: "curl: (56) 404",
        reminded_at: "2026-11-14T03:47:49Z",
      },
    };
    const zone = "America/Los_Angeles";
    expect(notDoneCard(approved, undefined, zone)).toEqual({
      id: ask.id,
      headline: "Make the images public?",
      open: true,
      status: "Approved Fri 3:47 PM PST. Not done yet: its check hasn't passed.",
      onIt: "zm reminded the agent that asked Fri 7:47 PM PST.",
      turn: undefined,
      chose: "Chosen: A) Make them public",
      details: [
        `Ask ${ask.id}`,
        "Asked by mac/c87276f3",
        "Last check 2026-11-13T23:47:38Z exited 1: curl: (56) 404",
      ],
    });
    const relaned = { ...approved.action_state!, relaned_at: "2026-11-14T23:47:16Z" };
    expect(notDoneCard({ ...approved, action_state: relaned }, undefined, zone).onIt).toBe(
      "zm started a fresh agent on it Sat 3:47 PM PST.",
    );
    const yours = { yourTurn: true, step: "Make the images public in GitHub's package settings." };
    const done = notDoneCard({ ...approved, action_state: { state: "done" } }, yours, zone);
    expect([done.open, done.status, done.onIt, done.turn]).toEqual([
      false,
      "Approved Fri 3:47 PM PST. Done now: nothing is left to do.",
      undefined,
      undefined,
    ]);
    expect(notDoneCard(approved, yours, zone).turn).toBe(
      "Your turn: Make the images public in GitHub's package settings.",
    );
    expect(
      notDoneCard(approved, { yourTurn: false, step: "The agent will check again." }, zone).turn,
    ).toBe("Nothing for you: The agent will check again.");
    expect(
      notDoneCard({ ...approved, action_state: { state: "approved" } }, undefined, zone).status,
    ).toBe("Approved Fri 3:47 PM PST. Not done yet: the agent hasn't reported it done.");
  });
});

describe("answeredByReader", () => {
  const decided = (approver: string, approverPerson?: string): ZmAsk => ({
    ...ask,
    status: "answered",
    decision: {
      decision: "a",
      time: "2026-11-06T23:04:00Z",
      approver,
      ...(approverPerson ? { approver_person: approverPerson } : {}),
    },
  });
  it("judges by person id when zm gives one, else by name", () => {
    // The reader's second account: theirs, though the name is not one of the reader's.
    expect(answeredByReader(decided("ana-alt", "p-ana"), ["ana"], ["p-ana"])).toBe(true);
    expect(answeredByReader(decided("ana", "p-ben"), ["ana"], ["p-ana"])).toBe(false);
    expect(answeredByReader(decided("ana"), ["ana"], ["p-ana"])).toBe(true);
    expect(answeredByReader(decided("ben"), ["ana"], undefined)).toBe(false);
  });
});

describe("canSendBack", () => {
  it.each([
    ["an ordinary ask", ask, true],
    ["a mirrored provider question", { ...ask, topic: "t3-question-abc" }, false],
    ["a lane suggestion", { ...ask, topic: "t3-lane-abc" }, false],
    [
      "an ask whose default zm applied",
      {
        ...ask,
        card: { ...ask.card!, recommend: "a" },
        apply_default: true,
        by: "2026-11-06T23:04:00Z",
        default_applied: "2026-11-06T23:04:05Z",
      },
      false,
    ],
  ])("%s", (_name, entry, expected) => {
    expect(canSendBack(entry)).toBe(expected);
  });
});

describe("personMail", () => {
  it("keeps a person's for-you note and drops agents' mail, reports and decision receipts", () => {
    const mail = (id: string, from: string, extra: Partial<ZmMail> = {}): ZmMail => ({
      id,
      from,
      body: "hi",
      created: "2026-11-06T08:27:27Z",
      to: "human:ic",
      ...extra,
    });
    const receipt = 'OWNER DECISION (ic via "mac", 2026-11-06 00:56 UTC) on 01M6: "A) Fix"';
    const kept = personMail([
      mail("agent-know", "mac/5b426be1", { for_you: "know", body: "Recommend: enroll now" }),
      mail("agent-needs", "mac/5b426be1", { needs: "human" }),
      mail("report", "human:ic", { kind: "report", for_you: "know" }),
      mail("own-reply", "human:ic", { body: "accept it." }),
      mail("machine-receipt", "machine:mac", { body: receipt, for_you: "know" }),
      mail("teammate-receipt", "human:bea", { body: receipt, for_you: "know" }),
      mail("withdrawn", "human:cyd", {
        body: "withdrawn by mac/1465c664; nothing was decided",
        for_you: "know",
      }),
      mail("teammate", "human:bea", { for_you: "know" }),
    ]);
    expect(kept.map((entry) => entry.id)).toEqual(["teammate"]);
  });
});

describe("reportSender", () => {
  const live = new Set(["mac/aaaaaaaa"]);
  it.each([
    ["a live session", "mac/aaaaaaaa", undefined, "live"],
    ["an ended session", "mac/bbbbbbbb", undefined, "ended"],
    ["an ended session whose thread is here", "mac/bbbbbbbb", "here", "resumable"],
    ["an ended session on another machine", "dev-02/bbbbbbbb", "elsewhere", "ended"],
    ["zm itself", "machine:mac", undefined, "other"],
    ["a person (a runner)", "human:bea", undefined, "other"],
  ] as const)("%s", (_name, from, resume, want) => {
    expect(reportSender({ from, resume }, live)).toBe(want);
  });
});

describe("replyReach", () => {
  it.each([
    [
      "owners, live agent",
      "mac/aaaaaaaa",
      "owners",
      undefined,
      "live",
      true,
      /Everyone .*agent .* reads/,
    ],
    [
      "owners, ended agent",
      "mac/bbbbbbbb",
      "owners",
      undefined,
      "ended",
      true,
      /Everyone .*has ended/,
    ],
    [
      "owners, resumable agent",
      "mac/bbbbbbbb",
      "owners",
      "here",
      "resumable",
      true,
      /Everyone .*agent that posted reads them/,
    ],
    [
      "owners, ended elsewhere",
      "dev-02/bbbbbbbb",
      "owners",
      "elsewhere",
      "ended",
      true,
      /Everyone .*ended on dev-02, so only Mezze there/,
    ],
    [
      "owners, zm itself",
      "machine:dev-05",
      "owners",
      undefined,
      "other",
      true,
      /Everyone .*machine's next/,
    ],
    [
      "owners, a job as a person",
      "human:bea",
      "owners",
      undefined,
      "other",
      true,
      /Everyone .*no agent/,
    ],
    [
      "private, live agent",
      "mac/aaaaaaaa",
      "human:ivo",
      undefined,
      "live",
      true,
      /^Only you .*reads your/,
    ],
    [
      "private, ended agent",
      "mac/bbbbbbbb",
      "human:ivo",
      undefined,
      "ended",
      false,
      /^Only you .*ended, so no one/,
    ],
    [
      "private, resumable agent",
      "mac/bbbbbbbb",
      "human:ivo",
      "here",
      "resumable",
      true,
      /^Only you .*reads your/,
    ],
    [
      "private, ended elsewhere",
      "dev-02/bbbbbbbb",
      "human:ivo",
      "elsewhere",
      "ended",
      false,
      /^Only you .*ended on dev-02/,
    ],
    [
      "private, zm itself",
      "machine:mac",
      "human:ivo",
      undefined,
      "other",
      true,
      /^Only you .*machine's next/,
    ],
    [
      "private, a job as a person",
      "human:bea",
      "human:ivo",
      undefined,
      "other",
      false,
      /^Only you .*no one/,
    ],
  ] as const)("%s", (_name, from, to, resume, sender, open, line) => {
    const reach = replyReach({ from, to, resume }, sender);
    expect(reach.open).toBe(open);
    expect(reach.line).toMatch(line);
  });
});

describe("groupAsks by same_as", () => {
  const card = (question: string) => ({ question, choices: [{ key: "a", label: "A" }] });
  it("puts asks an agent joined (same_as) under their first ask, whatever their wording", () => {
    const first = { ...ask, id: "A", card: card("Keep last year's swaps?") };
    const joined = { ...ask, id: "B", same_as: "A", card: card("Keep the swaps from last year?") };
    const orphan1 = { ...ask, id: "C", same_as: "Z", card: card("x") };
    const orphan2 = { ...ask, id: "D", same_as: "Z", card: card("y") };
    const groups = groupAsks([{ ask: first }, { ask: joined }, { ask: orphan1 }, { ask: orphan2 }]);
    expect(groups.map((g) => [g.primary.ask.id, g.duplicates.map((d) => d.ask.id)])).toEqual([
      ["A", ["B"]],
      ["C", ["D"]],
    ]);
  });

  it("never joins asks that run different things, by wording or by same_as", () => {
    const run = (machine: string) => ({
      ...card("Restart it?"),
      action: { kind: "run", on: "a", machine },
    });
    const plain = { ...ask, id: "A", card: card("Restart it?") };
    const onOne = { ...ask, id: "B", card: run("box-one") };
    const onOneAgain = { ...ask, id: "C", card: run("box-one") };
    const onTwo = { ...ask, id: "D", same_as: "B", card: run("box-two") };
    const groups = groupAsks([{ ask: plain }, { ask: onOne }, { ask: onOneAgain }, { ask: onTwo }]);
    expect(groups.map((g) => [g.primary.ask.id, g.duplicates.map((d) => d.ask.id)])).toEqual([
      ["A", []],
      ["B", []],
      ["C", []],
      ["D", []],
    ]);
  });

  it("never joins draft asks that run different things", () => {
    const draft = { ...ask, topic: "draft", subject: { work: "bd:demo-1" } };
    const plain = { ...draft, id: "A", card: card("Send it?") };
    const risky = {
      ...draft,
      id: "B",
      card: { ...card("Send it?"), action: { kind: "run", on: "a", risk: "irreversible" } },
    };
    expect(groupAsks([{ ask: plain }, { ask: risky }]).map((g) => g.primary.ask.id)).toEqual([
      "A",
      "B",
    ]);
  });

  it("shows an ask for someone else only to them", () => {
    const decisions = [
      { kind: "ask", owner_name: "bea", ask: { ...ask, id: "A" } },
      { kind: "ask", ask: { ...ask, id: "B" } },
    ];
    expect(asksForReader(decisions, ["ivo"]).map((d) => d.ask!.id)).toEqual(["B"]);
    expect(asksForReader(decisions, ["bea"]).map((d) => d.ask!.id)).toEqual(["A", "B"]);
  });

  it("compares the person when the ask carries one, else the names", () => {
    const decisions = [
      // For bea by another of his names; the directory knows both as one person.
      { kind: "ask", owner_name: "cyd-account", ask: { ...ask, id: "A", owner_person: "gh:2" } },
      // A name the reader holds, but a different person.
      { kind: "ask", owner_name: "ivo", ask: { ...ask, id: "B", owner_person: "gh:9" } },
      // Older asks carry no person.
      { kind: "ask", owner_name: "ivo", ask: { ...ask, id: "C" } },
    ];
    expect(asksForReader(decisions, ["bea"], ["gh:2"]).map((d) => d.ask!.id)).toEqual(["A"]);
    expect(asksForReader(decisions, ["ivo"], ["gh:1"]).map((d) => d.ask!.id)).toEqual(["C"]);
    // A reader the directory does not know is matched by name alone.
    expect(asksForReader(decisions, ["ivo"]).map((d) => d.ask!.id)).toEqual(["B", "C"]);
  });

  it("leaves asks held for an outside party out of the reader's count, even their own", () => {
    const held = { group: "Riverside", contact: "Dr. Rao", ref: "prog-7" };
    const decisions = [
      { kind: "ask", ask: { ...ask, id: "A", for: held } },
      { kind: "ask", owner_name: "ivo", ask: { ...ask, id: "B", for: held } },
      { kind: "ask", ask: { ...ask, id: "C" } },
    ];
    expect(asksForReader(decisions, ["ivo"]).map((d) => d.ask!.id)).toEqual(["C"]);
  });
});

describe("readerFrom", () => {
  const people = [
    { id: "gh:1", name: "ivo", names: ["ivo"], github: "ivogh" },
    {
      id: "gh:2",
      name: "bea",
      names: ["bea", "cyd-account"],
      aliases: ["cj"],
      github: "cyd-account",
      you: true,
    },
  ];

  it("takes every name of the directory's you row, this machine's own first", () => {
    expect(readerFrom(["cyd-account"], people)).toEqual({
      names: ["cyd-account", "bea", "cj"],
      person: ["gh:2"],
      people: [
        { id: "gh:1", names: ["ivo"], github: "ivogh" },
        { id: "gh:2", names: ["bea", "cyd-account", "cj"], github: "cyd-account" },
      ],
    });
  });

  it("keeps the id of every you row: an authority that has not folded the reader has its own", () => {
    const rows = [
      { id: "gh:1", name: "ivo", names: ["ivo"], you: true },
      { id: "01ULID", name: "ivo", names: ["ivo", "ivo-alt"], you: true },
    ];
    const reader = readerFrom([], rows);
    expect(reader.person).toEqual(["gh:1", "01ULID"]);
    expect(reader.names).toEqual(["ivo", "ivo-alt"]);
  });

  it("falls back to this machine's names when the directory is missing or has no you row", () => {
    expect(readerFrom(["bea", "cj"], [])).toEqual({ names: ["bea", "cj"], people: [] });
    expect(readerFrom(["bea"], [{ ...people[0]! }]).person).toBeUndefined();
  });
});

describe("heldFor and heldBoxes", () => {
  it("keys a held ask as zm dedupes it (ref, else group) and boxes it by that key", () => {
    expect(heldFor(ask)).toBeUndefined();
    expect(heldFor({ ...ask, for: { group: "Riverside", ref: "prog-7" } })).toEqual({
      key: "prog-7",
      title: "Riverside",
    });
    expect(heldFor({ ...ask, for: { group: "Riverside" } })).toEqual({
      key: "Riverside",
      title: "Riverside",
    });
    expect(heldFor({ ...ask, for: { contact: "Dr. Rao" } })).toBeUndefined();
    const held = (id: string, extra: object = {}) => ({
      kind: "ask",
      ...extra,
      ask: { ...ask, id, for: { group: "Riverside", ref: "prog-7" } },
    });
    const boxes = heldBoxes([
      held("A"),
      held("B", { owner_name: "ivo" }),
      held("C", { owner_name: "bea" }),
    ]);
    expect(boxes.map((box) => [box.key, box.entries.map((d) => d.ask!.id)])).toEqual([
      ["prog-7", ["A", "B", "C"]],
    ]);
  });
});

describe("openAsks", () => {
  it("lists every owner's open asks together and tags those aimed at someone else", () => {
    const entry = (id: string, extra: object = {}, askExtra: object = {}) => ({
      kind: "ask",
      ...extra,
      ask: { ...ask, id, ...askExtra },
    });
    const reader = ["ivo-account", "ivo"];
    const open = openAsks([
      entry("mine"),
      entry("me", { owner_name: "ivo" }),
      entry("c1", { owner_name: "bea" }),
      entry("held", { owner_name: "bea" }, { for: { group: "Riverside" } }),
      entry("done", { owner_name: "bea" }, { status: "answered" }),
    ]);
    expect(open.map((d) => [d.ask!.id, addressedTo(d, reader)])).toEqual([
      ["mine", undefined],
      ["me", undefined],
      ["c1", "bea"],
    ]);
  });
});

describe("agentDecisionParts", () => {
  it.each([
    [
      "AGENT DECISION: Keep the weekday names (e.g. Sat AM). Residents use them; a rename waits on Audra.",
      "Keep the weekday names (e.g. Sat AM).",
      "Residents use them; a rename waits on Audra.",
    ],
    ["AGENT DECISION Ship it as is", "Ship it as is", undefined],
  ])("%s", (text, choice, why) => {
    expect(agentDecisionParts(text)).toEqual({ choice, why });
  });
});

describe("workAction", () => {
  const reader = ["ivo-account"];
  it.each([
    [["owner-run", "t3-skin"], "step", ["owner-run"]],
    [["owner:ivo-account", "t3-skin"], "step", ["owner:ivo-account"]],
    [["owner-decision", "needs-ivo-account"], "decide", ["owner-decision", "needs-ivo-account"]],
    [["owner-run", "decision"], "step", ["owner-run", "decision"]],
  ])("%j", (labels, kind, handBack) => {
    expect(workAction({ labels }, reader)).toEqual({ kind, handBack });
  });
});

describe("pullRequestSubject", () => {
  it("names a pull request and reads zm's zero values as no pull request", () => {
    const pr = {
      ...ask,
      subject: { repo: "github.com/example-org/t3code", pr: 82, head_sha: "be9c95e592" },
    };
    expect(pullRequestSubject(pr)).toBe("example-org/t3code #82 · be9c95e");
    const plain = { ...ask, subject: { work: "bd:zm-1", repo: "", pr: 0 } };
    expect(isPullRequestAsk(plain)).toBe(false);
    expect(pullRequestSubject(plain)).toBeUndefined();
  });
});

describe("answerRoute", () => {
  const runAsk: ZmAsk = {
    ...ask,
    card: {
      question: "Run the probe?",
      choices: [
        { key: "a", label: "Run it" },
        { key: "b", label: "Don't" },
      ],
      action: { kind: "run", on: "a", machine: "build-box" },
    },
  };
  const binding = {
    receiptKey: "zm:a1",
    project: "gamma",
    approver: "key-dev-mac-0",
    state: "active",
    via: "login",
    boundAt: "2026-11-14T00:00:00Z",
  } as const;
  const active: ZmApproverStatus = { state: "active", bindings: [binding] };
  const answer = { project: "gamma", decision: "a" };

  it("signs every choice with Mezze's active key at the ask's authority", () => {
    expect(answerRoute(runAsk, { ...answer, text: "go", as: "contact" }, active)).toEqual({
      kind: "decide",
      input: {
        id: runAsk.id,
        project: "gamma",
        projectId: runAsk.project,
        cardSha256: runAsk.card_sha256,
        receiptKey: "zm:a1",
        decision: "a",
        text: "go",
        as: "contact",
      },
    });
    for (const input of [
      { ...answer, decision: "b" },
      { ...answer, decision: "other", text: "x" },
    ]) {
      expect(answerRoute(runAsk, input, active)).toMatchObject({ kind: "decide" });
      expect(answerRoute(ask, input, active)).toMatchObject({ kind: "decide" });
    }
    expect(
      answerRoute(runAsk, { project: "gamma", decision: " A ", text: "only staging" }, active),
    ).toMatchObject({ kind: "decide", input: { decision: "a", text: "only staging" } });
  });

  it("signs a word choice key, as a scheduled job's card names its choices", () => {
    const jobAsk: ZmAsk = {
      ...ask,
      card: {
        question: "Apply this proposed change?",
        choices: [
          { key: "apply", label: "Apply it" },
          { key: "skip", label: "Do not apply it" },
        ],
      },
    };
    const route = answerRoute(jobAsk, { project: "gamma", decision: "APPLY" }, active);
    expect(route).toMatchObject({ kind: "decide", input: { decision: "apply" } });
    if (route.kind !== "decide") throw new Error("expected a signed answer");
    expect(decodeDecide(route.input).decision).toBe("apply");
    expect(() => decodeDecide({ ...route.input, decision: "a b" })).toThrow();
    // Without Z3's key the same press goes to zm as the owner's answer.
    const unsigned = answerRoute(jobAsk, { project: "gamma", decision: "apply" }, undefined);
    if (unsigned.kind !== "choose") throw new Error("expected the owner's answer");
    expect(decodeChoose(unsigned.input).decision).toBe("apply");
    expect(decodeChoose({ ...unsigned.input, decision: "needs_context" }).decision).toBe(
      "needs_context",
    );
  });

  it.each([
    ["a request for more context", runAsk, { ...answer, decision: "needs_context", text: "who?" }],
    ["a pull request's ask", { ...runAsk, subject: { repo: "o/r", pr: 3 } }, answer],
    [
      "an ask at an authority Mezze's key isn't bound at",
      { ...runAsk, receipt_key: "zm:b2" },
      answer,
    ],
  ])("keeps %s on the owner path", (_name, entry, input) => {
    expect(answerRoute(entry, input, active)).toMatchObject({ kind: "choose" });
  });

  it.each([
    ["no key read yet", undefined],
    ["no key", { state: "unpaired", bindings: [] } as ZmApproverStatus],
    [
      "an old paired key still waiting for its phone",
      { state: "unconfirmed", bindings: [{ ...binding, via: "pair", state: "unconfirmed" }] },
    ],
  ] as const)(
    "answers as the owner with %s, and zm says if it takes a signature",
    (_n, approver) => {
      expect(answerRoute(runAsk, answer, approver)).toEqual({
        kind: "choose",
        input: { id: runAsk.id, project: "gamma", decision: "a" },
      });
    },
  );

  it.each([
    ["ended", "ended"],
    ["missing", "missing"],
  ] as const)(
    "asks to sign in again for the action's choice when the signed-in key is %s",
    (state, reason) => {
      const approver: ZmApproverStatus = {
        state: "unpaired",
        bindings: [{ ...binding, state, endedWhy: "replaced" }],
      };
      expect(answerRoute(runAsk, answer, approver)).toEqual({
        kind: "sign-in",
        machine: "build-box",
        reason,
      });
      // A plain choice stays the owner's; zm's signed-only refusal locks it if it must be signed.
      expect(answerRoute(runAsk, { ...answer, decision: "b" }, approver)).toMatchObject({
        kind: "choose",
      });
    },
  );

  it("still signs when the authority couldn't be read just now, and lets zm judge", () => {
    const approver: ZmApproverStatus = {
      state: "unpaired",
      bindings: [{ ...binding, state: "unknown", readError: "authority unreachable" }],
    };
    expect(answerRoute(runAsk, answer, approver)).toMatchObject({ kind: "decide" });
  });

  it("carries a risk card's typed word on the signed answer", () => {
    expect(answerRoute(runAsk, { ...answer, confirm: "build-box" }, active)).toMatchObject({
      kind: "decide",
      input: { decision: "a", confirm: "build-box" },
    });
  });

  it("says what runs where on the sign-in row", () => {
    expect(signInLine("build-box", "none")).toBe(
      "This choice runs a command on build-box. Sign in with GitHub to approve it, or answer on your phone.",
    );
    expect(signInLine(undefined, "ended")).toMatch(
      /^This choice takes a signed answer\. Mezze's key here was ended/,
    );
  });
});

describe("actionGate", () => {
  const base: ZmAsk = {
    ...ask,
    card: {
      question: "Restart the runner?",
      choices: [
        { key: "a", label: "Restart it" },
        { key: "b", label: "Leave it" },
      ],
      action: { kind: "run", on: "a", machine: "box-one" },
    },
  };
  const withAction = (extra: Partial<NonNullable<ZmAsk["card"]>["action"]>): ZmAsk => ({
    ...base,
    card: { ...base.card!, action: { ...base.card!.action!, ...extra } },
  });

  it("gives one button labelled with the on choice, no confirm on a plain card", () => {
    expect(actionGate(base, ["sam"])).toEqual({
      kind: "run",
      on: "a",
      label: "Restart it",
      machine: "box-one",
      confirm: undefined,
    });
    // A hand's yes starts the reader's own agent, and its button says so.
    const hand = { ...base, card: { ...base.card!, action: { kind: "hand", on: "a" } } };
    expect(actionGate(hand, ["sam"])).toMatchObject({ kind: "run", label: "Hand to my agent" });
  });

  it("leaves a card on another person's own machine to them", () => {
    expect(actionGate(withAction({ machine_person: "Robin" }), ["sam"])).toEqual({
      kind: "theirs",
      person: "Robin",
      machine: "box-one",
    });
    // The machine's person reading it gets the button; an unknown reader gets none.
    expect(actionGate(withAction({ machine_person: "Robin" }), ["robin"])?.kind).toBe("run");
    expect(actionGate(withAction({ machine_person: "Robin" }), [])?.kind).toBe("theirs");
    // Robin reading under another account's name is still Robin, by the directory's person id;
    // whom the card is addressed to says nothing about whose machine it is.
    const people = [
      { id: "p-robin", names: ["Robin", "robin-gh"] },
      { id: "p-sam", names: ["sam"] },
    ];
    const robins = withAction({ machine_person: "Robin" });
    expect(actionGate(robins, ["robin-gh"], { person: ["p-robin"], people })?.kind).toBe("run");
    const toSam = { ...robins, owner_person: "p-sam" };
    expect(actionGate(toSam, ["sam"], { person: ["p-sam"], people })?.kind).toBe("theirs");
    expect(actionGate(robins, ["robin-gh"], { person: ["p-robin"], people: [] })?.kind).toBe(
      "theirs",
    );
  });

  it("takes the exact word on a risk card, and never runs one zm sent no word for", () => {
    const risky = actionGate(withAction({ risk: "irreversible", confirm_word: "box-one" }), []);
    expect(risky).toMatchObject({ confirm: { word: "box-one", risk: "irreversible" } });
    const confirm = risky?.kind === "run" ? risky.confirm : undefined;
    expect(confirmTyped(confirm, "")).toBe(false);
    expect(confirmTyped(confirm, "box-on")).toBe(false);
    expect(confirmTyped(confirm, "Box-one")).toBe(false);
    expect(confirmTyped(confirm, " box-one ")).toBe(true);
    const wordless = actionGate(withAction({ risk: "spending" }), []);
    const none = wordless?.kind === "run" ? wordless.confirm : undefined;
    expect(none).toEqual({ word: undefined, risk: "spending" });
    expect(confirmTyped(none, "")).toBe(false);
    expect(confirmTyped(undefined, "")).toBe(true);
  });

  it("lets the action's choice go only with its word, and nothing on someone else's machine", () => {
    const plain = actionGate(base, []);
    expect(actionBlocked(plain, "a", undefined)).toBe(false);
    expect(actionBlocked(plain, "b", undefined)).toBe(false);
    const risky = actionGate(withAction({ risk: "spending", confirm_word: "box-one" }), []);
    // "Keep it", a shortcut or any path without the word.
    expect(actionBlocked(risky, "a", undefined)).toBe(true);
    expect(actionBlocked(risky, "a", "box-one")).toBe(false);
    expect(actionBlocked(risky, "b", undefined)).toBe(false);
    const theirs = actionGate(withAction({ machine_person: "Robin" }), ["sam"]);
    expect(actionBlocked(theirs, "b", undefined)).toBe(true);
    expect(actionBlocked(undefined, "a", undefined)).toBe(false);
    // A secret card's choice never goes as a bare answer: only its form sends it, with the value.
    const secret = actionGate(withAction({ kind: "secret", label: "sudo" }), []);
    expect(actionBlocked(secret, "a", undefined)).toBe(true);
    expect(actionBlocked(secret, "A", "box-one")).toBe(true);
    expect(actionBlocked(secret, "b", undefined)).toBe(false);
  });

  it("is undefined for a card with no action or an on choice it lacks", () => {
    const { action: _dropped, ...plain } = base.card!;
    expect(actionGate({ ...base, card: plain }, [])).toBe(undefined);
    expect(actionGate(withAction({ on: "z" }), [])).toBe(undefined);
    // A cased `on` still gets the gate, as answerRoute signs it.
    const cased = actionGate(withAction({ on: "A", risk: "spending", confirm_word: "w" }), []);
    expect(cased).toMatchObject({ kind: "run", on: "a" });
    expect(actionBlocked(cased, "a", undefined)).toBe(true);
  });
});

describe("accountChip", () => {
  const bound = {
    receiptKey: "zm:a1",
    project: "gamma",
    approver: "key-dev-mac-0",
    via: "login",
    login: "sam-gh",
    machine: "dev-mac",
    boundAt: "2026-11-14T00:00:00Z",
  } as const;
  const chip = (
    bindings: NonNullable<ZmApproverStatus["bindings"]>,
    github: string | null = null,
  ) => accountChip({ approver: { state: "active", bindings }, approverError: null, github });

  it("reads, then says when the key can't be read", () => {
    expect(accountChip({ approver: undefined, approverError: null, github: null })).toEqual({
      kind: "reading",
    });
    expect(accountChip({ approver: null, approverError: "no socket", github: "sam-gh" })).toEqual({
      kind: "unread",
      error: "no socket",
    });
  });

  it("names the account and machine when signed in, and lists every key that answers as you", () => {
    expect(chip([{ ...bound, state: "active" }])).toEqual({
      kind: "signed-in",
      login: "sam-gh",
      machine: "dev-mac",
      keys: [],
      keySet: "",
    });
    const two = [
      { approver: "k2", fingerprint: "p256:2", machine: "laptop" },
      { approver: "k1", fingerprint: "p256:1", machine: "dev-mac" },
    ];
    expect(chip([{ ...bound, state: "active", activeKeys: two }])).toMatchObject({
      kind: "signed-in",
      keys: ["laptop", "dev-mac"],
      keySet: "k1,k2",
    });
  });

  it("raises a replaced key above an active one, with where and when", () => {
    expect(
      chip([
        { ...bound, receiptKey: "zm:b2", state: "active" },
        { ...bound, state: "ended", endedWhy: "replaced", ended: "2026-11-14T03:00:00Z" },
      ]),
    ).toEqual({
      kind: "replaced",
      login: "sam-gh",
      machine: "dev-mac",
      at: "2026-11-14T03:00:00Z",
      project: "gamma",
    });
  });

  it("keeps an active key above a stale authority's ended one", () => {
    expect(
      chip([
        { ...bound, receiptKey: "zm:old", state: "missing", boundAt: "2026-11-15T00:00:00Z" },
        { ...bound, state: "active" },
      ]),
    ).toMatchObject({ kind: "signed-in", login: "sam-gh" });
  });

  it("says signed out for a key ended another way or gone at the authority", () => {
    expect(chip([{ ...bound, state: "ended", endedWhy: "removed" }])).toMatchObject({
      kind: "ended",
      missing: false,
    });
    expect(chip([{ ...bound, state: "missing" }])).toMatchObject({ kind: "ended", missing: true });
  });

  it("falls back to zm's GitHub link, then signed out", () => {
    expect(chip([], "sam-gh")).toEqual({ kind: "linked", login: "sam-gh" });
    expect(chip([])).toEqual({ kind: "signed-out" });
    // An old paired key that never confirmed is not a sign-in.
    expect(chip([{ ...bound, via: "pair", state: "unconfirmed" }])).toEqual({
      kind: "signed-out",
    });
  });
});

describe("accountLines", () => {
  const formatAt = (iso: string) => iso;
  const many = {
    kind: "signed-in",
    login: "sam-gh",
    machine: "dev-mac",
    keys: ["dev-mac", "laptop"],
    keySet: "k1,k2",
  } as const;

  it("stops alarming for keys the person said are theirs, until another joins", () => {
    expect(accountLines(many, formatAt, { canSignIn: true }).alarm).toBe(true);
    const known = { canSignIn: true, knownKeys: ["k7,k8", "k1,k2"] };
    expect(accountLines(many, formatAt, known).alarm).toBe(false);
    const three = { ...many, keys: [...many.keys, "box"], keySet: "k1,k2,k3" };
    expect(accountLines(three, formatAt, known).alarm).toBe(true);
  });

  it("offers no sign-in it can't show when no project's card is listed", () => {
    expect(accountLines({ kind: "signed-out" }, formatAt, { canSignIn: true }).label).toBe(
      "Sign in with GitHub",
    );
    const none = accountLines({ kind: "signed-out" }, formatAt, { canSignIn: false });
    expect(none.label).toBe("Not signed in");
    expect(none.line).not.toMatch(/Sign in/);
    expect(
      accountLines({ kind: "linked", login: "sam-gh" }, formatAt, { canSignIn: false }).line,
    ).not.toMatch(/Sign in/);
  });
});

describe("closingRoute", () => {
  const card: ZmAsk = {
    ...ask,
    card: {
      question: "Restart the runner?",
      choices: [
        { key: "a", label: "Restart it" },
        { key: "b", label: "Leave it" },
      ],
      action: { kind: "run", on: "A", machine: "box-one" },
    },
  };
  const choose = answerRoute(card, { project: "gamma", decision: "b" }, undefined);

  it("answers an ordinary choice in place once the key is read", () => {
    expect(closingRoute(card, "b", choose, true)).toBe(choose);
  });

  it("sends the action's choice, a key still read, a sign-in or someone's own machine to Decisions", () => {
    expect(closingRoute(card, "a", choose, true)).toBe(undefined);
    expect(closingRoute(card, "b", choose, false)).toBe(undefined);
    const signIn = { kind: "sign-in", machine: undefined, reason: "ended" } as const;
    expect(closingRoute(card, "b", signIn, true)).toBe(undefined);
    const theirs: ZmAsk = {
      ...card,
      card: { ...card.card!, action: { ...card.card!.action!, machine_person: "Robin" } },
    };
    expect(closingRoute(theirs, "b", choose, true)).toBe(undefined);
  });
});

describe("refusal", () => {
  it.each([
    ["sign-in", "not-owner"],
    ["pair-key", "sign-in-key"],
    ["refresh", "show"],
    ["retry", "show"],
    [undefined, "show"],
  ] as const)("reads a %s refusal as %s", (action, kind) => {
    expect(refusal({ message: "m", ...(action ? { action } : {}) })).toBe(kind);
  });
});

describe("settledRefusal", () => {
  it.each([
    [
      { message: "This ask was already decided.", action: "refresh" },
      "This ask was already decided.",
    ],
    [{ message: "This ask was withdrawn.", action: "refresh" }, "This ask was withdrawn."],
    [
      { message: "This ask is gone. It may have been withdrawn.", action: "refresh" },
      "This ask is gone. It may have been withdrawn.",
    ],
    [
      {
        message: "Already answered by bea: B) Hold",
        action: "refresh",
        prior: { decision: "b", approver: "bea", answer: "B) Hold" },
      },
      "Answered by bea: B) Hold",
    ],
    [
      {
        message: "The ask changed since it was read. Refresh, then answer again.",
        action: "refresh",
      },
      undefined,
    ],
    [
      {
        message: "Mezze can't reach zm on dev-05 right now. Try again in a minute.",
        action: "retry",
      },
      undefined,
    ],
    [{ message: "Only an owner of this project can decide this.", action: "sign-in" }, undefined],
  ] as const)("reads %j as settled with %s", (problem, line) => {
    expect(settledRefusal(problem)).toBe(line);
  });
});

describe("signedProblem", () => {
  it.each([
    ["ask 01X already decided", "refresh"],
    ["ask 01X was withdrawn", "refresh"],
    ["this answer was signed for another card; read the ask again", "refresh"],
    ["forbidden", "retry"],
  ] as const)("reads %s as %s", (detail, action) => {
    expect(signedProblem(detail)).toMatchObject({ action, detail });
  });
});

describe("selecting an ask from a notification", () => {
  const entry = (id: string, extra: Partial<ZmAsk> = {}) => ({
    kind: "ask",
    project_slug: "harbor",
    ask: { ...ask, id, ...extra },
  });
  const ordinary = entry("ordinary");
  const joined = entry("joined", { same_as: "ordinary" });
  const held = entry("held", { for: { group: "customer" } });
  const inverted = entry("inverted", {
    same_as: "ordinary",
    card: { question: "Q", choices: [{ key: "b", label: "A" }] },
  });
  const elsewhere = entry("elsewhere", { project: "other" });
  const entries = [ordinary, held, joined, inverted, elsewhere];

  it("keeps only compatible explicit joins together and focuses the named member", () => {
    const groups = groupAsks(entries, joined.ask.id);
    expect(groups.map(({ primary }) => primary.ask.id)).toEqual([
      "joined",
      "held",
      "inverted",
      "elsewhere",
    ]);
    expect(groups[0]?.duplicates).toEqual([ordinary]);
  });

  it.each([ordinary, held, joined, inverted, elsewhere])(
    "routes the selected ID $ask.id and its own choice",
    (entry) => {
      const target = selectedAsk(entries, entry.ask.id)!;
      expect(target).toEqual({ primary: entry, duplicates: [] });
      const decision = entry.ask.card!.choices[0]!.key;
      const route = answerRoute(
        target.primary.ask!,
        { project: entry.project_slug, decision },
        undefined,
      );
      expect(route).toMatchObject({ input: { id: entry.ask.id, decision } });
    },
  );

  it.each(["decided", "stale"] as const)(
    "submits the focused join member once on %s",
    async (receipt) => {
      const group = groupAsks(entries, joined.ask.id)[0]!;
      const sent: string[] = [];
      const problem = signedProblem("card hash changed");
      const outcome = await submitSelectedAsk(
        group,
        async (entry) => {
          sent.push(entry.ask!.id);
          return receipt === "stale"
            ? { _tag: "refused", problem }
            : { _tag: "decided", decision: "a" };
        },
        () => "Recorded",
      );
      expect(sent).toEqual(["joined"]);
      expect(outcome).toEqual(
        receipt === "stale" ? { kind: "failed", problem } : { kind: "done", line: "Recorded" },
      );
    },
  );
});

describe("lastGood", () => {
  const failure = Cause.fail(new Error("zm socket is gone"));

  it("keeps the old value and says why the refresh failed", () => {
    const result = AsyncResult.failure(failure, {
      previousSuccess: Option.some(AsyncResult.success("old")),
    });
    expect(lastGood(result)).toEqual({ value: "old", error: "zm socket is gone" });
  });

  it("has nothing for a failure with no earlier success, or before the first load", () => {
    expect(lastGood(AsyncResult.failure(failure))).toBeNull();
    expect(lastGood(AsyncResult.initial())).toBeNull();
  });

  it("clears the error on a success", () => {
    expect(lastGood(AsyncResult.success("new"))).toEqual({ value: "new", error: null });
  });
});

describe("refreshNotices", () => {
  it.each([
    [false, false, true, null, false],
    [true, false, true, "Can't reach zm. Showing the last list.", false],
    [false, true, true, "Messages may be out of date.", false],
    [false, true, false, null, true],
    [true, true, false, "Can't reach zm. Showing the last list.", true],
  ])(
    "decisions failed %s, inbox failed %s, inbox loaded %s",
    (decisionsFailed, inboxFailed, inboxLoaded, stale, inboxMissing) => {
      expect(refreshNotices({ decisionsFailed, inboxFailed, inboxLoaded })).toEqual({
        stale,
        inboxMissing,
      });
    },
  );
});

describe("noteTooLong", () => {
  it("measures UTF-8 bytes against zm's 2000 byte cap", () => {
    expect(NOTE_MAX_BYTES).toBe(2_000);
    expect(noteTooLong("a".repeat(2_000))).toBe(false);
    expect(noteTooLong("a".repeat(2_001))).toBe(true);
    // 1000 two-byte characters fit; 1001 are 2002 bytes, though far under 2000 characters.
    expect(noteBytes("é".repeat(1_000))).toBe(2_000);
    expect(noteTooLong("é".repeat(1_000))).toBe(false);
    expect(noteTooLong("é".repeat(1_001))).toBe(true);
  });
});

const decodeList = Schema.decodeSync(ZmDecisionList);

describe("decision cards' background and searched", () => {
  it("keeps what zm sends beside the question, and the machine the list was read on", () => {
    const list = decodeList({
      decisions: [
        {
          kind: "ask",
          ask: {
            ...ask,
            asked_by: "farm-2/aaaaaaaa",
            card: {
              question: "Q",
              choices: [{ key: "a", label: "A" }],
              background: "The nightly job runs at 2am.",
              searched: "Three videos: 95 MB, 103 MB and 960 MB.",
            },
          },
        },
      ],
      reader: ["ivo-account"],
      machine: "ivos-macbook-pro",
    });
    expect(list.decisions[0]!.ask!.card).toMatchObject({
      background: "The nightly job runs at 2am.",
      searched: "Three videos: 95 MB, 103 MB and 960 MB.",
    });
    expect(list.machine).toBe("ivos-macbook-pro");
  });
});

describe("what an ask is about", () => {
  it("decodes work_title, thread_title and pr_url, and an older ask without them", () => {
    const list = decodeList({
      decisions: [
        {
          kind: "ask",
          ask: {
            ...ask,
            work_title: "Move the nightly export",
            thread_title: "Fix the export",
            pr_url: "https://github.com/a/b/pull/7",
          },
        },
        { kind: "ask", ask },
      ],
      reader: [],
      machine: "m",
    });
    expect(askAbout(list.decisions[0]!.ask!)).toEqual({
      about: "Move the nightly export",
      prUrl: "https://github.com/a/b/pull/7",
    });
    expect(askAbout(list.decisions[1]!.ask!)).toEqual({});
  });

  it("says About the thread's title when the item has no title, and drops a link that is not https", () => {
    expect(askAbout({ ...ask, thread_title: "Fix the export", work_title: " " })).toEqual({
      about: "Fix the export",
    });
    expect(askAbout({ ...ask, pr_url: "javascript:alert(1)" })).toEqual({});
    expect(askAbout({ ...ask, pr_url: "http://github.com/a/b/pull/7" })).toEqual({});
  });
});

describe("askForLabel, askFromLabel and readerHeader", () => {
  it("says who an ask is for, where its agent runs, and who the reader is", () => {
    expect(askForLabel({})).toBe("For all owners");
    expect(askForLabel({ owner_name: "bea" })).toBe("For bea");
    expect(askFromLabel({ ...ask, asked_by: "farm-2/aaaaaaaa" })).toBe("From an agent on farm-2");
    expect(askFromLabel({ ...ask, asked_by: "human:bea" })).toBeUndefined();
    expect(askFromLabel(ask)).toBeUndefined();
    const machine = "ivos-macbook-pro";
    expect(readerHeader({ reader: ["ivo-account", "ivo"], github: "IvoGh", machine })).toEqual({
      name: "ivo",
      github: "IvoGh",
      machine,
    });
    expect(readerHeader({ reader: ["ivo-account"], github: null })).toEqual({
      name: "ivo-account",
    });
    expect(readerHeader({ reader: [] })).toBeUndefined();
  });

  it("alerts for an ask that names nobody, and not for one that names someone else", () => {
    const decisions = [
      { kind: "ask", ask: { ...ask, id: "A" } },
      { kind: "ask", owner_name: "bea", ask: { ...ask, id: "B" } },
    ];
    expect(
      newAskGroups({ decisions, reader: ["ivo"], seen: [] }).fresh.map((g) => g.primary.ask!.id),
    ).toEqual(["A"]);
  });
});
