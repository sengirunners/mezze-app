// oxlint-disable effecttsgo/node-builtin-import -- joins the store path the same way approver.ts does.
/**
 * Push for new asks, news for the person, teammates' messages, @-mentions and agents' nudges, through Expo's push service: it holds the
 * APNs and FCM keys, so no Apple credential lives on the Mac. See docs/zm/mobile.md.
 */
import * as NodePath from "node:path";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { askDeepLink, askHeadline, newAskGroups, type AskGroup } from "./decisions.ts";
import { ZmError, type ZmDecisionList, type ZmMail } from "./schema.ts";
import { isTeammateNote, mailGroupId, mentionNames, nameList, speaker } from "./teamChat.ts";

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
// More new cards than this at once (a backlog landing) become one notification.
const MAX_SEPARATE = 3;
const BODY_CHARS = 180;

const PushDevice = Schema.Struct({
  token: Schema.String,
  environmentId: Schema.String,
  /** False when the phone has another Mac send its ask alerts; absent (older phones) means true. */
  asks: Schema.optionalKey(Schema.Boolean),
});
type PushDevice = typeof PushDevice.Type;

const PushStore = Schema.Struct({
  v: Schema.Literal(1),
  devices: Schema.Array(PushDevice),
  /** Open ask ids since the last complete look; null until the first look after a phone registers. */
  seen: Schema.NullOr(Schema.Array(Schema.String)),
  /** Team chat mail ids at the last look; absent or null until the first look. */
  seenMail: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  /** Set once `seenMail` holds for-you items too; before that, a look only remembers them. */
  seenNews: Schema.optionalKey(Schema.Literal(true)),
});
type PushStore = typeof PushStore.Type;

const EMPTY: PushStore = { v: 1, devices: [], seen: null };

export interface ExpoMessage {
  readonly to: string;
  readonly title: string;
  readonly body: string;
  readonly sound: "default";
  readonly priority: "high";
  readonly data: { readonly deepLink: string };
  /** The ask id, so a second Mac's push for the same card replaces the first (iOS; Android in transit). */
  readonly collapseId?: string;
  /** The same id: Android replaces a notification already shown only by `tag`. */
  readonly tag?: string;
}

/** Expo's answer for one message, reduced to what decides whether a token is gone. */
const ExpoTicket = Schema.Struct({
  status: Schema.String,
  details: Schema.optionalKey(Schema.Struct({ error: Schema.optionalKey(Schema.String) })),
});
type ExpoTicket = typeof ExpoTicket.Type;
const ExpoSendResult = Schema.Struct({ data: Schema.Array(ExpoTicket) });

const clip = (text: string) =>
  text.length <= BODY_CHARS ? text : `${text.slice(0, BODY_CHARS).trimEnd()}…`;

/**
 * One notification per new card on every phone that has this Mac send its ask alerts, or one
 * summary when many land at once.
 */
export function pushMessages(
  fresh: ReadonlyArray<AskGroup>,
  devices: ReadonlyArray<PushDevice>,
): ReadonlyArray<ExpoMessage> {
  if (fresh.length === 0) return [];
  return devices.flatMap((device): ReadonlyArray<ExpoMessage> => {
    if (device.asks === false) return [];
    const base = { to: device.token, sound: "default", priority: "high" } as const;
    if (fresh.length > MAX_SEPARATE) {
      return [
        {
          ...base,
          title: "Decisions need you",
          body: `${fresh.length} new decisions are waiting for you.`,
          data: { deepLink: "/decisions" },
        },
      ];
    }
    return fresh.map((group) => {
      const ask = group.primary.ask!;
      return {
        ...base,
        title: "Decision needed",
        body: clip(askHeadline(ask)),
        data: { deepLink: askDeepLink(device.environmentId, ask.id) },
        collapseId: ask.id,
        tag: ask.id,
      };
    });
  });
}

/**
 * The Team chat room plus the person's for-you items (zm SPEC 9) as push reads them, and every
 * name the person goes by (no `human:`).
 */
export interface PushMail {
  readonly mail: ReadonlyArray<ZmMail>;
  readonly names: ReadonlyArray<string>;
}

type MailReason = "nudge" | "direct" | "mention" | "news" | "digest";

/**
 * Why a message needs this person, if it does: an agent's nudge to them or to everyone, an
 * agent's unread for-you item to them (a released 08:00 digest item reads as `digest`), a
 * teammate's unread chat message to them, or a teammate's mail on an item to them (a comment's
 * @-mention arrives that way) or naming them with `@`.
 */
export function mailReason(mail: ZmMail, names: ReadonlyArray<string>): MailReason | null {
  const mine = new Set(names.map((name) => `human:${name}`));
  if (mine.has(mail.from) || mail.kind === "report") return null;
  const toMe = mail.to !== undefined && mine.has(mail.to);
  if (mail.kind === "nudge") return toMe || mail.to === "owners" ? "nudge" : null;
  if (mail.for_you !== undefined && !mail.from.startsWith("human:")) {
    if (!toMe || mail.acked_at !== undefined) return null;
    return mail.for_you === "digest" ? "digest" : "news";
  }
  if (isTeammateNote(mail, (address) => mine.has(address))) {
    if (mail.acked_at !== undefined) return null;
    return mail.ref === undefined ? "direct" : "mention";
  }
  if (toMe) return "mention";
  const lower = new Set(names.map((name) => name.toLowerCase()));
  return mentionNames(mail.body).some((name) => lower.has(name.toLowerCase())) ? "mention" : null;
}

/**
 * Mail that needs the person and was not in the last look; the first look only remembers. A digest
 * item still held for 08:00 is not looked at yet, so it buzzes once it is released.
 */
export function newMailForMe(input: {
  readonly room: PushMail;
  readonly seen: ReadonlyArray<string> | null;
  readonly now: number;
}): { readonly fresh: ReadonlyArray<ZmMail>; readonly seen: ReadonlyArray<string> } {
  const seen = input.room.mail
    .filter((mail) => mail.held_until === undefined || Date.parse(mail.held_until) <= input.now)
    .map((mail) => mail.id);
  if (input.seen === null) return { fresh: [], seen };
  const looked = new Set(seen);
  const before = new Set(input.seen);
  return {
    fresh: input.room.mail
      .filter(
        (mail) =>
          looked.has(mail.id) &&
          !before.has(mail.id) &&
          mailReason(mail, input.room.names) !== null,
      )
      .sort((left, right) => left.created.localeCompare(right.created)),
    seen,
  };
}

const CHAT_LINK = "/chat";
const DECISIONS_LINK = "/decisions";

const mailLink = (environmentId: string, mail: ZmMail, reason: MailReason) => {
  if (mail.ref?.startsWith("bd:"))
    return `/issues/${encodeURIComponent(environmentId)}/${encodeURIComponent(mail.ref.slice(3))}`;
  // The recipient's conversation with a teammate is keyed by the teammate's address.
  if (reason === "direct") {
    const chat = mailGroupId(mail) ?? mail.from;
    return `${CHAT_LINK}/${encodeURIComponent(environmentId)}/${encodeURIComponent(chat)}`;
  }
  return CHAT_LINK;
};

const chatTitle = (mail: ZmMail, reason: MailReason) => {
  if (reason === "nudge") return `Urgent from ${speaker(mail.from)}`;
  if (reason === "direct") {
    const others = (mail.members ?? []).filter(
      (address) => address !== mail.from && address !== (mail.to ?? mail.recipient),
    );
    if (others.length > 0) return `${speaker(mail.from)} to you and ${nameList(others)}`;
    return speaker(mail.from) || mail.from;
  }
  return `${speaker(mail.from)} mentioned you`;
};

/**
 * On every phone: one notification per new chat message and per news item, or one summary for
 * each kind when many land at once; released digest items always as one morning notification.
 */
export function mailPushMessages(
  fresh: ReadonlyArray<ZmMail>,
  names: ReadonlyArray<string>,
  devices: ReadonlyArray<PushDevice>,
): ReadonlyArray<ExpoMessage> {
  if (fresh.length === 0) return [];
  const byReason = (wanted: ReadonlyArray<MailReason>) =>
    fresh.filter((mail) => wanted.includes(mailReason(mail, names)!));
  const chat = byReason(["nudge", "direct", "mention"]);
  const news = byReason(["news"]);
  const digest = byReason(["digest"]);
  return devices.flatMap((device): ReadonlyArray<ExpoMessage> => {
    const base = { to: device.token, sound: "default", priority: "high" } as const;
    const one = (title: string, body: string, deepLink: string): ExpoMessage => ({
      ...base,
      title,
      body: clip(body),
      data: { deepLink },
    });
    return [
      ...(chat.length > MAX_SEPARATE
        ? [one("Team chat", `${chat.length} new messages need you.`, CHAT_LINK)]
        : chat.map((mail) => {
            const reason = mailReason(mail, names)!;
            return one(
              chatTitle(mail, reason),
              mail.body,
              mailLink(device.environmentId, mail, reason),
            );
          })),
      ...(news.length > MAX_SEPARATE
        ? [one("News for you", `${news.length} new items in Decisions.`, DECISIONS_LINK)]
        : news.map((mail) => one(`News from ${speaker(mail.from)}`, mail.body, DECISIONS_LINK))),
      ...(digest.length === 0
        ? []
        : [
            one(
              "Morning digest",
              digest.length === 1
                ? digest[0]!.body
                : `${digest.length} items are waiting in Decisions.`,
              DECISIONS_LINK,
            ),
          ]),
    ];
  });
}

/** Tokens Expo reports as gone: the app was removed or the phone turned notifications off. */
export function deadTokens(
  messages: ReadonlyArray<ExpoMessage>,
  tickets: ReadonlyArray<ExpoTicket>,
): ReadonlyArray<string> {
  return messages
    .filter((_, index) => tickets[index]?.details?.error === "DeviceNotRegistered")
    .map((message) => message.to);
}

const sendViaExpo = Effect.fn("zm.push.sendViaExpo")(
  function* (messages: ReadonlyArray<ExpoMessage>) {
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
    const response = yield* client.execute(
      HttpClientRequest.post(EXPO_PUSH_URL).pipe(
        HttpClientRequest.setHeader("accept", "application/json"),
        HttpClientRequest.bodyJsonUnsafe(messages),
      ),
    );
    return (yield* HttpClientResponse.schemaBodyJson(ExpoSendResult)(response)).data;
  },
  Effect.provide(FetchHttpClient.layer),
  Effect.mapError(
    (cause) =>
      new ZmError({ reason: "command_failed", message: `Expo push failed: ${cause.message}` }),
  ),
);

export const pushStorePath = (home: string) =>
  NodePath.join(NodePath.resolve(home), "zm", "push.json");

/**
 * The registered phones and the last looks, in one file. `listDecisions` is the same read the
 * Decisions surface makes, `listMail` the Team chat room; `send` defaults to Expo's push service.
 */
export const makePush = Effect.fn("zm.makePush")(function* (options: {
  readonly home: string;
  readonly listDecisions: Effect.Effect<ZmDecisionList, ZmError>;
  readonly listMail: Effect.Effect<PushMail, ZmError>;
  readonly send?: (
    messages: ReadonlyArray<ExpoMessage>,
  ) => Effect.Effect<ReadonlyArray<ExpoTicket>, ZmError>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = pushStorePath(options.home);
  const send = options.send ?? sendViaExpo;
  const lock = yield* Semaphore.make(1);
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(PushStore));
  const encode = Schema.encodeEffect(Schema.fromJsonString(PushStore));
  const fileError = (cause: { readonly message: string }) =>
    new ZmError({ reason: "command_failed", message: `Mezze's push file: ${cause.message}` });

  const load = Effect.fn("zm.push.load")(function* () {
    if (!(yield* fs.exists(path))) return EMPTY;
    // A file this version cannot read starts over: the phone registers again on its next open.
    return yield* decode(yield* fs.readFileString(path)).pipe(Effect.orElseSucceed(() => EMPTY));
  }, Effect.mapError(fileError));

  const save = Effect.fn("zm.push.save")(function* (store: PushStore) {
    const temp = `${path}.${process.pid}.tmp`;
    yield* fs.makeDirectory(NodePath.dirname(path), { recursive: true, mode: 0o700 });
    yield* fs.writeFileString(temp, `${yield* encode(store)}\n`, { mode: 0o600 });
    yield* fs.rename(temp, path);
  }, Effect.mapError(fileError));

  const update = (change: (store: PushStore) => PushStore) =>
    lock.withPermits(1)(Effect.flatMap(load(), (store) => save(change(store))));

  const register = Effect.fn("zm.push.register")(function* (device: PushDevice) {
    yield* update((store) => ({
      ...store,
      devices: [...store.devices.filter((entry) => entry.token !== device.token), device],
    }));
    return {};
  });

  /** One look: notify about new asks and mail, remember what was there, drop phones that are gone. */
  const tick = Effect.fn("zm.push.tick")(function* () {
    const store = yield* load();
    if (store.devices.length === 0) return;
    const looked = yield* Effect.all(
      {
        list: options.listDecisions,
        // A room that cannot be read this time leaves its last look as it was; asks still go out.
        room: options.listMail.pipe(Effect.orElseSucceed(() => null)),
      },
      { concurrency: 2 },
    ).pipe(
      // No zm on this machine: nothing to notify, and nothing worth a log line every look.
      Effect.catchIf(
        (error) => error.reason === "not_installed",
        () => Effect.undefined,
      ),
    );
    if (looked === undefined) return;
    const { list, room } = looked;
    const asks = newAskGroups({
      decisions: list.decisions,
      reader: list.reader ?? [],
      readerPerson: list.readerPerson,
      seen: store.seen,
    });
    const mail =
      room === null
        ? { fresh: [], seen: store.seenMail ?? null }
        : newMailForMe({
            room,
            seen: store.seenMail ?? null,
            now: yield* Clock.currentTimeMillis,
          });
    // News about the work a new ask is about buzzes once, as the ask.
    const askedAbout = new Set(
      asks.fresh.flatMap((group) =>
        [group.primary, ...group.duplicates].flatMap((entry) => entry.ask?.subject?.work ?? []),
      ),
    );
    const freshMail = mail.fresh.filter(
      (entry) =>
        entry.for_you === undefined ||
        (store.seenNews === true && (entry.ref === undefined || !askedAbout.has(entry.ref))),
    );
    const messages = [
      ...pushMessages(asks.fresh, store.devices),
      ...mailPushMessages(freshMail, room?.names ?? [], store.devices),
    ];
    const gone = messages.length === 0 ? [] : deadTokens(messages, yield* send(messages));
    yield* update((latest) => ({
      ...latest,
      // A partial read can add ids but cannot prove that any old id left the inbox.
      seen:
        list.skipped?.length || list.behind?.length
          ? [...new Set([...(store.seen ?? []), ...asks.seen])]
          : asks.seen,
      seenMail: mail.seen,
      ...(room === null ? {} : { seenNews: true as const }),
      devices: latest.devices.filter((device) => !gone.includes(device.token)),
    }));
  });

  return { register, tick };
});
