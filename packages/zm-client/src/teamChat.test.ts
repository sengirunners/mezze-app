// oxlint-disable effecttsgo/global-date -- Local calendar days and clock labels for chat views, outside an Effect runtime.
import type { ZmTeamMail } from "./schema.ts";
import { describe, expect, it } from "vite-plus/test";

import {
  badgeCount,
  channelBadgeCount,
  channelId,
  channelList,
  channelThreads,
  channelSince,
  chatWith,
  composeTarget,
  type Conversation,
  conversations,
  dayLabel,
  findChannel,
  markConvs,
  markProject,
  marksAheadOf,
  mergeMarks,
  memberChange,
  noticeLines,
  memberChangeText,
  mentionNames,
  messageParts,
  readableIds,
  readMarker,
  receipt,
  receiptText,
  recipientChoices,
  replyScope,
  replyRoute,
  replyTarget,
  roomItems,
  runLabel,
  seenSince,
  sendRefusal,
  speaker,
  takeRecipients,
  updateCards,
} from "./teamChat.ts";

// Local wall-clock times, so day breaks hold in any timezone.
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 10, day, hour, minute).toISOString();

const mail = (id: string, created: string, extra: Partial<ZmTeamMail> = {}): ZmTeamMail => ({
  id,
  from: "human:bea",
  to: "owners",
  body: id,
  created,
  ...extra,
});

const GROUP = ["human:bea", "human:ivo", "human:vida"];
const GROUP_ID = "group:human:bea,human:ivo,human:vida";

const shape = (items: ReturnType<typeof roomItems>) =>
  items.map((item) =>
    item.kind === "group" ? item.messages.map((message) => message.mail.id).join(",") : item.kind,
  );

describe("roomItems", () => {
  const room = [
    mail("c3", at(4, 9, 30)),
    mail("c1", at(3, 18)),
    mail("c2", at(4, 9, 0)),
    mail("dev-a", at(4, 9, 32), { from: "dev-05/aa", to: "human:bea", kind: "nudge" }),
    mail("dev-b", at(4, 9, 33), { from: "machine:dev-05", to: "owners", kind: "nudge" }),
    mail("me", at(4, 9, 34), { from: "human:ivo", reply_to: "c3" }),
    mail("c4", at(4, 9, 35)),
    mail("c5", at(4, 9, 50)),
    mail("c6", at(4, 11)),
  ];

  it("stamps the time on a new day or after an hour's quiet, and runs a sender's bubbles", () => {
    expect(shape(roomItems(room, { me: "human:ivo", since: undefined }))).toEqual([
      "time",
      "c1",
      "time",
      "c2",
      "c3",
      // An agent's sessions and its machine mailbox are one voice.
      "dev-a,dev-b",
      "me",
      "c4",
      // Fifteen quiet minutes start a new run without a stamp.
      "c5",
      "time",
      "c6",
    ]);
  });

  it("marks your runs and agents' nudges", () => {
    const groups = roomItems(room, { me: "human:ivo", since: undefined }).flatMap((item) =>
      item.kind === "group" ? [`${item.messages[0]?.mail.id}:${item.mine}:${item.nudge}`] : [],
    );
    expect(groups.slice(3, 5)).toEqual(["dev-a:false:true", "me:true:false"]);
  });

  it("puts the new divider before the first unread mail that is not yours", () => {
    const items = roomItems(room, { me: "human:ivo", since: at(4, 9, 33) });
    expect(shape(items).slice(6, 9)).toEqual(["me", "new", "c4"]);
  });

  it("links a reply to its parent when the parent is in the room", () => {
    const items = roomItems(room, { me: "human:ivo", since: undefined });
    const reply = items.flatMap((item) => (item.kind === "group" ? item.messages : []));
    expect(reply.find((message) => message.mail.id === "me")?.parent?.id).toBe("c3");
  });
});

describe("mentionNames", () => {
  it("finds each @-mentioned name once, not email addresses", () => {
    expect(
      mentionNames("@bea can you look? cc @cyd.g, (@bea) and mail me at j@example.com."),
    ).toEqual(["bea", "cyd.g"]);
  });
});

describe("messageParts", () => {
  const prefixes = ["zm", "harbor", "sengi"];
  const issues = (text: string) =>
    messageParts(text, prefixes).flatMap((part) => (part.kind === "issue" ? [part.id] : []));

  it("links issue ids but not package names, paths or branch names", () => {
    expect(
      issues(
        "zm-eakh.2.6 and bd:sengi-r0e3s.49, harbor-16u0e. Not zm-client, harbor-micro-health, packages/zm-fork or zm-eakh.2.8.5-team-chat.",
      ),
    ).toEqual(["zm-eakh.2.6", "sengi-r0e3s.49", "harbor-16u0e"]);
  });

  it("keeps the text around links intact", () => {
    expect(messageParts("PR: https://github.com/x/y/pull/2. See zm-c5y6c.15.", prefixes)).toEqual([
      { kind: "text", at: 0, text: "PR: " },
      { kind: "url", at: 4, url: "https://github.com/x/y/pull/2" },
      { kind: "text", at: 33, text: ". See " },
      { kind: "issue", at: 39, id: "zm-c5y6c.15" },
      { kind: "text", at: 50, text: "." },
    ]);
  });
});

describe("messageParts media", () => {
  it("tags playable and page links and leaves others untouched", () => {
    const parts = messageParts(
      "v https://x.test/a.mp4 p https://x.test/d.html g https://x.test/y",
      [],
    );
    expect(parts.flatMap((part) => (part.kind === "url" ? [part.media ?? null] : []))).toEqual([
      { kind: "video", src: "https://x.test/a.mp4", page: "https://x.test/a.mp4", open: "inline" },
      { kind: "html", src: "https://x.test/d.html", page: "https://x.test/d.html", open: "inline" },
      null,
    ]);
  });
});

describe("replyRoute", () => {
  it("answers everyone mail to everyone and direct mail to its sender only", () => {
    expect(
      [
        mail("a", at(4, 9)),
        mail("b", at(4, 9), { to: "human:ivo" }),
        mail("c", at(4, 9), { from: "dev-05/aa", to: "human:ivo" }),
        mail("d", at(4, 9), { from: "human:ivo", to: "human:bea" }),
        // Mail to several people: zm's reply reaches every other member, yours included.
        mail("e", at(4, 9), { to: "human:ivo", members: GROUP }),
        mail("f", at(4, 9), { from: "human:ivo", to: "human:bea", members: GROUP }),
      ].map((entry) => replyRoute(entry, "human:ivo")),
    ).toEqual(["everyone", "sender", "sender", null, "everyone", "everyone"]);
    // A group's reply is zm's reply, so it needs the reply scope.
    expect(
      [
        mail("a", at(4, 9)),
        mail("e", at(4, 9), { to: "human:ivo", members: GROUP }),
        mail("d", at(4, 9), { from: "human:ivo", to: "human:bea" }),
      ].map((entry) => replyScope(entry, "human:ivo")),
    ).toEqual(["everyone", "sender", null]);
  });
});

describe("recipientChoices", () => {
  it("lists teammates holding what was typed, then the typed name unless it is one of them", () => {
    const people = ["human:bea", "human:cyd-gh"];
    expect(
      ["", "@g", "Bea", "human:bea", "ana", "no one", "Vida"].map((query) =>
        recipientChoices(people, query),
      ),
    ).toEqual([
      people,
      ["human:cyd-gh", "human:g"],
      ["human:bea"],
      ["human:bea"],
      ["human:ana"],
      [],
      // zm keeps addresses lower case: one chip, the same chat key as zm's members.
      ["human:vida"],
    ]);
  });
});

describe("takeRecipients", () => {
  it("turns each name before a comma into a chip once, pasted or typed", () => {
    const people = ["human:bea", "human:vida"];
    expect([
      takeRecipients(people, [], "bea, Vida"),
      takeRecipients(people, [], "bea, vida,"),
      takeRecipients(people, ["human:bea"], "be,"),
      takeRecipients(people, [], "vi"),
    ]).toEqual([
      { picked: ["human:bea"], query: "Vida" },
      { picked: ["human:bea", "human:vida"], query: "" },
      { picked: ["human:bea"], query: "" },
      { picked: [], query: "vi" },
    ]);
  });
});

describe("sendRefusal", () => {
  it("names an unknown teammate and otherwise passes on zm's own words", () => {
    expect(
      [
        'zm --project=harbor exited 1: zm: no human "human:cyd-account"',
        "zm --project=harbor exited 1: zm: you may not write here",
        "zm --project=harbor did not answer within 15s.",
        'zm --project=harbor exited 1: zm: bad human name in "human:bea,human:vida"',
      ].map(sendRefusal),
    ).toEqual([
      "Not sent: zm doesn't know cyd-account as a person on this project.",
      "Not sent: you may not write here",
      "Not sent: zm --project=harbor did not answer within 15s.",
      "This Mac's zm can't message several people yet; it updates itself soon.",
    ]);
  });
});

describe("composeTarget", () => {
  it("posts to the room's project, threads replies into the parent's, answers direct mail alone", () => {
    const projects = [
      { id: "p-zm", slug: "zm" },
      { id: "p-oc", slug: "harbor" },
    ];
    const send = (replyTo: ZmTeamMail | null, room = "all", picked: string | null = null) =>
      composeTarget({ body: "ok", replyTo, me: "human:ivo", room, projects, picked });
    expect([
      send(null),
      send(null, "all", "harbor"),
      send(null, "p-oc"),
      send(null, channelId("p-oc", "general")),
      send(mail("a", at(4, 9), { project: "p-oc" })),
      send(mail("b", at(4, 9), { to: "human:ivo" })),
      send(mail("c", at(4, 9), { from: "human:ivo", to: "human:bea" })),
      composeTarget({
        body: "ok",
        replyTo: null,
        me: "human:ivo",
        room: "human:bea",
        projects,
        picked: "harbor",
        to: "human:bea",
      }),
      composeTarget({
        body: "",
        replyTo: null,
        me: undefined,
        room: "all",
        projects,
        picked: null,
      }),
      send(mail("g", at(4, 9), { to: "human:ivo", members: GROUP, project: "p-oc" })),
      send(mail("h", at(4, 9), { from: "human:ivo", to: "human:bea", members: GROUP })),
      composeTarget({
        body: "ok",
        replyTo: null,
        me: "human:ivo",
        room: GROUP_ID,
        projects,
        picked: "harbor",
        to: ["human:bea", "human:vida"],
      }),
    ]).toEqual([
      { kind: "post", input: { project: "zm", body: "ok" } },
      { kind: "post", input: { project: "harbor", body: "ok" } },
      { kind: "post", input: { project: "harbor", body: "ok" } },
      { kind: "post", input: { project: "harbor", body: "ok" } },
      { kind: "post", input: { project: "harbor", body: "ok", replyTo: "a" } },
      { kind: "reply", input: { id: "b", body: "ok" } },
      null,
      { kind: "post", input: { project: "harbor", body: "ok", to: "human:bea" } },
      null,
      { kind: "reply", input: { id: "g", body: "ok" } },
      { kind: "reply", input: { id: "h", body: "ok" } },
      {
        kind: "post",
        input: { project: "harbor", body: "ok", to: ["human:bea", "human:vida"] },
      },
    ]);
  });
});

describe("conversations", () => {
  it("pins Updates and every project, then chats you wrote in, the latest first; the rest wait in Requests", () => {
    const me = "human:ivo";
    const report = { from: "dev-05/aa", to: "owners", kind: "report", project: "p-zm" };
    const list = conversations(
      [
        mail("o1", at(4, 9), { project: "p-oc" }),
        mail("d1", at(4, 8), { from: me, to: "human:bea", project: "p-zm" }),
        mail("d2", at(4, 10), { to: me, project: "p-oc" }),
        mail("i1", at(4, 7), { from: "human:cyd", to: me, project: "p-zm" }),
        mail("v1", at(4, 12), { from: "human:vida", to: me, project: "p-zm" }),
        mail("n1", at(4, 11), { from: "dev-05/aa", to: me, kind: "nudge", project: "p-zm" }),
        // A group you never wrote in is still yours, not a request.
        mail("g1", at(4, 13), { from: "human:vida", to: me, members: GROUP, project: "p-oc" }),
      ],
      {
        me,
        projects: [
          { id: "p-zm", slug: "zm" },
          { id: "p-oc", slug: "harbor" },
        ],
        marks: { "human:bea": at(4, 9), "human:vida": at(4, 6), updates: at(4, 8) },
        updates: [
          mail("r2", at(4, 9), report),
          mail("r2-mine", at(4, 13), { from: me, to: "dev-05/aa", reply_to: "r2" }),
          mail("r1", at(4, 7), report),
          // zm's own notice, and a reply under it, stay out of the feed and its row's preview.
          mail("zm1", at(4, 14), { ...report, from: "machine:dev-05" }),
          mail("zm1-mine", at(4, 15), { from: me, to: "machine:dev-05", reply_to: "zm1" }),
          // My reply to a notice that fell out of the window is still zm's, not a feed card.
          mail("zm0-mine", at(4, 16), { from: me, to: "machine:dev-05", reply_to: "zm0" }),
        ],
      },
    );
    const ids = (items: readonly Conversation[]) =>
      items.map((item) => [item.id, item.mail.map((entry) => entry.id).join(","), item.unread]);
    expect(ids([list.updates])).toEqual([["updates", "r2-mine,r2,r1", 1]]);
    expect(list.updates.cards.map((card) => card.report.id)).toEqual(["r2", "r1"]);
    expect(
      list.updates.notices.map((card) => [card.report.id, card.replies.map((entry) => entry.id)]),
    ).toEqual([
      ["zm0-mine", []],
      ["zm1", ["zm1-mine"]],
    ]);
    expect(ids(list.projects)).toEqual([
      ["p-zm", "n1", 0],
      ["p-oc", "o1", 0],
    ]);
    expect(ids(list.people)).toEqual([
      [GROUP_ID, "g1", 0],
      ["human:bea", "d2,d1", 1],
    ]);
    expect(list.people.map((chat) => chat.title)).toEqual(["bea, vida", "bea"]);
    expect(ids(list.requests)).toEqual([
      ["human:vida", "v1", 1],
      ["human:cyd", "i1", 0],
    ]);
    // Updates are silent and Requests wait: only the chat with Bea counts.
    expect(badgeCount(list)).toBe(1);
  });

  it("clears unread that another device's mark covers, once marks are merged", () => {
    const me = "human:ivo";
    const room = [
      mail("d1", at(4, 8), { from: me, to: "human:bea", project: "p-zm" }),
      mail("d2", at(4, 10), { to: me, project: "p-zm" }),
    ];
    const options = { me, projects: [{ id: "p-zm", slug: "zm" }], updates: [] };
    const local = { "human:bea": at(4, 9) };
    expect(badgeCount(conversations(room, { ...options, marks: local }))).toBe(1);
    const merged = mergeMarks(local, { "human:bea": ms(at(4, 10)) });
    expect(badgeCount(conversations(room, { ...options, marks: merged }))).toBe(0);
  });
});

describe("channelList", () => {
  it("splits each project into #agents and #general, merges every #agents into All updates, and keeps old marks", () => {
    const me = "human:ivo";
    const projects = [
      { id: "p-zm", slug: "zm" },
      { id: "p-oc", slug: "harbor" },
    ];
    const report = { from: "dev-05/aa", to: "owners", kind: "report", project: "p-zm" };
    const list = channelList(
      [
        mail("g1", at(4, 9), { project: "p-zm" }),
        mail("g2", at(4, 11), { from: "human:cyd", project: "p-zm" }),
        mail("n1", at(4, 10), { from: "dev-05/aa", to: me, kind: "nudge", project: "p-zm" }),
        mail("o1", at(4, 9), { project: "p-oc" }),
        mail("d1", at(4, 8), { from: me, to: "human:bea", project: "p-zm" }),
      ],
      {
        me,
        projects,
        // #general starts from its project room's mark, #agents from All updates'.
        marks: { "p-zm": at(4, 10), [channelId("p-oc", "general")]: at(4, 9), updates: at(4, 8) },
        updates: [
          mail("r1", at(4, 7), report),
          mail("r2", at(4, 9), report),
          // Sent to you alone: All updates only.
          mail("r3", at(4, 12), { ...report, to: me, project: "p-oc" }),
          mail("zm1", at(4, 13), { ...report, from: "machine:dev-05" }),
          // My post in #agents, and an agent's answer under it.
          mail("post", at(4, 14), { from: me, to: "all", kind: "announce", project: "p-zm" }),
          mail("answer", at(4, 15), {
            from: "dev-05/aa",
            to: me,
            reply_to: "post",
            project: "p-zm",
          }),
        ],
      },
    );
    const cards = (updates: { cards: readonly { report: ZmTeamMail }[] }) =>
      updates.cards.map((card) => card.report.id);
    expect([list.updates.unread, cards(list.updates)]).toEqual([
      4,
      ["post", "r3", "n1", "r2", "r1"],
    ]);
    expect(list.updates.notices.map((card) => card.report.id)).toEqual(["zm1"]);
    expect(
      list.projects.map((project) => [
        project.title,
        project.agents.id,
        cards(project.agents),
        project.agents.unread,
        project.general.id,
        project.general.mail.map((entry) => entry.id),
        project.general.unread,
      ]),
    ).toEqual([
      ["zm", "ch:p-zm/agents", ["post", "n1", "r2", "r1"], 3, "ch:p-zm/general", ["g2", "g1"], 1],
      ["harbor", "ch:p-oc/agents", [], 0, "ch:p-oc/general", ["o1"], 0],
    ]);
    expect(list.people.map((chat) => chat.id)).toEqual(["human:bea"]);
    // #agents is silent: #general's and the chats' unread make the badge.
    expect(channelBadgeCount(list)).toBe(1);
    const general = findChannel(list, channelId("p-oc", "general"));
    expect(general === undefined ? undefined : markProject(general, projects)).toBe("harbor");
    // The timeline's "new" divider starts where the row's count does, and reading #general also
    // marks the project room that phones still read.
    expect(
      [channelId("p-zm", "general"), channelId("p-zm", "agents")].map((id) =>
        channelSince({ "p-zm": at(4, 10), updates: at(4, 8) }, id),
      ),
    ).toEqual([ms(at(4, 10)), ms(at(4, 8))]);
    expect([
      markConvs(channelId("p-zm", "general")),
      markConvs(channelId("p-zm", "agents")),
    ]).toEqual([[channelId("p-zm", "general"), "p-zm"], [channelId("p-zm", "agents")]]);
  });
});

describe("marksAheadOf", () => {
  const me = "human:ivo";
  // Over zm's 200-byte key cap in bytes, though not in characters.
  const longName = `human:${"é".repeat(100)}`;
  const projects = [
    { id: "p-zm", slug: "zm" },
    { id: "p-oc", slug: "harbor" },
  ];
  const list = conversations(
    [
      mail("d1", at(4, 8), { from: me, to: "human:bea", project: "p-oc" }),
      mail("d2", at(4, 10), { to: me, project: "p-zm" }),
      mail("o1", at(4, 9), { project: "p-oc" }),
      mail("d3", at(4, 10), { from: me, to: longName, project: "p-zm" }),
    ],
    { me, projects, marks: {}, updates: [] },
  );

  it("sends per project what local marks have over zm's: a room under its own, a chat under its newest mail's", () => {
    expect(
      marksAheadOf(
        {
          "p-oc": at(4, 9),
          "p-zm": at(4, 9),
          "human:bea": at(4, 10),
          [channelId("p-oc", "general")]: at(4, 11),
          [channelId("p-gone", "general")]: at(4, 11),
          // Behind or level with zm's, no project to go to, the old All room's, and no room at all.
          "human:vida": at(4, 10),
          all: at(4, 12),
          "": at(4, 12),
          "p-gone": at(4, 12),
          [longName]: at(4, 12),
        },
        { "p-zm": ms(at(4, 9)) },
        list,
        projects,
      ),
    ).toEqual([
      {
        project: "harbor",
        marks: [
          { conv: "p-oc", upto_ms: ms(at(4, 9)) },
          { conv: channelId("p-oc", "general"), upto_ms: ms(at(4, 11)) },
        ],
      },
      { project: "zm", marks: [{ conv: "human:bea", upto_ms: ms(at(4, 10)) }] },
    ]);
  });

  it("splits a project's marks into requests of 100", () => {
    const many = Array.from({ length: 101 }, (_, index) => `human:p${index}`);
    const chats = conversations(
      many.map((who, index) => mail(`m${index}`, at(4, 8), { from: me, to: who, project: "p-zm" })),
      { me, projects, marks: {}, updates: [] },
    );
    const batches = marksAheadOf(
      Object.fromEntries(many.map((who) => [who, at(4, 9)])),
      {},
      chats,
      projects,
    );
    expect(batches.map((batch) => [batch.project, batch.marks.length])).toEqual([
      ["zm", 100],
      ["zm", 1],
    ]);
  });
});

describe("updateCards", () => {
  it("puts replies under the topmost report in their chain; one report to several projects or people is one card", () => {
    const report = { from: "dev-05/aa", kind: "report" };
    const cards = updateCards([
      mail("agent-again", at(4, 12), { ...report, reply_to: "mine" }),
      mail("mine", at(4, 11), { reply_to: "r1" }),
      mail("r2", at(4, 10), { ...report, project: "p-oc" }),
      mail("bea", at(4, 9), { reply_to: "r1" }),
      // The report answers a note that is not loaded; replies still find it.
      mail("r1", at(4, 8), { ...report, reply_to: "my-note", thread: "my-note" }),
      mail("digest-zm", at(4, 6), { ...report, body: "digest", project: "p-zm" }),
      mail("digest-oc", at(4, 6), { ...report, body: "digest", project: "p-oc" }),
      mail("digest-oc-reply", at(4, 7), { reply_to: "digest-oc" }),
      // The same job's copy addressed to me alone in another project is the same update.
      mail("digest-me", at(4, 6), {
        ...report,
        body: "digest",
        project: "p-pool",
        to: "human:ivo",
        recipient: "human:ivo",
      }),
      // A private copy sent first still gives way to the owners copy.
      mail("note-me", at(4, 4), {
        ...report,
        body: "note",
        to: "human:ivo",
        recipient: "human:ivo",
      }),
      mail("note-zm", at(4, 4), { ...report, body: "note", project: "p-zm" }),
      // Two separate reports to the same place are two cards, even with the same text.
      mail("done-1", at(4, 1), { ...report, body: "done", to: "human:ivo" }),
      mail("done-2", at(4, 2), { ...report, body: "done", to: "human:ivo" }),
      // Its report fell outside what the server sent: it reads as its own card.
      mail("orphan", at(4, 5), { reply_to: "gone" }),
    ]);
    expect(
      cards.map((card) => [
        card.report.id,
        card.replies.map((entry) => entry.id).join(","),
        card.projects.join(","),
      ]),
    ).toEqual([
      ["r2", "", "p-oc"],
      ["r1", "bea,mine,agent-again", ""],
      ["digest-zm", "digest-oc-reply", "p-zm,p-oc,p-pool"],
      ["orphan", "", ""],
      ["note-zm", "", "p-zm"],
      ["done-2", "", ""],
      ["done-1", "", ""],
    ]);
  });

  it("answers under a person's post the newest reply from someone else, else its author when that is not you", () => {
    const me = "human:ivo";
    const post = (from: string, ...replies: ZmTeamMail[]) => ({
      report: mail("p", at(4, 9), { from, to: "all", kind: "announce" }),
      replies,
      projects: [],
    });
    const report = mail("r", at(4, 9), { from: "dev-05/aa", kind: "report" });
    expect(
      [
        { report, replies: [mail("x", at(4, 10), { from: me, to: "dev-05/aa" })], projects: [] },
        post(me),
        post(
          me,
          mail("a1", at(4, 10), { from: "dev-05/aa", to: me }),
          mail("a2", at(4, 11), { from: "dev-05/bb", to: me }),
          mail("mine", at(4, 12), { from: me, to: "dev-05/bb", reply_to: "a2" }),
        ),
        post("human:bea"),
      ].map((card) => replyTarget(card, me)?.id),
    ).toEqual(["r", undefined, "a2", "p"]);
    expect(replyTarget(post("human:bea"), undefined)).toBeUndefined();
  });
});

describe("noticeLines", () => {
  it("shows zm's notices one line each, folding those about one work item into the newest", () => {
    const zm = { from: "machine:dev-05", kind: "report", to: "human:ivo" };
    const lines = noticeLines(
      updateCards([
        mail("step-2", at(4, 12), { ...zm, ref: "bd:zm-1", project: "p-zm" }),
        mail("failed", at(4, 11), { ...zm, project: "p-oc" }),
        mail("step-1", at(4, 10), { ...zm, ref: "bd:zm-1", project: "p-oc" }),
        mail("other", at(4, 9), { ...zm, ref: "bd:zm-2" }),
      ]),
    );
    expect(lines.map((line) => [line.mail.id, line.earlier, line.projects.join(",")])).toEqual([
      ["step-2", 1, "p-zm,p-oc"],
      ["failed", 0, "p-oc"],
      ["other", 0, ""],
    ]);
  });
});

describe("readableIds", () => {
  const me = "human:ivo";
  const toMe = { to: me, recipient: me, for_you: "know" };
  it.each<[string, Partial<ZmTeamMail>, boolean]>([
    ["a teammate's unread note to you", toMe, true],
    ["one you already read", { ...toMe, acked_at: at(4, 9), acked_by: me }, false],
    ["mail to everyone", { to: "owners", recipient: "owners" }, false],
    ["your own note", { ...toMe, from: me, to: "human:bea", recipient: "human:bea" }, false],
    ["an agent's nudge", { ...toMe, from: "zm-box/lane", kind: "nudge" }, false],
    ["a person's nudge", { ...toMe, kind: "nudge" }, false],
    ["mail zm does not hold as yours to read", { to: me, recipient: me }, false],
    ["a note to someone else", { ...toMe, to: "human:vida", recipient: "human:vida" }, false],
    ["your copy of a teammate's mail to several", { ...toMe, members: GROUP, batch: "b" }, true],
  ])("%s: %j", (_name, extra, readable) => {
    expect(readableIds([mail("m", at(4, 9), extra)], me)).toEqual(readable ? ["m"] : []);
  });

  it("reads nothing before zm says who you are", () => {
    expect(readableIds([mail("m", at(4, 9), toMe)], undefined)).toEqual([]);
  });
});

describe("readMarker", () => {
  it("sends each read once, and a failed one again on the next look", async () => {
    const mark = readMarker();
    const sent: string[] = [];
    const answers = new Map<string, boolean | Error>([
      ["b", false],
      ["c", new Error("socket closed")],
    ]);
    const send = (id: string) => {
      sent.push(id);
      const answer = answers.get(id) ?? true;
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    };
    mark(["a", "b", "c"], send);
    await Promise.resolve();
    answers.clear();
    mark(["a", "b", "c"], send);
    await Promise.resolve();
    mark(["a", "b", "c", "d"], send);
    expect(sent).toEqual(["a", "b", "c", "b", "c", "d"]);
  });
});

describe("receipt", () => {
  const me = "human:ivo";
  const sent = (id: string, created: string, extra: Partial<ZmTeamMail> = {}) =>
    mail(id, created, { from: me, to: "human:bea", recipient: "human:bea", ...extra });

  it("shows on your newest message to the teammate: read once they took it, else sent", () => {
    const read = { acked_at: at(4, 10), acked_by: "human:bea" };
    expect(receipt([sent("a", at(4, 9)), mail("b", at(4, 9, 30), { to: me })], me)).toEqual({
      id: "a",
      readAt: undefined,
    });
    expect(receipt([sent("a", at(4, 9), read), sent("b", at(4, 9, 5))], me)).toEqual({
      id: "b",
      readAt: undefined,
    });
    expect(receipt([sent("b", at(4, 9, 5), read), sent("a", at(4, 9))], me)).toEqual({
      id: "b",
      readAt: at(4, 10),
    });
  });

  it("is not read when someone other than the recipient settled it", () => {
    expect(
      receipt([sent("a", at(4, 9), { acked_at: at(4, 10), acked_by: "human:ivo" })], me),
    ).toEqual({ id: "a", readAt: undefined });
  });

  it("in a group, says who read their copy", () => {
    const now = new Date(2026, 10, 4, 12);
    const group = (read_by: NonNullable<ZmTeamMail["read_by"]>) =>
      receipt([sent("a", at(4, 9), { members: GROUP, batch: "a", read_by })], me);
    const nobody = group([]);
    const one = group([{ who: "human:bea", at: at(4, 10) }]);
    const both = group([
      { who: "human:bea", at: at(4, 10) },
      { who: "human:vida", at: at(4, 11) },
    ]);
    expect([nobody, one, both].map((status) => status && receiptText(status, now))).toEqual([
      "Sent",
      "Read by bea",
      "Read by 2",
    ]);
    expect(both).toEqual({ id: "a", readAt: at(4, 11), readBy: ["human:bea", "human:vida"] });
  });

  it("is absent in a project room and before you wrote", () => {
    expect(receipt([sent("a", at(4, 9), { to: "owners", recipient: "owners" })], me)).toBeNull();
    expect(receipt([mail("b", at(4, 9), { to: me, recipient: me })], me)).toBeNull();
  });
});

describe("chatWith", () => {
  it("opens the one teammate's chat, else the group of everyone named and you", () => {
    const me = "human:ivo";
    expect([
      chatWith(["human:bea"], me),
      chatWith(["human:vida", "human:bea", "human:bea", me], me),
      chatWith(["human:bea", "human:vida"], undefined),
      chatWith([], me),
    ]).toEqual(["human:bea", GROUP_ID, null, null]);
  });
});

describe("memberChange", () => {
  const me = "human:ivo";
  const projects = [{ id: "p-zm", slug: "zm" }];
  const change = (room: readonly ZmTeamMail[]) => {
    const list = conversations(room, { me, projects, marks: {} });
    // The newest group: the one under test.
    const group = list.people.find((chat) => chat.id.startsWith("group:"));
    const found = group === undefined ? null : memberChange(list, group, me);
    return found === null ? null : memberChangeText(found, me);
  };
  const four = [...GROUP, "human:cyd"].sort();
  const withBea = mail("c1", at(4, 8), { from: me, to: "human:bea", project: "p-zm" });
  const trio = mail("t1", at(4, 9), { from: me, to: "human:bea", members: GROUP, batch: "t1" });

  it.each<[string, readonly ZmTeamMail[], string | null]>([
    [
      "you added someone to a chat",
      [withBea, trio],
      "You added vida. Earlier messages stay in bea.",
    ],
    [
      "the largest smaller chat is the one it grew from",
      [
        withBea,
        trio,
        mail("q1", at(4, 10), { from: me, to: "human:bea", members: four, batch: "q1" }),
      ],
      "You added cyd. Earlier messages stay in bea, vida.",
    ],
    [
      "another member's start: who added whom is not knowable",
      [withBea, mail("t2", at(4, 9), { to: me, members: GROUP })],
      "Earlier messages stay in bea.",
    ],
    ["a group with no smaller chat", [trio], null],
    [
      "a chat that began after the group is not where it came from",
      [mail("c2", at(4, 10), { from: me, to: "human:bea", project: "p-zm" }), trio],
      null,
    ],
    [
      "a room at the server's cap may have lost its start",
      [
        withBea,
        ...Array.from({ length: 150 }, (_, index) =>
          mail(`t${index}`, at(4, 9, index % 60), { from: me, to: "human:bea", members: GROUP }),
        ),
      ],
      null,
    ],
  ])("%s", (_name, room, text) => {
    expect(change(room)).toEqual(text);
  });
});

describe("runLabel", () => {
  it("names the sender only where the room needs it", () => {
    const me = "human:ivo";
    const label = (entry: ZmTeamMail, mine: boolean, oneToOne = false) =>
      runLabel(entry, { mine, me, oneToOne });
    expect([
      label(mail("a", at(4, 9)), false),
      label(mail("b", at(4, 9), { to: me }), false),
      label(mail("c", at(4, 9), { from: me, to: "human:bea" }), true),
      label(mail("d", at(4, 9), { to: me }), false, true),
      label(mail("e", at(4, 9), { to: me, members: GROUP }), false),
      label(mail("f", at(4, 9), { from: me, to: "human:bea", members: GROUP }), true),
    ]).toEqual(["bea", "bea to you", "To bea", null, "bea", null]);
  });
});

const ms = (iso: string) => Date.parse(iso);

describe("seenSince", () => {
  it("takes the later of the room's mark and the All room's", () => {
    expect(seenSince({ zm: at(4, 9), all: at(4, 10) }, "zm")).toBe(ms(at(4, 10)));
    expect(seenSince({ zm: at(4, 11), all: at(4, 10) }, "zm")).toBe(ms(at(4, 11)));
    expect(seenSince({ zm: ms(at(4, 11)), all: at(4, 10) }, "zm")).toBe(ms(at(4, 11)));
    expect(seenSince({}, "zm")).toBeUndefined();
  });

  // zm trims trailing zeros from a time: `.12Z` is later than `.123Z` as text and earlier as a time.
  it("compares times, not text, when zm trims trailing zeros", () => {
    expect(
      seenSince({ zm: "2026-11-04T09:00:00.12Z", all: "2026-11-04T09:00:00.123Z" }, "zm"),
    ).toBe(ms("2026-11-04T09:00:00.123Z"));
    expect(seenSince({ zm: "2026-11-04T09:00:00Z", all: "2026-11-04T09:00:00.5Z" }, "zm")).toBe(
      ms("2026-11-04T09:00:00.5Z"),
    );
    expect(seenSince({ zm: "not a time" }, "zm")).toBeUndefined();
  });

  it("counts a mail later in the same second as unread and an earlier one as seen", () => {
    const unread = (since: string, created: string) =>
      conversations([mail("m", created, { project: "p-zm" })], {
        me: "human:ivo",
        projects: [{ id: "p-zm", slug: "zm" }],
        marks: { "p-zm": since },
        updates: [],
      }).projects[0]?.unread;
    expect(unread("2026-11-04T09:00:00.123Z", "2026-11-04T09:00:00.12Z")).toBe(0);
    expect(unread("2026-11-04T09:00:00.12Z", "2026-11-04T09:00:00.123Z")).toBe(1);
    expect(unread("2026-11-04T09:00:00.5Z", "2026-11-04T09:00:00Z")).toBe(0);
    expect(unread("2026-11-04T09:00:00Z", "2026-11-04T09:00:00.5Z")).toBe(1);
  });
});

describe("mergeMarks", () => {
  it("keeps the later time per conversation, whether a mark is milliseconds or a stored time", () => {
    expect(
      mergeMarks(
        { zm: 1_000, bea: 5_000, all: "2026-11-04T09:00:00.12Z" },
        { zm: 2_000, bea: "1970-01-01T00:00:03Z", other: 7, all: "2026-11-04T09:00:00.123Z" },
      ),
    ).toEqual({ zm: 2_000, bea: 5_000, other: 7, all: ms("2026-11-04T09:00:00.123Z") });
    expect(mergeMarks({}, { x: "garbage" })).toEqual({});
  });
});

describe("dayLabel", () => {
  it("says today and yesterday, then a date", () => {
    const now = new Date(2026, 10, 4, 12);
    expect([dayLabel(at(4, 1), now), dayLabel(at(3, 23), now)]).toEqual(["Today", "Yesterday"]);
    expect(dayLabel(at(20, 10).replace("2026", "2025"), now)).toMatch(/2025/);
  });
});

it("names people, everyone and agents by their machine", () => {
  expect(
    ["human:bea", "owners", "machine:dev-05", "ivos-macbook-pro/ab419b4d"].map(speaker),
  ).toEqual(["bea", "Everyone", "dev-05", "ivos-macbook-pro"]);
});

describe("created channels", () => {
  const me = "human:ivo";
  const projects = [{ id: "p-zm", slug: "zm" }];
  const post = { to: "channel:support", project: "p-zm" };
  const channels = [
    {
      project: "zm",
      name: "support",
      purpose: "Customer mail",
      mail: [
        mail("p1", at(4, 9), { ...post, from: "human:cust" }),
        mail("r1", at(4, 10), { ...post, from: "human:bea", reply_to: "p1" }),
        mail("r2", at(4, 12), { ...post, from: "human:ivo", reply_to: "r1" }),
        mail("p2", at(4, 11), { ...post, from: "human:cust" }),
      ],
    },
    { project: "zm", name: "old", archived: "2026-11-01T00:00:00Z", mail: [] },
    // A project this install has not joined is not listed.
    { project: "gone", name: "lost", mail: [mail("x", at(4, 9))] },
  ];
  const list = channelList([], {
    me,
    projects,
    marks: { "ch:p-zm/support": at(4, 8) },
    updates: [],
    channels,
  });

  it("lists them under their project after #agents and #general, archived last", () => {
    expect(list.projects[0]?.created.map((channel) => [channel.id, channel.title])).toEqual([
      ["ch:p-zm/support", "#support"],
      ["ch:p-zm/old", "#old"],
    ]);
    expect(list.projects[0]?.created.map((channel) => channel.archived)).toEqual([false, true]);
  });

  it("shows a post and its replies as one thread, the newest activity first", () => {
    const threads = findChannel(list, "ch:p-zm/support");
    expect(threads !== undefined && "threads" in threads ? threads.threads : []).toEqual([
      expect.objectContaining({
        post: expect.objectContaining({ id: "p1" }),
        replies: [expect.objectContaining({ id: "r1" }), expect.objectContaining({ id: "r2" })],
      }),
      expect.objectContaining({ post: expect.objectContaining({ id: "p2" }), replies: [] }),
    ]);
  });

  it("counts unread from the channel's own mark (a first visit has none) and the badge", () => {
    expect(findChannel(list, "ch:p-zm/support")?.unread).toBe(3);
    expect(channelBadgeCount(list)).toBe(3);
    const seen = channelList([], {
      me,
      projects,
      marks: { "ch:p-zm/support": at(4, 11) },
      updates: [],
      channels,
    });
    expect(findChannel(seen, "ch:p-zm/support")?.unread).toBe(0);
  });

  it("shows nothing unread on a first visit with no mark, like #general", () => {
    const first = channelList([mail("g", at(4, 9), { from: "human:bea", project: "p-zm" })], {
      me,
      projects,
      marks: {},
      updates: [],
      channels,
    });
    expect(findChannel(first, "ch:p-zm/support")?.unread).toBe(0);
    expect(findChannel(first, "ch:p-zm/general")?.unread).toBe(0);
  });

  it("keeps a reply whose post fell out of the window as its own thread", () => {
    expect(
      channelThreads([mail("late", at(4, 9), { reply_to: "gone" })]).map((t) => t.post.id),
    ).toEqual(["late"]);
  });
});
