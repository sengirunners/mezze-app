// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/process-env-in-effect -- fake zm and bd executables, found through $ZM_BIN and $BD_BIN.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { cswapAccounts } from "./cswap.ts";
import { type CswapAutoTarget, readCswapAutoSwitch, setCswapAutoSwitch } from "./cswapAuto.ts";
import { ZM_WS_METHODS } from "./rpc.ts";
import * as Schema from "effect/Schema";

import {
  BdIssueList,
  CswapRawList,
  ZmError,
  ZmInflightOutput,
  ZmSessionList,
  ZmSessionStopInput,
  type ZmDecision,
  type ZmMail,
} from "./schema.ts";
import {
  fileLane,
  isDecisionMail,
  isTeamMail,
  teamPeople,
  channelScan,
  makeCreatedChannels,
  teamPostArgs,
  pushRoom,
  teamRoom,
  teamUpdates,
  issueEditCommands,
  judgeTurns,
  makeTurnJudgements,
  makeZmWsHandlers,
  mergeThemes,
  runZm,
  runZmJson,
  trimDecision,
} from "./server.ts";

const fixture = NodePath.join(import.meta.dirname, "fixtures", "zm-ls.json");
const cswapFixture = NodePath.join(import.meta.dirname, "fixtures", "cswap-list.json");

const fakeZm = (script: string) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-client-"));
  const bin = NodePath.join(dir, "zm");
  NodeFS.writeFileSync(bin, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return bin;
};

describe("runZmJson", () => {
  it.live("decodes zm ls --json, ignoring fields T3 does not read", () =>
    Effect.gen(function* () {
      const list = yield* runZmJson(["ls", "--json"], ZmSessionList, fakeZm(`cat '${fixture}'`));
      assert.strictEqual(list.sessions.length, 3);
      const child = list.sessions.find((session) => session.parent !== undefined);
      assert.deepStrictEqual(
        {
          address: child?.address,
          agent: child?.agent,
          managed: child?.managed,
          model: child?.model,
        },
        {
          address: "dev-mac/c9021c30",
          agent: "claude",
          managed: false,
          model: "claude-opus-5-5",
        },
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("reads bd's JSON past the notice it prints first", () =>
    Effect.gen(function* () {
      const issues = yield* runZmJson(
        ["ready", "--json"],
        BdIssueList,
        fakeZm(
          `echo 'Showing 1 of 2101 ready issues.'; echo '[{"id":"x-1","title":"T","status":"open"}]'`,
        ),
      );
      assert.deepStrictEqual(issues, [{ id: "x-1", title: "T", status: "open" }]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("reads cswap list --json down to the accounts the switcher shows", () =>
    Effect.gen(function* () {
      const raw = yield* runZmJson(
        ["list", "--json"],
        CswapRawList,
        fakeZm(`cat '${cswapFixture}'`),
      );
      assert.deepStrictEqual(cswapAccounts(raw).accounts, [
        {
          number: 1,
          email: "work@example.com",
          alias: "work",
          active: false,
          disabled: false,
          usageStatus: "ok",
          fiveHour: { pct: 0 },
          sevenDay: { pct: 98, resetsAt: "2026-11-06T13:59:59.591683+00:00" },
        },
        {
          number: 2,
          email: "personal@example.com",
          active: true,
          disabled: true,
          usageStatus: "relogin_required",
        },
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "turns cswap auto on and off through launchd, disabling the job so a login keeps it off",
    () =>
      Effect.gen(function* () {
        const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cswap-auto-"));
        const plist = NodePath.join(dir, "com.example.cswap-auto.plist");
        const calls: string[] = [];
        let loaded = true;
        let unloads = true;
        let printFailure: string | null = null;
        const target = (platform: NodeJS.Platform = "darwin"): CswapAutoTarget => ({
          platform,
          plist,
          uid: 501,
          launchctl: (args) => {
            calls.push(args.join(" "));
            if (args[0] === "print" && printFailure !== null) {
              return Effect.fail(new ZmError({ reason: "command_failed", message: printFailure }));
            }
            if (args[0] === "print" && !loaded) {
              return Effect.fail(
                new ZmError({
                  reason: "command_failed",
                  message: 'launchctl print exited 113: Could not find service "x"',
                }),
              );
            }
            if (args[0] === "bootout" && unloads) loaded = false;
            if (args[0] === "bootstrap") loaded = true;
            return Effect.succeed("");
          },
        });
        const state = () => readCswapAutoSwitch(target()).pipe(Effect.map((auto) => auto.state));

        assert.strictEqual(yield* state(), "on");
        yield* setCswapAutoSwitch(target(), false);
        assert.strictEqual(yield* state(), "not_installed");
        NodeFS.writeFileSync(plist, "<plist/>");
        assert.strictEqual(yield* state(), "off");
        yield* setCswapAutoSwitch(target(), true);
        assert.strictEqual(yield* state(), "on");
        yield* setCswapAutoSwitch(target(), true);
        assert.deepStrictEqual(
          calls.filter((call) => !call.startsWith("print")),
          [
            "disable gui/501/com.example.cswap-auto",
            "bootout gui/501/com.example.cswap-auto",
            "enable gui/501/com.example.cswap-auto",
            `bootstrap gui/501 ${plist}`,
            "enable gui/501/com.example.cswap-auto",
          ],
        );

        // A launchctl that cannot answer is not "off": the read fails rather than lying.
        printFailure = "launchctl print did not answer within 15 seconds.";
        assert.strictEqual((yield* state().pipe(Effect.flip)).reason, "command_failed");
        printFailure = null;

        // A job launchd never drops fails the off switch instead of reporting success.
        unloads = false;
        const stuck = yield* setCswapAutoSwitch(target(), false).pipe(
          Effect.flip,
          Effect.forkChild,
        );
        yield* TestClock.adjust("6 seconds");
        assert.include((yield* Fiber.join(stuck)).message, "still stopping");
        unloads = true;

        calls.length = 0;
        assert.strictEqual((yield* readCswapAutoSwitch(target("linux"))).state, "unavailable");
        const refused = yield* setCswapAutoSwitch(target("linux"), true).pipe(Effect.flip);
        assert.strictEqual(refused.reason, "not_installed");
        assert.deepStrictEqual(calls, []);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("reports each failure with a reason the surface can show", () =>
    Effect.gen(function* () {
      const missing = yield* runZmJson(["ls"], ZmSessionList, "/nonexistent/zm").pipe(Effect.flip);
      const failed = yield* runZmJson(
        ["ls"],
        ZmSessionList,
        fakeZm(`echo "daemon not running" >&2; exit 3`),
      ).pipe(Effect.flip);
      const garbled = yield* runZmJson(["ls"], ZmSessionList, fakeZm(`echo '{"x":1}'`)).pipe(
        Effect.flip,
      );
      assert.deepStrictEqual(
        [missing.reason, failed.reason, garbled.reason],
        ["not_installed", "command_failed", "unexpected_output"],
      );
      assert.include(failed.message, "daemon not running");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("passes a write's text on stdin, so text that looks like a flag stays text", () =>
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-client-"));
      const record = NodePath.join(dir, "record");
      const bin = fakeZm(`printf '%s\\n' "$@" > '${record}'; cat >> '${record}'`);
      yield* runZm({ bin, args: ["reply", "01ABC", "-"], stdin: "--needs human\nsecond line" });
      assert.strictEqual(
        NodeFS.readFileSync(record, "utf8"),
        "reply\n01ABC\n-\n--needs human\nsecond line",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("runs zm as the person, not as an agent session Mezze was started from", () =>
    Effect.gen(function* () {
      const bin = fakeZm(
        `printf '%s' "\${ZM_AS:-person}:\${CLAUDE_CODE_SESSION_ID:-none}:\${CLICOLOR_FORCE:-plain}"`,
      );
      const saved = {
        as: process.env.ZM_AS,
        session: process.env.CLAUDE_CODE_SESSION_ID,
        color: process.env.CLICOLOR_FORCE,
      };
      process.env.ZM_AS = "macbook-pro-2/fa0e183c";
      process.env.CLAUDE_CODE_SESSION_ID = "fa0e183c";
      process.env.CLICOLOR_FORCE = "1";
      const out = yield* runZm({ bin, args: ["send", "owners"] }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (saved.as === undefined) delete process.env.ZM_AS;
            else process.env.ZM_AS = saved.as;
            if (saved.session === undefined) delete process.env.CLAUDE_CODE_SESSION_ID;
            else process.env.CLAUDE_CODE_SESSION_ID = saved.session;
            if (saved.color === undefined) delete process.env.CLICOLOR_FORCE;
            else process.env.CLICOLOR_FORCE = saved.color;
          }),
        ),
      );
      assert.strictEqual(out, "person:none:plain");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("trimDecision", () => {
  it("drops an ask's body when its card says the same, and clips long work bodies", () => {
    const card = { question: "Ship it?", choices: [{ key: "a", label: "Yes" }] };
    const ask = trimDecision({
      kind: "ask",
      ask: { id: "1", status: "open", created: "2026-11-04", body: "long", card },
    });
    const work = trimDecision({
      kind: "work",
      work: { id: "bd:x-1", title: "Decide", body: "y".repeat(5_000) },
    });
    assert.deepStrictEqual(ask.ask, { id: "1", status: "open", created: "2026-11-04", card });
    assert.strictEqual(work.work?.body?.length, 1_201);
  });
});

describe("issueEditCommands", () => {
  const argv = (input: Parameters<typeof issueEditCommands>[0]) =>
    issueEditCommands(input).map((run) => ({
      bin: NodePath.basename(run.bin),
      args: run.args,
      stdin: run.stdin,
    }));

  it("keeps values that look like flags as values, and sends text on stdin", () => {
    assert.deepStrictEqual(
      argv({
        action: "update",
        id: "zm-1",
        title: "--status=closed",
        priority: 0,
        addLabels: ["ui"],
        removeLabels: ["icebox"],
        description: "",
      }),
      [
        {
          bin: "bd",
          args: [
            "update",
            "zm-1",
            "--title=--status=closed",
            "--priority=0",
            "--add-label=ui",
            "--remove-label=icebox",
            "--stdin",
            "--allow-empty-description",
          ],
          stdin: "",
        },
      ],
    );
    assert.deepStrictEqual(argv({ action: "close", id: "zm-1", reason: "-f\nshipped" }), [
      { bin: "bd", args: ["close", "zm-1", "--reason-file=-"], stdin: "-f\nshipped" },
    ]);
  });

  it("releases the zm lease before reopening the issue, and runs nothing for an empty update", () => {
    assert.deepStrictEqual(argv({ action: "release", id: "zm-1" }), [
      { bin: "zm", args: ["release", "bd:zm-1"], stdin: undefined },
      { bin: "bd", args: ["update", "zm-1", "--status=open", "--assignee="], stdin: undefined },
    ]);
    assert.deepStrictEqual(argv({ action: "update", id: "zm-1" }), []);
  });
});

describe("mergeThemes", () => {
  it("sums a label across projects, most used first", () => {
    assert.deepStrictEqual(
      mergeThemes([
        [
          { label: "ui", open: 2 },
          { label: "spine", open: 5 },
        ],
        [{ label: "ui", open: 4 }],
      ]),
      [
        { label: "ui", open: 6 },
        { label: "spine", open: 5 },
      ],
    );
  });
});

describe("isTeamMail", () => {
  const mail = (from: string, to: string, extra: Partial<ZmMail> = {}) => ({
    id: "1",
    from,
    to,
    body: "hi",
    created: "2026-11-05T00:00:00Z",
    ...extra,
  });

  it("keeps people talking and agents' nudges, drops receipts, reports, asks and notices", () => {
    assert.deepStrictEqual(
      [
        isTeamMail(mail("human:bea", "human:ivo-account")),
        // Your copy of a teammate's mail to several people is a note to you like any other.
        isTeamMail(
          mail("human:bea", "human:ivo-account", {
            members: ["human:bea", "human:ivo-account", "human:vida"],
            batch: "1",
            for_you: "know",
          }),
        ),
        isTeamMail(mail("human:ivo-account", "owners", { needs: "any" })),
        isTeamMail(mail("dev-05/79513c93", "human:bea", { kind: "nudge", needs: "any" })),
        isTeamMail(mail("machine:dev-05", "owners", { kind: "nudge" })),
        // A decision receipt or a report sent under a person's identity to an agent session.
        isTeamMail(mail("human:cyd-account", "ivos-macbook-pro/ab419b4d")),
        isTeamMail(mail("dev-05/79513c93", "human:bea", { kind: "note", needs: "any" })),
        isTeamMail(mail("ivos-macbook-pro/134e74fc", "owners", { needs: "human" })),
        isTeamMail(mail("machine:dev-05", "owners", { kind: "notice" })),
        isTeamMail(mail("human:bea", "human:bea")),
        isTeamMail(mail("human:bea", "all", { kind: "announce" })),
        // Asks and their receipts go out under the owner's identity; Decisions shows them.
        isTeamMail(mail("human:ivo-account", "owners", { needs: "human" })),
        isTeamMail({ ...mail("human:bea", "owners"), body: "OWNER DECISION (bea) on 01M6" }),
        isTeamMail({
          ...mail("human:bea", "owners"),
          body: "Shared from my Decisions (human:cyd):\n\nwithdrawn by human:bea; nothing was decided",
        }),
        isTeamMail({
          ...mail("human:bea", "owners"),
          body: "Shared from my Decisions (x):\n\nlook",
        }),
        // A farm box mails as a person; its refusals and results never read as that person talking.
        isTeamMail({
          ...mail("human:cyd-account", "human:ivo-account"),
          body: "farmer dev-05: nothing runs zm-eakh.2 on this box; mail it to its owner",
        }),
        isTeamMail({
          ...mail("human:cyd-account", "owners"),
          body: "Farm result: task #1 (harbor-x) on dev-05.",
        }),
        isTeamMail({
          ...mail("human:cyd-account", "human:ivo-account"),
          body: "FARM TASK FAILED: task #2",
        }),
        isTeamMail({
          ...mail("human:cyd-account", "human:ivo-account"),
          body: "Task dev-03/43828773 finished done; process ok",
        }),
      ],
      [
        true,
        true,
        true,
        true,
        true,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        true,
        false,
        false,
        false,
        false,
      ],
    );
  });
});

describe("teamRoom", () => {
  const mail = (id: string, from: string, to: string, extra: Partial<ZmMail> = {}): ZmMail => ({
    id,
    from,
    to,
    body: id,
    created: `2026-11-05T00:00:0${id.length}Z`,
    ...extra,
  });

  it("drops answers to asks and their receipts and other people's private chats, keeps yours and everyone's", () => {
    const me = "human:ivo";
    const room = teamRoom(
      [
        [
          mail("ask", me, "owners", { needs: "human" }),
          mail("withdrew", me, "owners", { needs: "any", reply_to: "ask" }),
          mail("receipt", me, "machine:dev-05", { body: "OWNER DECISION (ivo) on x: yes" }),
          mail("refusal", "human:cyd-account", me, {
            body: "nothing runs it here",
            reply_to: "receipt",
          }),
          mail("hi", me, "owners", { needs: "any" }),
          mail("theirs", "human:bea", "human:cyd"),
          mail("mine", "human:bea", me),
        ],
      ],
      me,
    );
    assert.deepStrictEqual(
      room.map((entry) => entry.id),
      ["mine", "hi"],
    );
  });

  it("shows your send to several people once, with who read their copy; replies point at it", () => {
    const me = "human:ivo";
    const members = ["human:bea", me, "human:vida"];
    const copy = (id: string, to: string, extra: Partial<ZmMail> = {}) =>
      mail(id, me, to, { recipient: to, members, batch: "g1", ...extra });
    const room = teamRoom(
      [
        [
          copy("g1", "human:bea", { acked_by: "human:bea", acked_at: "2026-11-05T00:01:00Z" }),
          // Settled by someone other than its recipient: not a read.
          copy("g2", "human:vida", { acked_by: me, acked_at: "2026-11-05T00:02:00Z" }),
          mail("re", "human:vida", me, {
            members,
            batch: "re",
            reply_to: "g2",
            created: "2026-11-05T00:03:00Z",
          }),
        ],
        [copy("g2", "human:vida", { acked_by: me, acked_at: "2026-11-05T00:02:00Z" })],
      ],
      me,
    );
    assert.deepStrictEqual(
      room.map((entry) => [entry.id, entry.reply_to, entry.read_by]),
      [
        ["re", "g1", undefined],
        ["g1", undefined, [{ who: "human:bea", at: "2026-11-05T00:01:00Z" }]],
      ],
    );
  });

  it("Updates carry reports to owners or to me and every reply under them; the room and push keep only notes that reach me", () => {
    const me = "human:ivo";
    const at = (minute: number) => `2026-11-05T00:${minute}:00Z`;
    const shareLink = `https://capux.example/s/f1c46502-d81b-4cb5-957a-d8515590dd4e#${"ab".repeat(32)}`;
    const x = (count: number) => "x".repeat(count);
    const linkBodies = {
      "link-across": `${x(250)}\n${shareLink}\n${"y".repeat(100)}`,
      "link-ends-at-cut": `${x(299 - shareLink.length)}\n${shareLink}\n${"y".repeat(100)}`,
      "link-scheme-at-cut": `${x(297)} ${shareLink} tail`,
      "link-ends-body": `${x(250)}\n${shareLink}\n\n`,
      "link-too-long": `${x(250)}\nhttps://h.example/${"z".repeat(600)} tail`,
    };
    const report = { kind: "report", needs: "human" };
    const scans = [
      [
        // zm's reports box leaves out owners mail: the owners scan is where it shows.
        mail("owners", "dev-05/aa", "owners", { ...report, created: at(13) }),
        mail("bea-reply", "human:bea", "dev-05/aa", {
          reply_to: "owners",
          thread: "owners",
          created: at(17),
        }),
        // A box mailing as a person: its reply sits under the report, not in a person chat.
        mail("box-reply", "human:cyd", "owners", { reply_to: "owners", created: at(18) }),
        mail("other", "dev-05/cc", "human:bea", { ...report, created: at(19) }),
        // Under Bea's private report, which Updates never shows me: Bea's note stays chat.
        mail("bea-to-cc", "human:bea", "dev-05/cc", { reply_to: "other", created: at(23) }),
        mail("bea-after", "human:bea", "owners", { reply_to: "bea-to-cc", created: at(24) }),
        // A teammate's note to me or naming me still reaches me under a report Updates shows.
        mail("bea-to-me", "human:bea", me, { reply_to: "bea-reply", created: at(25) }),
        mail("bea-names-me", "human:bea", "owners", {
          reply_to: "box-reply",
          body: "@ivo see this",
          created: at(26),
        }),
        mail("stranger", "human:bea", "dev-05/cc", { reply_to: "elsewhere", created: at(14) }),
        mail("hi", me, "owners", { needs: "any", created: at(10) }),
        // My post in #agents and an agent's answer to it; an agent's own announce is not a post.
        mail("post", me, "all", { kind: "announce", needs: "any", created: at(27) }),
        mail("post-answer", "dev-05/aa", me, { reply_to: "post", created: at(28) }),
        mail("agent-announce", "dev-05/aa", "all", { kind: "announce", created: at(29) }),
      ],
      [
        // A report that answers my note: replies to it stay, though the thread starts with my note.
        mail("ask-agent", me, "dev-05/bb", { created: at(20) }),
        mail("answer", "dev-05/bb", me, {
          ...report,
          reply_to: "ask-agent",
          thread: "ask-agent",
          created: at(21),
        }),
        mail("my-reply", me, "dev-05/bb", { reply_to: "answer", created: at(22) }),
        mail("long", "dev-05/aa", "human:ivo", {
          ...report,
          recipient: me,
          body: "x".repeat(400),
          created: at(11),
        }),
        // A link the preview cut lands in stays whole, so its tile and href still work.
        ...Object.entries(linkBodies).map(([id, body]) =>
          mail(id, "dev-05/aa", "human:ivo", { ...report, recipient: me, body, created: at(12) }),
        ),
      ],
    ];
    assert.deepStrictEqual(
      teamUpdates(scans, me).map((entry) => [entry.id, entry.clipped ?? false]),
      [
        ["post-answer", false],
        ["post", false],
        ["bea-names-me", false],
        ["bea-to-me", false],
        ["my-reply", false],
        ["answer", false],
        ["box-reply", false],
        ["bea-reply", false],
        ["owners", false],
        ...Object.keys(linkBodies).map((id) => [id, id !== "link-ends-body"]),
        ["long", true],
      ],
    );
    assert.deepStrictEqual(
      teamUpdates(scans, me)
        .filter((entry) => entry.id in linkBodies)
        .map((entry) => [entry.id, entry.body, entry.clipped ?? false]),
      [
        ["link-across", `${x(250)}\n${shareLink} …`, true],
        ["link-ends-at-cut", `${x(299 - shareLink.length)}\n${shareLink} …`, true],
        ["link-scheme-at-cut", `${x(297)} ${shareLink} …`, true],
        ["link-ends-body", `${x(250)}\n${shareLink}`, false],
        ["link-too-long", `${x(250)}…`, true],
      ],
    );
    assert.deepStrictEqual(
      teamRoom(scans, me).map((entry) => entry.id),
      ["bea-names-me", "bea-to-me", "bea-after", "hi"],
    );
    // Push sees the room as the person's names do: the notes to them under a report, not the box's.
    assert.deepStrictEqual(
      pushRoom(scans, ["ivo"]).map((entry) => entry.id),
      ["bea-names-me", "bea-to-me", "bea-after", "hi"],
    );
  });

  it("Updates cap zm's own notices apart, so a burst of them never pushes an agent's report out", () => {
    const report = { kind: "report", needs: "human" };
    const notices = Array.from({ length: 200 }, (_, index) =>
      mail(`zm-${index}`, "machine:dev-05", "owners", {
        ...report,
        created: `2026-11-06T${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}:00Z`,
      }),
    );
    const agent = mail("agent", "dev-05/aa", "owners", {
      ...report,
      created: "2026-11-05T00:00:00Z",
    });
    const ids = teamUpdates([[...notices, agent]], "human:ivo").map((entry) => entry.id);
    assert.include(ids, "agent");
    assert.strictEqual(ids.filter((id) => id.startsWith("zm-")).length, 150);
  });

  it("push also looks at an agent's for-you items, each once; a teammate's stays chat", () => {
    const news = mail("news", "dev-05/aa", "human:ivo", { for_you: "know" });
    const note = mail("note", "human:bea", "human:ivo", { for_you: "know" });
    const report = mail("report", "dev-05/aa", "human:ivo");
    assert.deepStrictEqual(
      pushRoom([[news, note, report], [news]], ["ivo"]).map((entry) => entry.id),
      ["note", "news"],
    );
  });
});

describe("teamPeople", () => {
  it("lists people who wrote to a person or everyone, not bots writing to items or sessions", () => {
    const mail = (from: string, to: string, body = ""): ZmMail => ({
      id: from + to,
      from,
      to,
      body,
      created: "",
    });
    assert.deepStrictEqual(
      teamPeople([
        [
          mail("human:bea", "owners"),
          mail("human:ivo", "human:cyd"),
          mail("human:zm-github", "bd:zm-1"),
          mail("human:dev-04", "dev-05/aa"),
          mail("human:dev-05", "human:ivo", "farmer dev-05: no agent reads free-text mail"),
        ],
      ]),
      ["human:bea", "human:cyd", "human:ivo"],
    );
  });
});

describe("teamPostArgs", () => {
  it("sends to everyone on the project, or to teammates privately", () => {
    assert.deepStrictEqual(teamPostArgs({ project: "zm", body: "hi" }), [
      "--project=zm",
      "send",
      "owners",
      "-",
      "--needs=any",
    ]);
    assert.deepStrictEqual(teamPostArgs({ project: "zm", body: "hi", to: "human:bea" }), [
      "--project=zm",
      "send",
      "human:bea",
      "-",
      "--needs=any",
      "--audience=participants",
    ]);
    assert.deepStrictEqual(
      teamPostArgs({ project: "zm", body: "hi", to: ["human:bea", "human:vida"] }),
      [
        "--project=zm",
        "send",
        "human:bea,human:vida",
        "-",
        "--needs=any",
        "--audience=participants",
      ],
    );
    // #agents: zm's announce to every session on the project.
    assert.deepStrictEqual(teamPostArgs({ project: "zm", body: "hi", to: "all" }), [
      "--project=zm",
      "send",
      "all",
      "-",
      "--kind=announce",
    ]);
  });
});

describe("channels", () => {
  it("posts to a created channel for the whole project, with no participants-only audience", () => {
    assert.deepStrictEqual(
      teamPostArgs({ project: "zm", body: "hi", to: "channel:support", replyTo: "m1" }),
      ["--project=zm", "send", "channel:support", "-", "--needs=any", "--reply-to=m1"],
    );
  });
  it("scans a channel's mail in its project", () => {
    assert.deepStrictEqual(channelScan("zm", "support"), [
      "--project=zm",
      "mail",
      "--json",
      "--limit",
      "150",
      "--to=channel:support",
    ]);
  });
});

describe("makeCreatedChannels", () => {
  const project = { id: "p-zm", slug: "zm" };
  const note = (id: string, created: string) => ({ id, from: "human:bea", body: id, created });
  const bad = new ZmError({ reason: "command_failed", message: "zm is down" });
  const setup = (options: { ttl: Duration.Duration; timeout?: Duration.Duration }) =>
    Effect.gen(function* () {
      const state = {
        lists: 0,
        failList: false,
        hangList: false,
        failMail: new Set<string>(),
        channels: [
          { name: "support", purpose: "Customer mail" },
          { name: "old", archived: "2026-11-01T00:00:00Z" },
          { name: "general", default: true },
        ],
      };
      const read = yield* makeCreatedChannels({
        projects: Effect.succeed([project]),
        channels: () => {
          state.lists += 1;
          if (state.hangList) return Effect.never;
          return state.failList ? Effect.fail(bad) : Effect.succeed({ channels: state.channels });
        },
        mail: (_slug, name) =>
          state.failMail.has(name)
            ? Effect.fail(bad)
            : Effect.succeed({
                mail: [note("a", "2026-12-01T10:00:00Z"), note("b", "2026-12-01T11:00:00Z")],
              }),
        timeout: options.timeout ?? Duration.seconds(1),
        ttl: options.ttl,
      });
      return { read, state };
    });
  const ids = (list: ReadonlyArray<{ name: string; mail: ReadonlyArray<{ id: string }> }>) =>
    list.map((channel) => [channel.name, channel.mail.map((entry) => entry.id)]);

  it.effect(
    "lists created channels only, newest first, and reuses a good read within its ttl",
    () =>
      Effect.gen(function* () {
        const { read, state } = yield* setup({ ttl: Duration.minutes(1) });
        assert.deepStrictEqual(ids(yield* read), [["support", ["b", "a"]]]);
        yield* read;
        assert.strictEqual(state.lists, 1);
      }),
  );

  it.effect(
    "keeps the last good channels when zm fails, and a channel's mail when its scan fails",
    () =>
      Effect.gen(function* () {
        const { read, state } = yield* setup({ ttl: Duration.zero });
        yield* read;
        state.failMail.add("support");
        assert.deepStrictEqual(ids(yield* read), [["support", ["b", "a"]]]);
        state.failList = true;
        assert.deepStrictEqual(ids(yield* read), [["support", ["b", "a"]]]);
      }),
  );

  it.live("gives up on a hung zm after the timeout, with the last good channels or none", () =>
    Effect.gen(function* () {
      const { read, state } = yield* setup({ ttl: Duration.zero, timeout: Duration.millis(100) });
      state.hangList = true;
      assert.deepStrictEqual(yield* read, []);
      state.hangList = false;
      yield* read;
      state.hangList = true;
      assert.deepStrictEqual(ids(yield* read), [["support", ["b", "a"]]]);
    }),
  );
});

describe("fileLane", () => {
  it.live(
    "files in the thread's folder with the body on stdin, then dispatches; filing stands without a farm",
    () =>
      Effect.gen(function* () {
        const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-lane-"));
        const log = NodePath.join(cwd, "log");
        const bd = fakeZm(
          `printf '%s|%s\\n' "$PWD" "$*" >> '${log}'; cat >> '${log}'; echo >> '${log}'; echo zm-9`,
        );
        const hub = fakeZm(`printf 'hub %s\\n' "$*" >> '${log}'`);
        const input = { title: "Fix the --flag button", body: "--not a flag", cwd };

        assert.deepStrictEqual(yield* fileLane(input, { bd, hub }), {
          issueId: "zm-9",
          dispatched: true,
        });
        assert.deepStrictEqual(NodeFS.readFileSync(log, "utf8").trim().split("\n"), [
          `${NodeFS.realpathSync(cwd)}|create Fix the --flag button --description - --silent`,
          "--not a flag",
          "hub dispatch zm-9",
        ]);

        const missing = yield* fileLane(input, { bd, hub: NodePath.join(cwd, "no-hub") });
        assert.deepStrictEqual(missing, {
          issueId: "zm-9",
          dispatched: false,
          note: "Filed. No farm on this machine to start it.",
        });
        const refused = yield* fileLane(input, {
          bd,
          hub: fakeZm("echo already queued >&2; exit 1"),
        });
        assert.isFalse(refused.dispatched);
        assert.include(refused.note, "already queued");

        const silent = yield* Effect.flip(fileLane(input, { bd: fakeZm("cat >/dev/null"), hub }));
        assert.strictEqual(silent.reason, "unexpected_output");
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("isDecisionMail", () => {
  const mail = (
    from: string,
    recipient: string,
    extra: { kind?: string; needs?: string; to?: string; for_you?: string } = {},
  ) => ({ id: "1", from, recipient, body: "hi", created: "2026-11-05T00:00:00Z", ...extra });
  const names = ["ivo-account", "ivo"];

  it("keeps mail to the reader or owners that needs a human, or a person's or agent's nudge", () => {
    assert.deepStrictEqual(
      [
        isDecisionMail(mail("dev-05/79513c93", "human:ivo", { needs: "human" }), names),
        isDecisionMail(mail("machine:dev-05", "owners", { needs: "human" }), names),
        isDecisionMail(mail("human:zm-github", "owners", { needs: "human" }), names),
        isDecisionMail(mail("dev-05/79513c93", "human:ivo-account", { kind: "nudge" }), names),
        // CI mail addressed to an item, delivered to the reader as its holder.
        isDecisionMail(mail("ci/1", "human:ivo", { to: "bd:zm-1", needs: "human" }), names),
        isDecisionMail(
          { id: "2", from: "dev-05/1", to: "owners", needs: "human", body: "", created: "" },
          names,
        ),
        // A for-you know item from an agent, needs any: only Got it settles it.
        isDecisionMail(mail("dev-05/1", "human:ivo", { needs: "any", for_you: "know" }), names),
        isDecisionMail(mail("machine:dev-05", "owners", { kind: "nudge" }), names),
        isDecisionMail(mail("human:zm-github", "owners", { kind: "nudge" }), names),
        isDecisionMail(mail("human:zm-github", "owners", { needs: "any" }), names),
        isDecisionMail(mail("machine:dev-05", "human:ivo", { kind: "notice" }), names),
        isDecisionMail(mail("dev-05/79513c93", "human:ivo", { needs: "any" }), names),
        isDecisionMail(mail("dev-05/79513c93", "human:bea", { needs: "human" }), names),
        isDecisionMail(mail("ci/1", "mac/5b426be1", { to: "owners", needs: "human" }), names),
        isDecisionMail(mail("dev-05/79513c93", "machine:dev-05", { kind: "nudge" }), names),
      ],
      [
        true,
        true,
        true,
        true,
        true,
        true,
        true,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
      ],
    );
  });
});

describe("workComment", () => {
  it.live("mails each teammate a comment @-mentions, in the item's project, never yourself", () =>
    Effect.gen(function* () {
      const log = NodePath.join(
        NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-log-")),
        "log",
      );
      const record = `printf '%s\\n' "$*" >> '${log}'; cat >/dev/null`;
      const bd = fakeZm(record);
      const zm = fakeZm(`case "$1 $2" in
  "identity alias") echo '{"identity":"ivo","aliases":[]}' ;;
  "work show") echo '{"project":"01PROJECT"}' ;;
  *) ${record} ;;
esac`);
      const previous = {
        zm: process.env.ZM_BIN,
        bd: process.env.BD_BIN,
        home: process.env.ZM_HOME,
      };
      process.env.ZM_BIN = zm;
      process.env.BD_BIN = bd;
      process.env.ZM_HOME = NodePath.dirname(zm);
      try {
        const handlers = yield* makeZmWsHandlers({ home: NodePath.dirname(zm) });
        yield* handlers[ZM_WS_METHODS.workComment]({
          workId: "bd:zm-1",
          body: "@bea can you look? @ivo too",
        });
        assert.deepStrictEqual(NodeFS.readFileSync(log, "utf8").trim().split("\n"), [
          "comments add zm-1 --file /dev/stdin",
          "--project=01PROJECT send human:bea - --ref=bd:zm-1 --needs=any",
        ]);
      } finally {
        for (const [key, value] of [
          ["ZM_BIN", previous.zm],
          ["BD_BIN", previous.bd],
          ["ZM_HOME", previous.home],
        ] as const) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("read marks", () => {
  type Daemon = (
    request: NodeHttp.IncomingMessage,
    respond: NodeHttp.ServerResponse,
    body: string,
  ) => void;

  // A zm daemon's socket in its own ZM_HOME, with a zm CLI that has no mail and an identity.
  const withDaemon = <A, E>(
    daemon: Daemon,
    run: (
      handlers: Effect.Success<ReturnType<typeof makeZmWsHandlers>>,
      seen: Array<{ method: string; url: string; body: string }>,
    ) => Effect.Effect<A, E, never>,
    extra?: { readonly zmCases?: string; readonly gh?: string },
  ) =>
    Effect.gen(function* () {
      const zm = fakeZm(`case "$1 $2" in
  "identity alias") echo '{"identity":"ivo","aliases":[]}' ;;
  ${extra?.zmCases ?? ""}
  *) echo '{"mail":[]}' ;;
esac`);
      const gh = extra?.gh === undefined ? undefined : fakeZm(extra.gh);
      const home = NodePath.dirname(zm);
      const seen: Array<{ method: string; url: string; body: string }> = [];
      const server = NodeHttp.createServer((request, response) => {
        let body = "";
        request.on("data", (chunk) => (body += chunk));
        request.on("end", () => {
          seen.push({ method: request.method ?? "", url: request.url ?? "", body });
          daemon(request, response, body);
        });
      });
      yield* Effect.callback<void>((resume) => {
        server.listen(NodePath.join(home, "zm.sock"), () => resume(Effect.void));
      });
      const previous = {
        zm: process.env.ZM_BIN,
        home: process.env.ZM_HOME,
        gh: process.env.GH_BIN,
      };
      process.env.ZM_BIN = zm;
      process.env.ZM_HOME = home;
      if (gh !== undefined) process.env.GH_BIN = gh;
      try {
        const handlers = yield* makeZmWsHandlers({ home, readMarksTimeout: "300 millis" });
        return yield* run(handlers, seen);
      } finally {
        server.closeAllConnections();
        server.close();
        for (const [key, value] of [
          ["ZM_BIN", previous.zm],
          ["ZM_HOME", previous.home],
          ["GH_BIN", previous.gh],
        ] as const) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }).pipe(Effect.provide(NodeServices.layer));

  const json = (response: NodeHttp.ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  };

  it.live("zm.mail carries zm's marks, the latest per conversation across projects", () =>
    withDaemon(
      (_request, response) =>
        json(response, 200, {
          marks: [
            { project: "zm", conv: "p-zm", upto_ms: 1_000 },
            { project: "harbor", conv: "p-zm", upto_ms: 3_000 },
            { project: "zm", conv: "human:bea", upto_ms: 2_000 },
          ],
        }),
      (handlers, seen) =>
        handlers[ZM_WS_METHODS.mail]({}).pipe(
          Effect.map((room) => {
            assert.deepStrictEqual(room.marks, { "p-zm": 3_000, "human:bea": 2_000 });
            assert.strictEqual(room.me, "human:ivo");
            assert.deepStrictEqual(
              seen.map((entry) => `${entry.method} ${entry.url}`),
              ["GET /v0/mail/read-marks"],
            );
          }),
        ),
    ),
  );

  it.live("zm.owner offers this Mac's gh login only while unlinked", () =>
    Effect.gen(function* () {
      const asked = (github?: string) =>
        withDaemon(
          (_request, response) =>
            json(response, 200, { owner: true, ...(github ? { github } : {}) }),
          (handlers) => handlers[ZM_WS_METHODS.owner]({ projects: ["harbor"] }),
          { gh: "echo Octo" },
        );
      assert.strictEqual((yield* asked()).localGithub, "Octo");
      assert.notProperty(yield* asked("IvoGh"), "localGithub");
    }),
  );

  it.live("zm.decisions names the machine zm runs on, and leaves it out of an older zm", () =>
    Effect.gen(function* () {
      const list = (zmCases: string) =>
        withDaemon(
          () => undefined,
          (handlers) => handlers[ZM_WS_METHODS.decisions]({}),
          { zmCases: `"ask inbox") echo '{"decisions":[]}' ;;\n  ${zmCases}` },
        );
      const named = yield* list(`"whoami --json") echo '{"machine":"farm-2"}' ;;`);
      assert.strictEqual(named.machine, "farm-2");
      assert.notProperty(yield* list(`"whoami --json") exit 1 ;;`), "machine");
    }),
  );

  it.live(
    "zm.decisions reads the reader from the people directory's you row, else this zm's aliases",
    () =>
      Effect.gen(function* () {
        const list = (people: string) =>
          withDaemon(
            () => undefined,
            (handlers) => handlers[ZM_WS_METHODS.decisions]({}),
            { zmCases: `"ask inbox") echo '{"decisions":[]}' ;;\n  ${people}` },
          );
        const directory = yield* list(
          `"people --json") echo '{"people":[{"id":"gh:2","name":"bea","names":["bea","cyd-account"],"github":"cyd-account"},{"id":"gh:1","name":"ivo","names":["ivo"],"github":"ivogh","you":true}]}' ;;`,
        );
        assert.deepStrictEqual(directory.reader, ["ivo"]);
        assert.deepStrictEqual(directory.readerPerson, ["gh:1"]);
        assert.deepStrictEqual(
          directory.people?.map((person) => [person.id, person.names, person.github]),
          [
            ["gh:2", ["bea", "cyd-account"], "cyd-account"],
            ["gh:1", ["ivo"], "ivogh"],
          ],
        );
        // A zm that predates the directory keeps its aliases and names no person.
        const older = yield* list(`"people --json") exit 1 ;;`);
        assert.deepStrictEqual(older.reader, ["ivo"]);
        assert.notProperty(older, "readerPerson");
        assert.notProperty(older, "people");
      }),
  );

  it.live("zm.mail still answers, without marks, when zm has no route or answers garbage", () =>
    Effect.gen(function* () {
      for (const daemon of [
        (_request: unknown, response: NodeHttp.ServerResponse) =>
          json(response, 404, { error: { code: "not_found", message: "no route GET /v0/mail" } }),
        (_request: unknown, response: NodeHttp.ServerResponse) => response.end("not json"),
      ]) {
        yield* withDaemon(daemon, (handlers) =>
          handlers[ZM_WS_METHODS.mail]({}).pipe(
            Effect.map((room) => {
              assert.deepStrictEqual(room.mail, []);
              assert.notProperty(room, "marks");
            }),
          ),
        );
      }
    }),
  );

  it.effect("zm.mail still answers, without marks, when zm never answers for marks", () =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>();
      yield* withDaemon(
        () => void Deferred.doneUnsafe(asked, Effect.void),
        (handlers) =>
          Effect.gen(function* () {
            const room = yield* Effect.forkChild(handlers[ZM_WS_METHODS.mail]({}));
            yield* Deferred.await(asked);
            yield* TestClock.adjust("300 millis");
            const answer = yield* Fiber.join(room);
            assert.deepStrictEqual(answer.mail, []);
            assert.notProperty(answer, "marks");
          }),
      );
    }),
  );

  it.live("zm.mailMarkRead puts the marks in the project named in the query", () =>
    withDaemon(
      (_request, response) => json(response, 200, { marks: [] }),
      (handlers, seen) =>
        handlers[ZM_WS_METHODS.mailMarkRead]({
          project: "on call",
          marks: [{ conv: "human:bea", upto_ms: 2_000 }],
        }).pipe(
          Effect.map(() => {
            assert.deepStrictEqual(seen, [
              {
                method: "PUT",
                url: "/v0/mail/read-marks?project=on%20call",
                body: JSON.stringify({ marks: [{ conv: "human:bea", upto_ms: 2_000 }] }),
              },
            ]);
          }),
        ),
    ),
  );

  it.live("zm.mailMarkRead fails when zm refuses, for the caller to retry later", () =>
    withDaemon(
      (_request, response) => json(response, 404, { error: { message: "no route PUT" } }),
      (handlers) =>
        handlers[ZM_WS_METHODS.mailMarkRead]({
          project: "zm",
          marks: [{ conv: "p-zm", upto_ms: 1 }],
        }).pipe(
          Effect.flip,
          Effect.map((error) => assert.strictEqual(error.message, "no route PUT")),
        ),
    ),
  );
});

describe("zm verbs", () => {
  it.live("withdraws an ask, stops a session and mails one through zm, in the right project", () =>
    Effect.gen(function* () {
      const log = NodePath.join(
        NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-log-")),
        "log",
      );
      // Reads stdin only for a body ("-"), as zm does; the other verbs leave it open.
      const zm = fakeZm(
        `printf '%s\\n' "$*" >> '${log}'; for a; do last=$a; done; [ "$last" = - ] && cat >/dev/null; true`,
      );
      const previous = { zm: process.env.ZM_BIN, home: process.env.ZM_HOME };
      process.env.ZM_BIN = zm;
      process.env.ZM_HOME = NodePath.dirname(zm);
      try {
        const handlers = yield* makeZmWsHandlers({ home: NodePath.dirname(zm) });
        yield* handlers[ZM_WS_METHODS.askWithdraw]({ id: "ask_01", project: "harbor" });
        yield* handlers[ZM_WS_METHODS.sessionStop]({ address: "mac/0e6681ab" });
        yield* handlers[ZM_WS_METHODS.sessionSend]({
          address: "mac/0e6681ab",
          project: "harbor",
          body: "please rebase",
        });
        assert.deepStrictEqual(NodeFS.readFileSync(log, "utf8").trim().split("\n"), [
          "--project=harbor ask withdraw ask_01",
          "session stop mac/0e6681ab",
          "--project=harbor send mac/0e6681ab -",
        ]);
      } finally {
        for (const [key, value] of [
          ["ZM_BIN", previous.zm],
          ["ZM_HOME", previous.home],
        ] as const) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("environment ensure", () => {
  it.live("asks zm for Mezze with the caller's scopes at most, and refuses a scope it lacks", () =>
    Effect.gen(function* () {
      const log = NodePath.join(
        NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-log-")),
        "log",
      );
      const answer = JSON.stringify({
        machine: "dev-05",
        environment_id: "env-dev-05",
        version: "0.0.30",
        commit: "17e6e4564",
        port: 3773,
        urls: ["http://100.64.0.5:3773", "http://192.168.1.5:3773"],
        started: true,
        credential: "one-time",
        scopes: ["orchestration:read", "access:write"],
        expires_at: "2026-11-06T03:05:00Z",
      });
      const zm = fakeZm(`printf '%s\\n' "$*" >> '${log}'; echo '${answer}'`);
      const previous = { zm: process.env.ZM_BIN, home: process.env.ZM_HOME };
      process.env.ZM_BIN = zm;
      process.env.ZM_HOME = NodePath.dirname(zm);
      try {
        const handlers = yield* makeZmWsHandlers({
          home: NodePath.dirname(zm),
          scopes: ["orchestration:read", "access:write", "review:write"],
        });
        const ensure = handlers[ZM_WS_METHODS.environmentEnsure];
        const environment = yield* ensure({ machine: "dev-05", project: "01OWNED" });
        assert.deepStrictEqual(environment, {
          machine: "dev-05",
          environmentId: "env-dev-05",
          version: "0.0.30",
          commit: "17e6e4564",
          port: 3773,
          urls: ["http://100.64.0.5:3773", "http://192.168.1.5:3773"],
          started: true,
          credential: "one-time",
          scopes: ["orchestration:read", "access:write"],
          expiresAt: "2026-11-06T03:05:00Z",
        });
        const wider = yield* Effect.flip(
          ensure({ machine: "dev-05", project: "01OWNED", scopes: ["terminal:operate"] }),
        );
        assert.include(wider.message, "terminal:operate");
        const unscoped = yield* makeZmWsHandlers({ home: NodePath.dirname(zm) });
        yield* Effect.flip(
          unscoped[ZM_WS_METHODS.environmentEnsure]({ machine: "dev-05", project: "01OWNED" }),
        );
        // Neither refusal reached zm; review:write is never granted.
        assert.deepStrictEqual(NodeFS.readFileSync(log, "utf8").trim().split("\n"), [
          "t3 dev-05 --project=01OWNED --scope=orchestration:read --scope=access:write --json",
        ]);
      } finally {
        for (const [key, value] of [
          ["ZM_BIN", previous.zm],
          ["ZM_HOME", previous.home],
        ] as const) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("session address", () => {
  const accepts = Schema.is(ZmSessionStopInput);
  it("takes only zm's machine/session8 address, never a flag or a pattern", () => {
    assert.isTrue(accepts({ address: "ivos-macbook-pro/0e6681ab" }));
    for (const address of ["--force", "-f", "all", "*", "mac/*", "mac/ab cd", "mac/ab;rm", "/ab"]) {
      assert.isFalse(accepts({ address }), address);
    }
  });
});

const decodeInflight = Schema.decodeSync(ZmInflightOutput);

describe("inflight output", () => {
  it("drops a lease on a bare key instead of failing the list", () => {
    const decoded = decodeInflight([
      { item: { id: "bd:zm-1", title: "Work" }, lease: { holder: "mac/0e6681ab" } },
      { lease: { holder: "mac/ac5b5df7", key: "ls" } },
    ]);
    assert.deepStrictEqual(
      decoded.map((entry) => entry.item.id),
      ["bd:zm-1"],
    );
  });
});

describe("draft work read", () => {
  it.live(
    "reads full native draft copy in its explicit project, rejects mismatched items and propagates failures",
    () =>
      Effect.gen(function* () {
        const log = NodePath.join(
          NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "draft-read-")),
          "log",
        );
        const zm = fakeZm(`printf '%s\\n' "$*" >> '${log}'
case "$*" in
  "--project=sengi work show local:draft --json") printf '%s' '{"id":"local:draft","title":"Reply","status":"open","body":"Target: https://example.com/thread\\n\\nFull copy"}' ;;
  "--project=other work show local:draft --json") printf '%s' '{"id":"local:wrong","title":"Wrong","status":"open"}' ;;
  *) exit 1 ;;
esac`);
        const previous = process.env.ZM_BIN;
        process.env.ZM_BIN = zm;
        try {
          const handlers = yield* makeZmWsHandlers({ home: NodePath.dirname(zm) });
          const result = yield* handlers[ZM_WS_METHODS.workRead]({
            project: "sengi",
            id: "local:draft",
          });
          assert.strictEqual(result.body, "Target: https://example.com/thread\n\nFull copy");
          assert.strictEqual(
            (yield* Effect.exit(
              handlers[ZM_WS_METHODS.workRead]({ project: "other", id: "local:draft" }),
            ))._tag,
            "Failure",
          );
          assert.strictEqual(
            (yield* Effect.exit(
              handlers[ZM_WS_METHODS.workRead]({ project: "sengi", id: "local:missing" }),
            ))._tag,
            "Failure",
          );
          assert.deepStrictEqual(NodeFS.readFileSync(log, "utf8").trim().split("\n"), [
            "--project=sengi work show local:draft --json",
            "--project=other work show local:draft --json",
            "--project=sengi work show local:missing --json",
          ]);
        } finally {
          if (previous === undefined) delete process.env.ZM_BIN;
          else process.env.ZM_BIN = previous;
        }
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("host share", () => {
  const DOCTOR = JSON.stringify({
    os: "linux",
    arch: "amd64",
    cores: 8,
    ram_mb: 16384,
    free_disk_gb: 100,
    kvm: true,
    layers: null,
    share: 0.5,
    sizes: null,
  });
  const SHARED = JSON.stringify({ layer: "oci", dry_run: true, pulls: null, sizes: null });
  const REMOTES = JSON.stringify([
    { project: { id: "01FRIENDS" }, cap: { slug: "friends" }, state: "ok" },
    { project: { id: "01OLD" }, cap: { slug: "old" }, state: "revoked" },
  ]);

  // A fake zm whose `remotes` answers `remotes`, or fails when it is null; returns what zm was asked.
  const withZm = <A, E, R>(
    remotes: string | null,
    body: (handlers: Effect.Success<ReturnType<typeof makeZmWsHandlers>>) => Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-host-"));
      const log = NodePath.join(dir, "log");
      NodeFS.writeFileSync(log, "");
      const zm = fakeZm(`printf '%s\\n' "$*" >> '${log}'
case "$1 $2" in
  "remotes --json") ${remotes === null ? "echo 'daemon not running' >&2; exit 1" : `printf '%s' '${remotes}'`} ;;
  "host doctor") printf '%s' '${DOCTOR}' ;;
  "host share") printf '%s' '${SHARED}' ;;
  *) exit 1 ;;
esac`);
      const previous = { zm: process.env.ZM_BIN, home: process.env.ZM_HOME };
      process.env.ZM_BIN = zm;
      process.env.ZM_HOME = NodePath.dirname(zm);
      try {
        const handlers = yield* makeZmWsHandlers({ home: NodePath.dirname(zm) });
        const result = yield* body(handlers);
        return { result, asked: NodeFS.readFileSync(log, "utf8").trim().split("\n") };
      } finally {
        for (const [key, value] of [
          ["ZM_BIN", previous.zm],
          ["ZM_HOME", previous.home],
        ] as const) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }).pipe(Effect.provide(NodeServices.layer));

  it.live("the doctor lists pools in good standing; Share lends to the pool it is given", () =>
    withZm(REMOTES, (handlers) =>
      Effect.all([
        handlers[ZM_WS_METHODS.hostDoctor]({}),
        handlers[ZM_WS_METHODS.hostShare]({ images: [], dryRun: true, pool: "friends" }),
      ]),
    ).pipe(
      Effect.map(({ result: [report, shared], asked }) => {
        assert.deepStrictEqual(report.pools, ["friends"]);
        // This fake zm has no whoami: the card keeps its unnamed wording.
        assert.notProperty(report, "machine");
        assert.strictEqual(shared.pool, "friends");
        assert.deepStrictEqual(asked, [
          "host doctor --json",
          "remotes --json",
          "whoami --json",
          "host share --pool friends --dry-run --json",
        ]);
      }),
    ),
  );

  it.live("Share without a pool names none, even when the machine joined exactly one", () =>
    withZm(REMOTES, (handlers) =>
      handlers[ZM_WS_METHODS.hostShare]({ images: [], dryRun: true }),
    ).pipe(
      Effect.map(({ result, asked }) => {
        assert.isFalse("pool" in result);
        assert.deepStrictEqual(asked, ["host share --dry-run --json"]);
      }),
    ),
  );

  it.live("a failed remotes read lists no pools, and Share still runs", () =>
    withZm(null, (handlers) =>
      Effect.all([
        handlers[ZM_WS_METHODS.hostDoctor]({}),
        handlers[ZM_WS_METHODS.hostShare]({ images: [], dryRun: true }),
      ]),
    ).pipe(
      Effect.map(({ result: [report, shared], asked }) => {
        assert.isFalse("pools" in report);
        assert.isFalse("pool" in shared);
        assert.include(asked, "host share --dry-run --json");
      }),
    ),
  );

  it.live("the doctor lists several pools; a bad pool is refused before zm runs", () =>
    withZm(
      JSON.stringify([
        { project: { id: "01A" }, cap: { slug: "acme" } },
        { project: { id: "01B" }, cap: { slug: "friends" }, state: "ok" },
      ]),
      (handlers) =>
        Effect.all([
          handlers[ZM_WS_METHODS.hostDoctor]({}),
          handlers[ZM_WS_METHODS.hostShare]({ images: [], dryRun: true, pool: "my_team.dev" }),
          Effect.flip(
            handlers[ZM_WS_METHODS.hostShare]({ images: [], dryRun: true, pool: "--evil" }),
          ),
        ]),
    ).pipe(
      Effect.map(({ result: [report, shared, refused], asked }) => {
        assert.deepStrictEqual(report.pools, ["acme", "friends"]);
        assert.strictEqual(shared.pool, "my_team.dev");
        assert.strictEqual(refused.reason, "command_failed");
        assert.include(refused.message, "not a pool name");
        assert.deepStrictEqual(asked, [
          "host doctor --json",
          "remotes --json",
          "whoami --json",
          "host share --pool my_team.dev --dry-run --json",
        ]);
      }),
    ),
  );
});

describe("judgeTurns", () => {
  const decided = (id: string, state: string | undefined, status = "recorded"): ZmDecision => ({
    kind: "ask",
    ask: {
      id,
      status,
      created: "2026-11-13T00:00:00Z",
      body: `Ask ${id}`,
      ...(state ? { action_state: { state } } : {}),
    },
  });

  it.effect("shows known turns on decided asks zm holds as approved, and judges the rest", () =>
    Effect.gen(function* () {
      const asked: string[] = [];
      const judged = yield* Deferred.make<void>();
      const known = { yourTurn: true, step: "Do it." };
      const turns = makeTurnJudgements(
        (input) =>
          Effect.sync(() => asked.push(input)).pipe(
            Effect.andThen(Deferred.succeed(judged, undefined)),
            Effect.as(undefined),
          ),
        [["waiting", known]],
      );
      const list = [
        decided("waiting", "approved"),
        decided("unknown", "approved"),
        decided("finished", "done"),
        decided("open", "approved", "open"),
        decided("plain", undefined),
      ];
      const shown = yield* judgeTurns(list, turns);
      assert.deepStrictEqual(
        shown.map((entry) => entry.turn),
        [known, undefined, undefined, undefined, undefined],
      );
      yield* Deferred.await(judged);
      assert.deepStrictEqual(asked, ["Ask unknown"]);
    }),
  );
});
