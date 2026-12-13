import type { ZmAsk, ZmAskAction } from "@t3tools/zm-client/schema";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { ZmDecisionCard } from "./ZmDecisionCard";
import {
  askEntry,
  askLane,
  askRowKey,
  choiceConsequence,
  choiceForKey,
  groupAsks,
  mailEntry,
  routeAsks,
  routeWork,
  splitDecided,
  threadAskGroups,
  triage,
  workEntry,
} from "./zmDecisions.logic";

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

describe("groupAsks", () => {
  it("keeps matching wording on separate rows", () => {
    const twin = {
      ...ask,
      id: "B",
      card: { question: " q", choices: [{ key: "a", label: "a " }] },
    };
    const other = {
      ...ask,
      id: "C",
      card: { question: "Q2", choices: [{ key: "a", label: "A" }] },
    };
    const groups = groupAsks([{ ask }, { ask: twin }, { ask: other }]);
    expect(groups.map((group) => [group.primary.ask.id, group.duplicates.length])).toEqual([
      [ask.id, 0],
      ["B", 0],
      ["C", 0],
    ]);
  });

  it("never batch-approves distinct draft subjects, even with matching cards or same_as", () => {
    const a = { ...ask, topic: "draft", subject: { work: "local:a" } };
    const b = { ...a, id: "B", subject: { work: "local:b" } };
    const c = { ...b, id: "C", same_as: a.id };
    const otherProject = { ...a, id: "D", project: "OTHER" };
    expect(
      groupAsks([{ ask: a }, { ask: b }, { ask: c }, { ask: otherProject }]).map(
        (g) => g.duplicates.length,
      ),
    ).toEqual([0, 0, 0, 0]);
    const { project: _project, ...missingProject } = a;
    expect(
      groupAsks([{ ask: missingProject }, { ask: { ...missingProject, id: "E" } }]),
    ).toHaveLength(2);
  });

  it("finds a thread's open asks by exact ID", () => {
    const entry = (id: string, thread: string, status = "open") => ({
      kind: "ask",
      thread_id: thread,
      ask: { ...ask, id, status },
    });
    const groups = threadAskGroups(
      [entry("A", "t1"), entry("B", "t1"), entry("C", "t2"), entry("D", "t1", "answered")],
      "t1",
    );
    expect(groups.map((group) => group.primary.ask!.id)).toEqual(["A", "B"]);
    expect(askRowKey(groups, "B")).toBe("ask:B");
    expect(askRowKey(groups, "C")).toBeUndefined();
  });
});

describe("routeWork", () => {
  it("keeps unnamed and the reader's items in view and folds others' by owner", () => {
    const items = [{ id: 1 }, { id: 2, owner_name: "bea" }, { id: 3, owner_name: "ivo" }];
    const routed = routeWork(items, ["ivo-account", "ivo"]);
    expect(routed.mine.map((item) => item.id)).toEqual([1, 3]);
    expect(routed.others).toEqual([["bea", [{ id: 2, owner_name: "bea" }]]]);
  });
});

describe("routeAsks", () => {
  it("sorts open asks into the reader's, everyone's, and each other person's by name, boxes held asks by party", () => {
    const held = { group: "Riverside", contact: "Dr. Rao", ref: "prog-7" };
    const heldAsk = { for: held, card: ask.card };
    const entry = (id: string, extra: object = {}, askExtra: object = {}) => ({
      kind: "ask",
      ...extra,
      ask: { ...ask, id, card: { question: id, choices: ask.card!.choices }, ...askExtra },
    });
    const routed = routeAsks(
      [
        entry("A", {}, heldAsk),
        entry("B", { owner_name: "ivo" }, heldAsk),
        entry("C", { owner_name: "bea" }, heldAsk),
        entry("D"),
        entry("E", { owner_name: "bea" }, { asked_by: "farm-2/aaaaaaaa" }),
        entry("F", { owner_name: "ivo" }),
        entry("G", { owner_name: "bea" }, { asked_by: "ivos-macbook-pro/bbbbbbbb" }),
        entry("H", { owner_name: "bea" }, { status: "decided" }),
        // An explicit join stays with the first ask.
        entry("I", { owner_name: "ivo" }, { card: ask.card }),
        entry("J", { owner_name: "bea" }, { card: ask.card, same_as: "I" }),
      ],
      ["ivo-account", "ivo"],
      { machine: "ivos-macbook-pro" },
    );
    expect(routed.mine.map((d) => d.ask!.id)).toEqual(["F", "I", "J"]);
    expect(routed.everyone.map((d) => d.ask!.id)).toEqual(["D"]);
    expect(routed.others.map((box) => [box.name, box.entries.map((d) => d.ask!.id)])).toEqual([
      ["bea", ["G", "E"]],
    ]);
    expect(routed.held.map((box) => [box.key, box.title, box.entries.length])).toEqual([
      ["prog-7", "Riverside", 3],
    ]);
    expect(askRowKey(groupAsks(routed.held[0]!.entries), "B")).toBe("ask:B");
  });
  it("matches the reader by person when the ask carries one, and folds a person's names into one section with their login", () => {
    const entry = (id: string, owner_name: string, owner_person?: string) => ({
      kind: "ask",
      owner_name,
      ask: {
        ...ask,
        id,
        card: { question: id, choices: ask.card!.choices },
        ...(owner_person ? { owner_person } : {}),
      },
    });
    const people = [
      { id: "github:1", names: ["ivo", "ivo-account"], github: "ivogh" },
      { id: "github:2", names: ["bea", "cyd-account"], github: "cyd-account" },
    ];
    const routed = routeAsks(
      [
        // Another of the reader's names, which this Mac never knew itself by.
        entry("A", "ivoalt", "github:1"),
        // The reader's name, but another person: the person wins.
        entry("B", "ivo", "github:9"),
        entry("C", "bea", "github:2"),
        entry("D", "cyd-account", "github:2"),
        // An older ask has no person: it falls back to the names.
        entry("E", "ivo"),
        entry("F", "rae"),
        // An older ask to another name of bea joins his section through the directory.
        entry("G", "cyd-account"),
        // Two asks for a person the directory lacks, one old and one with an id: one section.
        entry("H", "rae", "github:7"),
      ],
      ["ivo", "ivo-account"],
      { person: ["github:1"], people },
    );
    expect(routed.mine.map((d) => d.ask!.id)).toEqual(["A", "E"]);
    expect(
      routed.others.map((box) => [box.name, box.github, box.entries.map((d) => d.ask!.id)]),
    ).toEqual([
      ["bea", "cyd-account", ["C", "D", "G"]],
      ["ivo", undefined, ["B"]],
      ["rae", undefined, ["F", "H"]],
    ]);
  });
});

describe("splitDecided", () => {
  it("keeps the reader's own step on top until they did it, and folds others' turns", () => {
    const step = {
      label: "Press Install",
      steps: ["Press Install."],
      link: "https://github.com/apps/x/installations/new",
    };
    const row = (id: string, owner: string, extra: Partial<ZmAsk> = {}) => ({
      kind: "ask",
      ask: {
        id,
        status: "answered",
        created: "2026-11-16T10:00:00Z",
        owner,
        card: { question: "Install it?", choices: [], owner_step: step },
        decision: { decision: "a", time: "2026-11-16T10:05:00Z" },
        action_state: { state: "approved" },
        ...extra,
      } satisfies ZmAsk,
    });
    const mine = row("a1", "ivo");
    const byPerson = row("a2", "ivo-work", { owner_person: "p-ivo" });
    const theirs = row("a3", "bea");
    const done = row("a4", "ivo", { action_state: { state: "done" } });
    const plainLink = row("a5", "ivo", {
      card: { question: "Install it?", choices: [], owner_step: { ...step, link: "http://x.com" } },
    });
    const said = row("a6", "ivo", {
      action_state: { state: "approved", step_done_at: "2026-11-16T11:00:00Z" },
    });
    const { yours, waiting, rest } = splitDecided(
      [mine, byPerson, theirs, done, plainLink, said],
      ["ivo"],
      ["p-ivo"],
      Date.parse("2026-11-16T12:00:00Z"),
    );
    expect(yours.map((entry) => entry.ask!.id)).toEqual(["a1", "a2"]);
    expect(waiting.map((entry) => entry.ask!.id)).toEqual(["a3", "a5", "a6"]);
    expect(rest.map((entry) => entry.ask!.id)).toEqual(["a4"]);
  });
});

describe("triage", () => {
  const askAt = (id: string, priority: number, created: string) => ({
    kind: "ask",
    priority,
    ask: { ...ask, id, created, card: { question: id, choices: ask.card!.choices } },
  });
  const { card: _card, ...prAsk } = ask;
  const decide = { kind: "decide" } as const;
  const elsewhere = { kind: "elsewhere", reason: "phone" } as const;
  const asks = [
    askAt("old-p2", 2, "2026-11-01T00:00:00Z"),
    askAt("new-p1", 1, "2026-11-04T00:00:00Z"),
    askAt("new-p2", 2, "2026-11-03T00:00:00.5Z"),
    {
      kind: "ask",
      priority: 0,
      ask: { ...prAsk, id: "pr", subject: { repo: "github.com/a/b", pr: 7 } },
    },
    askAt("gone", 0, "2026-11-01T00:00:00Z"),
  ];
  const entries = [
    workEntry({ kind: "work", priority: 0, work: { id: "bd:w", title: "W" } }),
    mailEntry({ id: "m", from: "bea", body: "hi", created: "2026-11-02T00:00:00Z" }),
    ...groupAsks(asks).map((group) =>
      askEntry(group, ["pr", "gone"].includes(group.primary.ask!.id) ? elsewhere : decide),
    ),
  ];
  const keys = (rows: ReturnType<typeof triage>) => rows.map((row) => row.key);

  it("orders asks to decide by priority then age, then mail, work, pull requests, the rest", () => {
    const rows = triage(entries, new Map());
    expect(keys(rows)).toEqual([
      "ask:new-p1",
      "ask:old-p2",
      "ask:new-p2",
      "mail:m",
      "work:bd:w",
      "ask:pr",
      "ask:gone",
    ]);
    expect(rows.slice(-2).map((row) => row.lane)).toEqual(["phone", "elsewhere"]);
  });

  it("keeps a settled row in its slot after zm drops or re-files it", () => {
    const decided = entries.find((entry) => entry.key === "ask:old-p2")!;
    const acked = entries.find((entry) => entry.key === "mail:m")!;
    // zm now lists the decided ask as answered (decided elsewhere) and no longer lists the mail.
    const after = entries
      .filter((entry) => entry !== acked)
      .map((entry) => (entry === decided ? { ...entry, action: elsewhere } : entry));
    const settled = new Map([
      [decided.key, { entry: decided, done: "Decided" }],
      [acked.key, { entry: acked, done: "Acked" }],
    ]);
    const rows = triage(after, settled);
    expect(keys(rows)).toEqual(keys(triage(entries, new Map())));
    expect(rows.filter((row) => row.done).map((row) => row.done)).toEqual(["Decided", "Acked"]);
  });

  it("keeps an ask no zm of the reader's decides, or whose zm is down, in Decide (zm-khzu)", () => {
    const [group] = groupAsks([{ kind: "ask", ask }]);
    expect(askLane(group!, { kind: "not-owner" })).toBe("decide");
    expect(askLane(group!, { kind: "decide" })).toBe("decide");
    expect(askLane(group!, elsewhere)).toBe("elsewhere");
  });

  it("puts cards zm's judge could not check after the open ones, the soonest deadline first", () => {
    const held = (id: string, priority: number, by?: string) => ({
      kind: "ask",
      priority,
      ask: {
        ...ask,
        id,
        not_checked: true,
        ...(by ? { by } : {}),
        card: { question: id, choices: ask.card!.choices },
      },
    });
    const withHeld = [
      ...entries,
      ...groupAsks([
        held("held-none", 0),
        held("held-late", 0, "2026-11-09T00:00:00Z"),
        held("held-soon", 3, "2026-11-08T00:00:00Z"),
      ]).map((group) => askEntry(group, decide)),
    ];
    const rows = triage(withHeld, new Map());
    expect(keys(rows).slice(0, 7)).toEqual([
      "ask:new-p1",
      "ask:old-p2",
      "ask:new-p2",
      "ask:held-soon",
      "ask:held-late",
      "ask:held-none",
      "mail:m",
    ]);
    expect(rows[3]!.lane).toBe("unchecked");
  });
});

describe("choiceConsequence", () => {
  const ackMail: ZmAskAction = {
    kind: "ack-mail",
    ids: ["01M6M3Q3TY7N3XTQYF4X43C1WZ"],
    on: "a",
    count: 145,
    samples: ["one", "two", "three", "four"],
  };

  it("names what the action choice runs and that the others run nothing", () => {
    expect(choiceConsequence(ackMail, "a")).toEqual({
      runs: true,
      line: "Runs: acks 145 mails as you",
      samples: ["one", "two", "three"],
    });
    expect(choiceConsequence(ackMail, "b")).toEqual({
      runs: false,
      line: "Runs nothing",
      samples: [],
    });
  });

  it("shows nothing for a card without an action", () => {
    expect(choiceConsequence(undefined, "a")).toBeUndefined();
  });

  it("says in plain words who does the work, and still flags a kind it does not know", () => {
    expect(choiceConsequence({ kind: "run", on: "a", machine: "box-one" }, "a")).toEqual({
      runs: true,
      line: "Starts the work for you",
      samples: [],
    });
    expect(choiceConsequence({ kind: "close-work", on: "b" }, "b")).toEqual({
      runs: true,
      line: "Runs a step for you",
      samples: [],
    });
  });

  it("renders samples as escaped text, never markup", () => {
    const html = renderToStaticMarkup(
      createElement(ZmDecisionCard, {
        choices: [{ key: "a", label: "Ack them" }],
        action: { ...ackMail, samples: ['<img src=x onerror="alert(1)">', "**bold** [x](y)"] },
      }),
    );
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain("**bold** [x](y)");
  });
});

describe("choiceForKey", () => {
  const choices = ["a", "b"];
  const key = (value: string, flags: Partial<Parameters<typeof choiceForKey>[0]> = {}) =>
    choiceForKey(
      { key: value, modified: false, typing: false, fromInside: true, ...flags },
      choices,
    );

  it("picks a choice by digit only for unmodified keys from the card itself", () => {
    expect(key("1")).toBe("a");
    expect(key("2")).toBe("b");
    expect(key("3")).toBeUndefined();
    expect(key("0")).toBeUndefined();
    expect(key("1", { modified: true })).toBeUndefined();
    expect(key("1", { typing: true })).toBeUndefined();
    // A digit pressed in the card's open media dialog, bubbled through the portal.
    expect(key("1", { fromInside: false })).toBeUndefined();
  });
});
