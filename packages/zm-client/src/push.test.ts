// oxlint-disable effecttsgo/node-builtin-import -- a throwaway home directory for the push file.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { newAskGroups } from "./decisions.ts";
import { mailReason, makePush, type ExpoMessage, type PushMail } from "./push.ts";
import { ZmError, type ZmDecision, type ZmDecisionList, type ZmMail } from "./schema.ts";

const ask = (id: string, question: string, owner?: string, work?: string): ZmDecision => ({
  kind: "ask",
  project_slug: "zm",
  ...(owner ? { owner_name: owner } : {}),
  ask: {
    id,
    status: "open",
    created: "2026-11-04T00:00:00Z",
    card: { question, choices: [{ key: "a", label: "Yes" }] },
    ...(work ? { subject: { work } } : {}),
  },
});

describe("newAskGroups", () => {
  it("notifies only the reader's new cards, once per card", () => {
    const seen = ["old"];
    const { fresh, seen: next } = newAskGroups({
      decisions: [
        ask("old", "Ship it?"),
        // Re-asked: the same card as one already seen.
        ask("again", "Ship it?"),
        ask("new-1", "Rename it?"),
        ask("new-2", "Rename it?"),
        ask("beas", "Hire?", "bea"),
        ask("mine", "Merge?", "ivo"),
      ],
      reader: ["ivo-account", "ivo"],
      seen,
    });
    assert.deepStrictEqual(
      fresh.map((group) => [group.primary.ask!.id, group.duplicates.length]),
      [
        ["again", 0],
        ["new-1", 0],
        ["new-2", 0],
        ["mine", 0],
      ],
    );
    assert.deepStrictEqual(next, ["old", "again", "new-1", "new-2", "beas", "mine"]);
  });

  it("notifies nothing on the first look", () => {
    const { fresh } = newAskGroups({ decisions: [ask("a", "Q?")], reader: [], seen: null });
    assert.strictEqual(fresh.length, 0);
  });
});

const mail = (id: string, from: string, to: string, extra: Partial<ZmMail> = {}): ZmMail => ({
  id,
  from,
  to,
  body: "hi",
  created: `2026-11-05T00:00:0${id.length % 10}Z`,
  ...extra,
});

describe("mailReason", () => {
  it("pushes nudges to you or everyone, and mail to you or naming you, never your own", () => {
    const names = ["ivo-account", "ivo"];
    assert.deepStrictEqual(
      [
        mail("1", "dev-05/aa", "owners", { kind: "nudge" }),
        mail("2", "machine:dev-05", "human:ivo", { kind: "nudge" }),
        mail("3", "dev-05/aa", "human:bea", { kind: "nudge" }),
        // A comment's @-mention reaches you as mail to you, linked to the item.
        mail("4", "human:bea", "human:ivo-account", { ref: "bd:zm-1" }),
        mail("5", "human:bea", "owners", { body: "@Ivo can you look?" }),
        mail("6", "human:bea", "owners", { body: "mail ivo@example.com" }),
        mail("7", "human:ivo", "owners", { body: "@ivo note to self" }),
        mail("8", "human:bea", "owners"),
        // For-you items (zm SPEC 9): an agent's news to you, until you Got it it.
        mail("9", "dev-05/aa", "human:ivo", { for_you: "know" }),
        mail("10", "dev-05/aa", "human:ivo", { for_you: "know", acked_at: "2026-11-05" }),
        mail("11", "dev-05/aa", "human:ivo", { for_you: "digest" }),
        mail("12", "dev-05/aa", "human:bea", { for_you: "know", body: "@ivo fyi" }),
        // A teammate's chat message to you, until you read it.
        mail("13", "human:bea", "human:ivo", { for_you: "know" }),
        mail("15", "human:bea", "human:ivo", { for_you: "know", acked_at: "2026-11-05" }),
        // Older zm without for_you: no read to wait for, so it buzzes as plain mail to you.
        mail("16", "human:bea", "human:ivo"),
        // A report (zm SPEC 9 "Reports"): read in Reports, never pushed.
        mail("14", "dev-05/aa", "human:ivo", { kind: "report", needs: "human" }),
      ].map((entry) => mailReason(entry, names)),
      [
        "nudge",
        "nudge",
        null,
        "mention",
        "mention",
        null,
        null,
        null,
        "news",
        null,
        "digest",
        null,
        "direct",
        null,
        "mention",
        null,
      ],
    );
  });
});

describe("makePush", () => {
  it.effect("looks quietly, sending nothing, on a machine with no zm", () =>
    Effect.gen(function* () {
      const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-push-"));
      const sent: Array<ReadonlyArray<ExpoMessage>> = [];
      const push = yield* makePush({
        home,
        listDecisions: Effect.fail(new ZmError({ reason: "not_installed", message: "no zm" })),
        listMail: Effect.fail(new ZmError({ reason: "not_installed", message: "no zm" })),
        send: (messages) => Effect.sync(() => (sent.push(messages), [])),
      });
      yield* push.register({ token: "ExpoPushToken[phone]", environmentId: "env-1" });
      yield* push.tick();
      assert.deepStrictEqual(sent, []);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps known ids across partial polls and buzzes once for each new id", () =>
    Effect.gen(function* () {
      const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-push-"));
      yield* Effect.addFinalizer(() => Effect.sync(() => NodeFS.rmSync(home, { recursive: true })));
      const old = ask("old", "Ship?");
      const during = ask("during", "Ship?");
      const recovered = ask("recovered", "Ship?");
      let list: ZmDecisionList = { decisions: [old] };
      const sent: Array<ExpoMessage> = [];
      const push = yield* makePush({
        home,
        listDecisions: Effect.sync(() => list),
        listMail: Effect.succeed({ mail: [], names: [] }),
        send: (messages) => Effect.sync(() => (sent.push(...messages), [])),
      });
      yield* push.register({ token: "ExpoPushToken[phone]", environmentId: "env-2" });
      yield* push.tick();
      list = { decisions: [during], skipped: [{ source: "offline" }] };
      yield* push.tick();
      assert.deepStrictEqual(
        sent.map((message) => message.tag),
        ["during"],
      );
      list = { decisions: [], behind: [{ project: "zm" }] };
      yield* push.tick();
      list = { decisions: [old, during, recovered] };
      yield* push.tick();
      yield* push.tick();
      assert.deepStrictEqual(
        sent.map((message) => message.tag),
        ["during", "recovered"],
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("buzzes one phone once per card when two Macs see it", () =>
    Effect.gen(function* () {
      let list: ZmDecisionList = { decisions: [], reader: [] };
      const sent: Array<ExpoMessage> = [];
      const mac = (environmentId: string, asks: boolean) =>
        Effect.gen(function* () {
          const push = yield* makePush({
            home: NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-push-")),
            listDecisions: Effect.sync(() => list),
            listMail: Effect.sync(() => ({ mail: [], names: ["ivo"] })),
            send: (messages) =>
              Effect.sync(() => (sent.push(...messages), messages.map(() => ({ status: "ok" })))),
          });
          yield* push.register({ token: "ExpoPushToken[phone]", environmentId, asks });
          yield* push.tick();
          return push;
        });
      const macs = [yield* mac("env-1", true), yield* mac("env-2", false)];

      list = { decisions: [ask("a", "Ship?")], reader: [] };
      for (const push of macs) yield* push.tick();
      assert.deepStrictEqual(
        sent.map((message) => [message.data.deepLink, message.collapseId, message.tag]),
        [["/decisions/env-1/a", "a", "a"]],
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("seeds on the first look, then notifies new asks and drops phones that are gone", () =>
    Effect.gen(function* () {
      const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-push-"));
      let list: ZmDecisionList = { decisions: [ask("a", "First?")], reader: [] };
      let room: PushMail = {
        mail: [mail("old", "human:bea", "human:ivo")],
        names: ["ivo"],
      };
      const sent: Array<ReadonlyArray<ExpoMessage>> = [];
      const push = yield* makePush({
        home,
        listDecisions: Effect.sync(() => list),
        listMail: Effect.sync(() => room),
        send: (messages) =>
          Effect.sync(() => {
            sent.push(messages);
            return messages.map((message) =>
              message.to === "ExpoPushToken[gone-phone]"
                ? { status: "error", details: { error: "DeviceNotRegistered" } }
                : { status: "ok" },
            );
          }),
      });

      yield* push.tick();
      yield* push.register({ token: "ExpoPushToken[live-phone]", environmentId: "env-1" });
      yield* push.register({ token: "ExpoPushToken[gone-phone]", environmentId: "env-1" });
      yield* push.tick();
      assert.strictEqual(sent.length, 0);

      list = { decisions: [ask("a", "First?"), ask("b", "Second?")], reader: [] };
      yield* push.tick();
      assert.deepStrictEqual(
        sent.flat().map((message) => [message.to, message.body, message.data.deepLink]),
        [
          ["ExpoPushToken[live-phone]", "Second?", "/decisions/env-1/b"],
          ["ExpoPushToken[gone-phone]", "Second?", "/decisions/env-1/b"],
        ],
      );

      list = { decisions: [ask("b", "Second?"), ask("c", "Third?")], reader: [] };
      yield* push.tick();
      assert.deepStrictEqual(
        sent.at(-1)?.map((message) => message.to),
        ["ExpoPushToken[live-phone]"],
      );

      room = {
        ...room,
        mail: [
          ...room.mail,
          mail("m1", "human:bea", "human:ivo", { body: "Look?", ref: "bd:zm-1" }),
          mail("n1", "dev-05/aa", "owners", { kind: "nudge", body: "Disk full" }),
          mail("dm", "human:bea", "human:ivo", { for_you: "know", body: "Lunch?" }),
          mail("chat", "human:bea", "owners"),
        ],
      };
      yield* push.tick();
      yield* push.tick();
      assert.deepStrictEqual(
        sent
          .slice(-1)
          .flat()
          .map((message) => [message.title, message.body, message.data.deepLink]),
        [
          ["bea mentioned you", "Look?", "/issues/env-1/zm-1"],
          ["Urgent from dev-05", "Disk full", "/chat"],
          ["bea", "Lunch?", "/chat/env-1/human%3Abea"],
        ],
      );

      // Your copy of mail to several people opens the group's conversation.
      room = {
        ...room,
        mail: [
          ...room.mail,
          mail("gm", "human:bea", "human:ivo", {
            for_you: "know",
            body: "Ship it?",
            members: ["human:bea", "human:ivo", "human:vida"],
            batch: "gm",
          }),
        ],
      };
      yield* push.tick();
      assert.deepStrictEqual(
        sent
          .slice(-1)
          .flat()
          .map((message) => [message.title, message.body, message.data.deepLink]),
        [
          [
            "bea to you and vida",
            "Ship it?",
            "/chat/env-1/group%3Ahuman%3Abea%2Chuman%3Aivo%2Chuman%3Avida",
          ],
        ],
      );

      // A store from before news pushed: the backlog of unread news is remembered, not pushed.
      const file = NodePath.join(home, "zm", "push.json");
      const before = JSON.parse(NodeFS.readFileSync(file, "utf8"));
      const batches = sent.length;
      NodeFS.writeFileSync(file, JSON.stringify({ ...before, seenNews: undefined }));
      room = {
        ...room,
        mail: [...room.mail, mail("k0", "dev-05/aa", "human:ivo", { for_you: "know" })],
      };
      yield* push.tick();
      assert.strictEqual(sent.length, batches);

      // News: one push per item; news about the work a new ask is on buzzes as that ask only;
      // a digest item held for 08:00 waits, then its release buzzes as the morning digest.
      const held = { for_you: "digest", held_until: "1970-01-01T08:00:00Z" } as const;
      list = {
        decisions: [...list.decisions, ask("d", "Revert?", undefined, "bd:zm-9")],
        reader: [],
      };
      room = {
        ...room,
        mail: [
          ...room.mail,
          mail("k1", "dev-05/aa", "human:ivo", { for_you: "know", body: "Deploy done" }),
          mail("k2", "dev-05/aa", "human:ivo", { for_you: "know", ref: "bd:zm-9" }),
          mail("g1", "dev-05/aa", "human:ivo", { ...held, body: "Nightly report" }),
        ],
      };
      yield* push.tick();
      yield* TestClock.adjust("9 hours");
      yield* push.tick();
      assert.deepStrictEqual(
        sent
          .slice(-2)
          .flat()
          .map((message) => [message.title, message.body, message.data.deepLink]),
        [
          ["Decision needed", "Revert?", "/decisions/env-1/d"],
          ["News from dev-05", "Deploy done", "/decisions"],
          ["Morning digest", "Nightly report", "/decisions"],
        ],
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
