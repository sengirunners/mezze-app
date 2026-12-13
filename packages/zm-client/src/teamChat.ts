// oxlint-disable effecttsgo/global-date -- Local calendar days and clock labels for chat views, outside an Effect runtime.
import { type MediaLink, mediaLink } from "./media.ts";
import type { ZmMail, ZmTeamChannel, ZmTeamMail, ZmTeamPostInput } from "./schema.ts";

/** How Team chat names an address: a person, everyone, or the machine an agent runs on. */
export function speaker(address: string): string {
  if (address.startsWith("human:")) return address.slice("human:".length);
  if (address === "owners") return "Everyone";
  if (address.startsWith("machine:")) return address.slice("machine:".length);
  return address.split("/")[0] ?? address;
}

const isPersonAddress = (address: string) => address.startsWith("human:");

const GROUP = "group:";

/** A conversation with several people is its member set: `group:` and the sorted addresses. */
export const groupId = (members: readonly string[]) => GROUP + [...members].sort().join(",");

const isGroupMail = (mail: ZmMail) => (mail.members?.length ?? 0) > 0;

/** The conversation of mail to several people, by its member set; none for other mail. */
export const mailGroupId = (mail: ZmMail): string | undefined =>
  mail.members !== undefined && isGroupMail(mail) ? groupId(mail.members) : undefined;

/** The most mail the server sends per conversation; a full one may have lost its start. */
export const ROOM_LIMIT = 150;

/** A chat with one teammate or with several, not a project room or Updates. */
export const isPeopleChat = (id: string) => isPersonAddress(id) || id.startsWith(GROUP);

/** Everyone in a chat with people, you included; a teammate's chat is the two of you. */
export function chatMembers(id: string, me: string | undefined): readonly string[] {
  if (id.startsWith(GROUP)) return id.slice(GROUP.length).split(",");
  if (!isPersonAddress(id)) return [];
  return me === undefined ? [id] : [id, me].sort();
}

/** Who a fresh message in a chat goes to: the teammate, or everyone else in the group. */
export function chatRecipients(id: string, me: string | undefined): string | string[] | undefined {
  if (isPersonAddress(id)) return id;
  const others = chatMembers(id, me).filter((address) => address !== me);
  return others.length > 1 ? others : others[0];
}

/** "bea", "vida and cyd", "bea, vida and cyd". */
export const nameList = (addresses: readonly string[]) => {
  const names = addresses.map(speaker);
  return names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
};

/** A chat's row title: the teammate, or the others in the group, "bea, vida". */
export function peopleTitle(id: string, me: string | undefined): string {
  if (!id.startsWith(GROUP)) return speaker(id);
  return chatMembers(id, me)
    .filter((address) => address !== me)
    .map(speaker)
    .join(", ");
}

/** The chat that New message's "To:" opens: the one teammate's, else the group's (null before zm says who you are). */
export function chatWith(people: readonly string[], me: string | undefined): string | null {
  const others = [...new Set(people)].filter((address) => address !== me);
  const [only] = others;
  if (only === undefined || (others.length > 1 && me === undefined)) return null;
  return others.length === 1 || me === undefined ? only : groupId([me, ...others]);
}

export interface RoomMessage {
  readonly mail: ZmTeamMail;
  /** The mail this one answers, when it is in the room. */
  readonly parent: ZmTeamMail | undefined;
}

/**
 * The room as a messages app draws it: a centred time stamp where the conversation picks up
 * again, a "new" divider, and runs of bubbles from one sender. `mine` bubbles sit on the right;
 * `nudge` runs are an agent's rare urgent note, drawn apart from people.
 */
export type RoomItem =
  | { readonly kind: "time"; readonly key: string; readonly at: string }
  | { readonly kind: "new"; readonly key: string }
  | {
      readonly kind: "group";
      readonly key: string;
      readonly from: string;
      readonly mine: boolean;
      readonly nudge: boolean;
      readonly messages: readonly RoomMessage[];
    };

// Consecutive mail from one sender reads as one run within this gap.
const GROUP_GAP_MS = 10 * 60_000;
// A time stamp shows only where the room went quiet this long, or on a new day.
const STAMP_GAP_MS = 60 * 60_000;

const localDay = (iso: string) => {
  const date = new Date(iso);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
};

// Agents group by machine: a box's sessions speak as one voice in the room.
const senderKey = (from: string) => (isPersonAddress(from) ? from : speaker(from));

const isNudge = (mail: ZmTeamMail) => mail.kind === "nudge";

/** zm trims trailing zeros from a time (`…:00Z`, `…:00.12Z`), so times compare as milliseconds, never as text. */
const createdMs = (mail: ZmTeamMail) => Date.parse(mail.created);
const newestFirst = (left: ZmTeamMail, right: ZmTeamMail) => createdMs(right) - createdMs(left);
const oldestFirst = (left: ZmTeamMail, right: ZmTeamMail) => createdMs(left) - createdMs(right);

export const isUnread = (mail: ZmTeamMail, me: string | undefined, since: SeenMark | undefined) => {
  const seen = since === undefined ? undefined : markMs(since);
  return seen !== undefined && mail.from !== me && createdMs(mail) > seen;
};

/** The room oldest first; `since` places the "new" divider (none on a first visit). */
export function roomItems(
  mail: readonly ZmTeamMail[],
  options: { readonly me: string | undefined; readonly since: SeenMark | undefined },
): RoomItem[] {
  const byId = new Map(mail.map((entry) => [entry.id, entry]));
  const sorted = [...mail].sort(oldestFirst);
  const items: RoomItem[] = [];
  let group: { from: string; nudge: boolean; messages: RoomMessage[] } | null = null;
  let last: string | null = null;
  let dividerPlaced = false;
  for (const entry of sorted) {
    let breakGroup = false;
    if (
      last === null ||
      localDay(last) !== localDay(entry.created) ||
      Date.parse(entry.created) - Date.parse(last) >= STAMP_GAP_MS
    ) {
      items.push({ kind: "time", key: `time:${entry.id}`, at: entry.created });
      breakGroup = true;
    }
    if (!dividerPlaced && isUnread(entry, options.me, options.since)) {
      dividerPlaced = true;
      items.push({ kind: "new", key: "new" });
      breakGroup = true;
    }
    const from = senderKey(entry.from);
    const nudge = isNudge(entry);
    const message = {
      mail: entry,
      parent: entry.reply_to === undefined ? undefined : byId.get(entry.reply_to),
    };
    const gap = last === null ? 0 : Date.parse(entry.created) - Date.parse(last);
    last = entry.created;
    if (
      !breakGroup &&
      group !== null &&
      group.from === from &&
      group.nudge === nudge &&
      gap <= GROUP_GAP_MS
    ) {
      group.messages.push(message);
      continue;
    }
    group = { from, nudge, messages: [message] };
    items.push({
      kind: "group",
      key: entry.id,
      from: entry.from,
      mine: entry.from === options.me,
      nudge,
      messages: group.messages,
    });
  }
  return items;
}

/** "Today", "Yesterday", a weekday within the week, else a date. */
export function dayLabel(iso: string, now: Date): string {
  const date = new Date(iso);
  const startOf = (value: Date) =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(date)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days > 1 && days < 7) return date.toLocaleDateString(undefined, { weekday: "long" });
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** A centred time stamp: "Today 4:35 PM", "Tuesday 9:02 AM". */
export const stampLabel = (iso: string, now: Date) => `${dayLabel(iso, now)} ${clock(iso)}`;

/** A conversation row's time: the clock today, else the day. */
export function rowLabel(iso: string, now: Date): string {
  const day = dayLabel(iso, now);
  return day === "Today" ? clock(iso) : day;
}

/** `at` is the part's offset in the body: a stable key. */
export type MessagePart =
  | { readonly kind: "text"; readonly at: number; readonly text: string }
  | { readonly kind: "issue"; readonly at: number; readonly id: string }
  | {
      readonly kind: "url";
      readonly at: number;
      readonly url: string;
      readonly media?: MediaLink;
    };

const urlPart = (at: number, url: string): MessagePart => {
  const media = mediaLink(url);
  return media ? { kind: "url", at, url, media } : { kind: "url", at, url };
};

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * An issue id's part after `<project slug>-`: either a digit in the hash or a `.n` child suffix,
 * so `zm-client` and `harbor-micro` stay text.
 */
export const ISSUE_ID_HASH = String.raw`(?:[a-z0-9]*\d[a-z0-9]*(?:\.\d+)*|[a-z0-9]{3,}(?:\.\d+)+)`;

/** Splits a body into text, links and issue ids (`<project slug>-<ISSUE_ID_HASH>`). */
export function messageParts(text: string, prefixes: readonly string[]): MessagePart[] {
  const issue =
    prefixes.length === 0 ? null : `(?:${prefixes.map(escapeRegExp).join("|")})-${ISSUE_ID_HASH}`;
  const url = String.raw`https?://[^\s<>()"']+[^\s<>()"'.,;:!?]`;
  const pattern = new RegExp(
    issue === null ? `(${url})` : `(${url})|(?<![\\w/.-])(${issue})(?![\\w/-]|\\.\\d)`,
    "g",
  );
  const parts: MessagePart[] = [];
  let index = 0;
  for (const match of text.matchAll(pattern)) {
    const at = match.index;
    if (at > index) parts.push({ kind: "text", at: index, text: text.slice(index, at) });
    parts.push(
      match[1] === undefined
        ? { kind: "issue", at, id: match[2] ?? match[0] }
        : urlPart(at, match[1]),
    );
    index = match.index + match[0].length;
  }
  if (index < text.length) parts.push({ kind: "text", at: index, text: text.slice(index) });
  return parts;
}

/** Whether `id` is exactly one issue id of these projects. */
export function isIssueId(id: string, prefixes: readonly string[]): boolean {
  const parts = messageParts(id, prefixes);
  return parts.length === 1 && parts[0]?.kind === "issue";
}

/**
 * Who a reply reaches. Mail to everyone is answered to everyone, threaded; anything else goes
 * back to its sender alone, so a direct note never turns public. Your own direct mail: no reply.
 */
export function replyRoute(mail: ZmTeamMail, me: string | undefined): "everyone" | "sender" | null {
  if (mail.to === "owners" || isGroupMail(mail)) return "everyone";
  return mail.from === me ? null : "sender";
}

/**
 * The scope a reply needs: zm's reply (`sender`) for a group's mail or a direct note, a post
 * (`everyone`) for mail to everyone.
 */
export function replyScope(mail: ZmTeamMail, me: string | undefined): "everyone" | "sender" | null {
  const route = replyRoute(mail, me);
  return route !== null && isGroupMail(mail) ? "sender" : route;
}

/** Who a mail is to: what the sender wrote, else where zm delivered it. */
const addressee = (mail: ZmMail) => mail.to ?? mail.recipient;

/**
 * A teammate's note to you alone, which zm holds as a for-you item only you mark read (every
 * person-to-person note but an ask's). Never mail to everyone, a nudge, or your own.
 */
export function isTeammateNote(mail: ZmMail, isMe: (address: string) => boolean): boolean {
  const to = addressee(mail);
  return (
    to !== undefined &&
    isMe(to) &&
    !isMe(mail.from) &&
    isPersonAddress(mail.from) &&
    (mail.kind ?? "note") === "note" &&
    mail.for_you !== undefined
  );
}

/** Mail that opening a chat marks read with zm's Got it: teammates' notes to you, still unread. */
export function readableIds(mail: readonly ZmTeamMail[], me: string | undefined): string[] {
  if (me === undefined) return [];
  return mail
    .filter((entry) => isTeammateNote(entry, (address) => address === me))
    .filter((entry) => entry.acked_at === undefined)
    .map((entry) => entry.id);
}

export interface Receipt {
  readonly id: string;
  readonly readAt: string | undefined;
  /** In a group: the members who read their copy. */
  readonly readBy?: readonly string[];
}

/**
 * What your newest message to teammates shows under it: read once they opened it (their Got it
 * sets `acked_by` to them), else only sent. zm records nothing between the two.
 */
export function receipt(mail: readonly ZmTeamMail[], me: string | undefined): Receipt | null {
  const mine = mail
    .filter((entry) => {
      const to = addressee(entry);
      return (
        entry.from === me &&
        to !== undefined &&
        isPersonAddress(to) &&
        to !== me &&
        entry.kind !== "nudge"
      );
    })
    .reduce<ZmTeamMail | undefined>(
      (newest, entry) =>
        newest === undefined || createdMs(entry) > createdMs(newest) ? entry : newest,
      undefined,
    );
  if (mine === undefined) return null;
  if (isGroupMail(mine)) {
    return {
      id: mine.id,
      readAt: mine.read_by?.at(-1)?.at,
      readBy: (mine.read_by ?? []).map((entry) => entry.who),
    };
  }
  // zm records the taker under the address it delivered to.
  const read = mine.acked_at !== undefined && mine.acked_by === (mine.recipient ?? mine.to);
  return { id: mine.id, readAt: read ? mine.acked_at : undefined };
}

/** "Sent", "Read 4:35 PM"; in a group "Read by bea", "Read by 2". */
export function receiptText(status: Receipt, now: Date): string {
  if (status.readBy !== undefined) {
    const [first] = status.readBy;
    if (first === undefined) return "Sent";
    return status.readBy.length === 1
      ? `Read by ${speaker(first)}`
      : `Read by ${status.readBy.length}`;
  }
  return status.readAt === undefined ? "Sent" : `Read ${rowLabel(status.readAt, now)}`;
}

/**
 * Sends each mail's read once per screen; one whose send failed goes again on the next call, so
 * a retry waits for the reader to look again rather than every poll.
 */
export function readMarker(): (
  ids: readonly string[],
  send: (id: string) => Promise<boolean>,
) => void {
  const asked = new Set<string>();
  return (ids, send) => {
    for (const id of ids) {
      if (asked.has(id)) continue;
      asked.add(id);
      void send(id).then(
        (ok) => {
          if (!ok) asked.delete(id);
        },
        () => asked.delete(id),
      );
    }
  };
}

/** The newest `created` seen in a conversation: milliseconds, or the time a browser stored before marks were numbers. */
export type SeenMark = number | string;
/** Seen marks per conversation id. `all` is the old All room's. */
export type SeenMarks = Readonly<Record<string, SeenMark>>;

const markMs = (mark: SeenMark): number | undefined => {
  const value = typeof mark === "number" ? mark : Date.parse(mark);
  return Number.isFinite(value) ? value : undefined;
};

/** `room`'s own mark in milliseconds, without the All room's. */
export const ownMark = (marks: SeenMarks, room: string): number | undefined => {
  const mark = Object.hasOwn(marks, room) ? marks[room] : undefined;
  return mark === undefined ? undefined : markMs(mark);
};

/** Per conversation, the later mark in `a` and `b`, in milliseconds; a mark that is no time is dropped. */
export function mergeMarks(a: SeenMarks, b: SeenMarks): Record<string, number> {
  const merged = new Map<string, number>();
  for (const marks of [a, b]) {
    for (const [room, mark] of Object.entries(marks)) {
      const value = markMs(mark);
      if (value !== undefined && value > (merged.get(room) ?? -Infinity)) merged.set(room, value);
    }
  }
  return Object.fromEntries(merged);
}

export const ALL_ROOMS = "all";

export const isOwnersMail = (mail: ZmTeamMail) => mail.to === "owners";

/**
 * The conversation a mail belongs to: its member set for mail to several people, a teammate's
 * address for mail between you and them, in any project; otherwise its project's id (everyone on
 * it, and agents' nudges).
 */
export function conversationId(mail: ZmTeamMail, me: string | undefined): string {
  const group = mailGroupId(mail);
  if (group !== undefined) return group;
  const to = addressee(mail);
  if (me !== undefined && to !== undefined && !isOwnersMail(mail) && mail.kind !== "nudge") {
    if (mail.from === me && isPersonAddress(to)) return to;
    if (to === me && isPersonAddress(mail.from)) return mail.from;
  }
  return mail.project ?? "";
}

export interface Conversation {
  /** A project id, a teammate's `human:` address, a group's id, or `updates`; also its seen-mark key. */
  readonly id: string;
  readonly title: string;
  /** Newest first. */
  readonly mail: readonly ZmTeamMail[];
  readonly unread: number;
}

/**
 * The report a mail answers: the topmost report among it and its reply_to ancestors in `byId`,
 * with zm's `thread` bridging a gap in the chain; undefined when none of them is a report.
 */
export function reportHead(
  mail: ZmMail,
  byId: ReadonlyMap<string, ZmMail>,
  isReport: (mail: ZmMail) => boolean,
): string | undefined {
  const seen = new Set<string>();
  let head: string | undefined;
  let current: ZmMail | undefined = mail;
  while (current !== undefined && !seen.has(current.id)) {
    seen.add(current.id);
    if (isReport(current)) head = current.id;
    const parent: ZmMail | undefined =
      current.reply_to === undefined ? undefined : byId.get(current.reply_to);
    current = parent ?? (current.thread === undefined ? undefined : byId.get(current.thread));
  }
  return head;
}

/** A person's post in #agents: zm's announce to every session on the project. */
export const isPost = (mail: Pick<ZmMail, "kind" | "from">) =>
  mail.kind === "announce" && mail.from.startsWith("human:");

const isCardHead = (mail: ZmMail) => mail.kind === "report" || isPost(mail);

export const UPDATES = "updates";
export const REQUESTS = "requests";

/** A report and the replies under it, oldest first. */
export interface UpdateCard {
  readonly report: ZmTeamMail;
  readonly replies: readonly ZmTeamMail[];
  /** Project ids: one report sent to everyone on several projects is one card. */
  readonly projects: readonly string[];
}

/** Agents' reports as one conversation: silent, so it never counts toward the badge. */
export interface Updates extends Conversation {
  /** Agents' and jobs' reports, newest first; `mail` holds only theirs. */
  readonly cards: readonly UpdateCard[];
  /** zm's own notices (sign-ins, held cards, machine checks), newest first, kept apart. */
  readonly notices: readonly UpdateCard[];
}

/** `machine:<m>` is the address the zm daemon itself mails from (its notices); agents never use it. */
export const isZmAddress = (address: string | undefined) =>
  address?.startsWith("machine:") ?? false;

// A card headed by my reply (its notice fell out of the window) is still zm's, by whom it went to.
const isZmNotice = (card: UpdateCard) =>
  isZmAddress(card.report.from) ||
  (card.report.kind !== "report" && isZmAddress(card.report.recipient ?? card.report.to));

// A job that posts the same report to several projects or people does so within moments.
const SAME_REPORT_MS = 10 * 60_000;

/**
 * Groups reports with their replies (a reply whose report is not loaded heads its own card), and
 * one sender's identical report to several projects or people into one card.
 */
export function updateCards(mail: readonly ZmTeamMail[]): UpdateCard[] {
  const byId = new Map(mail.map((entry) => [entry.id, entry]));
  const threads = new Map<string, ZmTeamMail[]>();
  for (const entry of mail) {
    const head = reportHead(entry, byId, isCardHead) ?? entry.id;
    threads.set(head, [...(threads.get(head) ?? []), entry]);
  }
  const heads = [...threads]
    .flatMap(([head, entries]) => {
      const report = byId.get(head) ?? entries[0];
      return report === undefined
        ? []
        : [{ report, replies: entries.filter((entry) => entry !== report) }];
    })
    .sort((left, right) => oldestFirst(left.report, right.report));
  const cards: { report: ZmTeamMail; replies: ZmTeamMail[]; projects: string[] }[] = [];
  for (const { report, replies } of heads) {
    const same = cards.find(
      (card) =>
        card.report.from === report.from &&
        card.report.body === report.body &&
        (card.report.to !== report.to || card.report.project !== report.project) &&
        Date.parse(report.created) - Date.parse(card.report.created) <= SAME_REPORT_MS,
    );
    if (same === undefined) {
      cards.push({
        report,
        replies: [...replies],
        projects: report.project === undefined ? [] : [report.project],
      });
      continue;
    }
    // The copy to everyone is the one a reply reaches teammates through.
    if (report.to === "owners" && same.report.to !== "owners") same.report = report;
    same.replies.push(...replies);
    if (report.project !== undefined && !same.projects.includes(report.project))
      same.projects.push(report.project);
  }
  return cards
    .map((card) => ({ ...card, replies: card.replies.sort(oldestFirst) }))
    .sort((left, right) => newestFirst(left.report, right.report));
}

/**
 * The mail a card's reply answers: a report's agent; under a person's post, the newest reply from
 * someone else, else the post's author when that is not you. Your post with no answers has none.
 */
export function replyTarget(card: UpdateCard, me: string | undefined): ZmTeamMail | undefined {
  if (!isPost(card.report)) return card.report;
  // Without knowing who you are, your own reply could be the one answered.
  if (me === undefined) return undefined;
  const answer = card.replies.findLast((entry) => entry.from !== me);
  return answer ?? (card.report.from === me ? undefined : card.report);
}

/** One line in Updates for zm's notices: the newest about one thing, and how many came before. */
export interface NoticeLine {
  readonly mail: ZmTeamMail;
  readonly earlier: number;
  readonly projects: readonly string[];
}

/**
 * zm's notices (newest first) as one line each: notices zm filed about the same thing (its `ref`,
 * a work item) fold into the newest. A notice without a `ref` is its own line.
 */
export function noticeLines(notices: readonly UpdateCard[]): NoticeLine[] {
  const lines: { mail: ZmTeamMail; earlier: number; projects: string[] }[] = [];
  const byRef = new Map<string, (typeof lines)[number]>();
  for (const card of notices) {
    const ref = card.report.ref;
    const line = ref === undefined ? undefined : byRef.get(ref);
    if (line === undefined) {
      const next = { mail: card.report, earlier: 0, projects: [...card.projects] };
      lines.push(next);
      if (ref !== undefined) byRef.set(ref, next);
      continue;
    }
    line.earlier += 1;
    for (const project of card.projects)
      if (!line.projects.includes(project)) line.projects.push(project);
  }
  return lines;
}

export interface ConversationList {
  readonly updates: Updates;
  readonly projects: readonly Conversation[];
  readonly people: readonly Conversation[];
  /** Teammates who wrote to you and you never wrote back, newest first. */
  readonly requests: readonly Conversation[];
}

/**
 * Team chat's list: Updates pinned first, every project pinned in the projects' order, then each
 * teammate you have written to and each group you are in, the latest first. A teammate you never wrote to waits in Requests
 * until you answer.
 */
export function conversations(
  mail: readonly ZmTeamMail[],
  options: {
    readonly me: string | undefined;
    readonly projects: readonly { readonly id: string; readonly slug: string }[];
    readonly marks: SeenMarks;
    readonly updates?: readonly ZmTeamMail[];
  },
): ConversationList {
  const byId = new Map<string, ZmTeamMail[]>();
  for (const entry of mail) {
    const id = conversationId(entry, options.me);
    byId.set(id, [...(byId.get(id) ?? []), entry]);
  }
  const make = (
    id: string,
    title: string,
    entries: readonly ZmTeamMail[] = byId.get(id) ?? [],
  ): Conversation => {
    const items = [...entries].sort(newestFirst);
    const since = seenSince(options.marks, id);
    return {
      id,
      title,
      mail: items,
      unread: items.filter((entry) => isUnread(entry, options.me, since)).length,
    };
  };
  const allCards = updateCards(options.updates ?? []);
  const cards = allCards.filter((card) => !isZmNotice(card));
  const updates = make(
    UPDATES,
    "Updates",
    cards.flatMap((card) => [card.report, ...card.replies]),
  );
  const chats = [...byId.keys()]
    .filter(isPeopleChat)
    .map((id) => make(id, peopleTitle(id, options.me)))
    .sort(
      (left, right) =>
        (right.mail[0] ? createdMs(right.mail[0]) : 0) -
        (left.mail[0] ? createdMs(left.mail[0]) : 0),
    );
  // A group you are in is never a stranger's request.
  const wrote = (chat: Conversation) =>
    !isPersonAddress(chat.id) || chat.mail.some((entry) => entry.from === options.me);
  return {
    updates: { ...updates, cards, notices: allCards.filter(isZmNotice) },
    projects: options.projects.map((project) => make(project.id, project.slug)),
    people: chats.filter(wrote),
    requests: chats.filter((chat) => !wrote(chat)),
  };
}

/** The conversation `id` names in the list, Updates and Requests' chats included. */
export const findConversation = (list: ConversationList, id: string): Conversation | undefined =>
  [list.updates, ...list.projects, ...list.people, ...list.requests].find((chat) => chat.id === id);

const CHANNEL = "ch:";
/** Every project's implied channels: agents' reports and nudges, and people's mail to everyone. */
const AGENTS_CHANNEL = "agents";
const GENERAL_CHANNEL = "general";

/** A channel's conversation id and read-mark key: `ch:<project id>/<name>`. */
export const channelId = (project: string, name: string) => `${CHANNEL}${project}/${name}`;

/** The project id and name in a channel's id; undefined for any other conversation. */
export function channelOf(
  id: string,
): { readonly project: string; readonly name: string } | undefined {
  if (!id.startsWith(CHANNEL)) return undefined;
  // A channel name is a slug; a project id may hold a slash.
  const slash = id.lastIndexOf("/");
  if (slash <= CHANNEL.length || slash === id.length - 1) return undefined;
  return { project: id.slice(CHANNEL.length, slash), name: id.slice(slash + 1) };
}

/** A post in a created channel and the replies under it, oldest first. */
export interface ChannelThread {
  readonly post: ZmTeamMail;
  readonly replies: readonly ZmTeamMail[];
}

/** A channel a person created: its posts as threads, the one with the newest activity first. */
export interface CreatedChannel extends Conversation {
  readonly name: string;
  readonly purpose: string | undefined;
  readonly archived: boolean;
  readonly threads: readonly ChannelThread[];
}

/**
 * Posts with their replies as one thread each: a mail whose parent is not loaded heads its own, and
 * zm's `thread` bridges a gap in the reply chain. Threads sort by their newest mail, newest first.
 */
export function channelThreads(mail: readonly ZmTeamMail[]): ChannelThread[] {
  const byId = new Map<string, ZmMail>(mail.map((entry) => [entry.id, entry]));
  const groups = new Map<string, ZmTeamMail[]>();
  for (const entry of mail) {
    const head = reportHead(entry, byId, (candidate) => !loadedParent(candidate, byId)) ?? entry.id;
    groups.set(head, [...(groups.get(head) ?? []), entry]);
  }
  return [...groups]
    .flatMap(([head, entries]) => {
      const post = entries.find((entry) => entry.id === head) ?? entries[0];
      if (post === undefined) return [];
      const replies = entries.filter((entry) => entry !== post).sort(oldestFirst);
      return [{ post, replies, latest: (replies.at(-1) ?? post).created }];
    })
    .sort((left, right) => right.latest.localeCompare(left.latest))
    .map(({ post, replies }) => ({ post, replies }));
}

const loadedParent = (mail: ZmMail, byId: ReadonlyMap<string, ZmMail>) =>
  mail.reply_to !== undefined && byId.has(mail.reply_to);

/** One project's group in Team chat's list. */
export interface ProjectChannels {
  /** The project's id. */
  readonly id: string;
  readonly title: string;
  /** Agents' reports to everyone on the project and their nudges: silent, like All updates. */
  readonly agents: Updates;
  /** People's mail to everyone on the project: it counts unread. */
  readonly general: Conversation;
  /** Channels people created in this project, by name; archived ones last. */
  readonly created: readonly CreatedChannel[];
}

export interface ChannelList {
  /** All updates: every project's `#agents`, reports sent to you, and zm's notices. */
  readonly updates: Updates;
  readonly projects: readonly ProjectChannels[];
  readonly people: readonly Conversation[];
  readonly requests: readonly Conversation[];
}

/**
 * Where unread starts in a conversation of the channel list. `#general` also honours its project
 * room's mark and `#agents` All updates', whichever is later: older clients still write those.
 */
export function channelSince(marks: SeenMarks, id: string): number | undefined {
  const own = seenSince(marks, id);
  const channel = channelOf(id);
  const legacy =
    channel === undefined
      ? undefined
      : ownMark(marks, channel.name === GENERAL_CHANNEL ? channel.project : UPDATES);
  if (own === undefined) return legacy;
  return legacy !== undefined && legacy > own ? legacy : own;
}

/** Marking a conversation read on zm: `#general` also marks its project room, which older clients read. */
export const markConvs = (conv: string): readonly string[] => {
  const channel = channelOf(conv);
  return channel?.name === GENERAL_CHANNEL ? [conv, channel.project] : [conv];
};

/**
 * Team chat's list as channels: All updates first, then each project in the projects' order with
 * `#agents` and `#general`, then chats with teammates and Requests as `conversations` makes them.
 * `#general` reads its project room's old mark and `#agents` All updates', whichever is later, so
 * nothing turns unread when the room splits.
 */
export function channelList(
  mail: readonly ZmTeamMail[],
  options: Parameters<typeof conversations>[1] & {
    /** Created channels from zm, with their mail. */
    readonly channels?: readonly ZmTeamChannel[];
  },
): ChannelList {
  const rooms = conversations(mail, { ...options, updates: [] });
  const updates = options.updates ?? [];
  const inUpdates = new Set(updates.map((entry) => entry.id));
  const nudges = rooms.projects.flatMap((room) =>
    room.mail.filter((entry) => isNudge(entry) && !inUpdates.has(entry.id)),
  );
  const all = updateCards([...updates, ...nudges]);
  const cards = all.filter((card) => !isZmNotice(card));
  const silent = (
    id: string,
    title: string,
    shown: readonly UpdateCard[],
    notices: readonly UpdateCard[],
    since: number | undefined,
  ): Updates => {
    const items = shown.flatMap((card) => [card.report, ...card.replies]).sort(newestFirst);
    return {
      id,
      title,
      mail: items,
      unread: items.filter((entry) => isUnread(entry, options.me, since)).length,
      cards: shown,
      notices,
    };
  };
  return {
    updates: silent(
      UPDATES,
      "All updates",
      cards,
      all.filter(isZmNotice),
      seenSince(options.marks, UPDATES),
    ),
    projects: rooms.projects.map((room) => {
      const agents = channelId(room.id, AGENTS_CHANNEL);
      const general = channelId(room.id, GENERAL_CHANNEL);
      const people = room.mail.filter((entry) => !isNudge(entry));
      const since = channelSince(options.marks, general);
      const slug = options.projects.find((entry) => entry.id === room.id)?.slug;
      const created = (options.channels ?? [])
        .filter((channel) => slug !== undefined && channel.project === slug)
        .map((channel): CreatedChannel => {
          const id = channelId(room.id, channel.name);
          const items = [...channel.mail].sort(newestFirst);
          const seen = channelSince(options.marks, id);
          return {
            id,
            title: `#${channel.name}`,
            name: channel.name,
            purpose: channel.purpose,
            archived: channel.archived !== undefined,
            mail: items,
            unread: items.filter((entry) => isUnread(entry, options.me, seen)).length,
            threads: channelThreads(items),
          };
        })
        .sort(
          (left, right) =>
            Number(left.archived) - Number(right.archived) || left.name.localeCompare(right.name),
        );
      return {
        id: room.id,
        created,
        title: room.title,
        agents: silent(
          agents,
          `#${AGENTS_CHANNEL}`,
          // A report sent to you alone has no project in the list's sense: All updates only.
          cards.filter(
            (card) =>
              card.projects.includes(room.id) &&
              (card.report.to === "owners" || isNudge(card.report) || isPost(card.report)),
          ),
          [],
          channelSince(options.marks, agents),
        ),
        general: {
          id: general,
          title: `#${GENERAL_CHANNEL}`,
          mail: people,
          unread: people.filter((entry) => isUnread(entry, options.me, since)).length,
        },
      };
    }),
    people: rooms.people,
    requests: rooms.requests,
  };
}

/** The conversation `id` names in the channel list: All updates, a channel, or a chat. */
export const findChannel = (list: ChannelList, id: string): Conversation | undefined =>
  [
    list.updates,
    ...list.projects.flatMap((project) => [project.agents, project.general, ...project.created]),
    ...list.people,
    ...list.requests,
  ].find((chat) => chat.id === id);

/** The panel badge with channels: `#general` and your chats. `#agents` is silent; Requests wait. */
export const channelBadgeCount = (list: ChannelList): number =>
  [
    ...list.projects.flatMap((project) => [
      project.general,
      ...project.created.filter((channel) => !channel.archived),
    ]),
    ...list.people,
  ].reduce((sum, chat) => sum + chat.unread, 0);

/** The project zm files a conversation's read mark under: a room's or channel's own, else its newest mail's. */
export function markProject(
  chat: Conversation,
  projects: readonly { readonly id: string; readonly slug: string }[],
): string | undefined {
  const room = channelOf(chat.id)?.project ?? chat.id;
  const own = projects.find((project) => project.id === room);
  return (own ?? projects.find((project) => project.id === chat.mail[0]?.project))?.slug;
}

/** zm takes 1 to 100 marks in a request. */
const MARKS_PER_REQUEST = 100;
/** zm refuses a whole request with a conversation key over 200 bytes. */
const MAX_MARK_CONV_BYTES = 200;

/** A conversation whose mark zm can keep; any other stays this browser's own. */
export const zmMarkable = (conv: string): boolean =>
  conv !== "" && conv !== ALL_ROOMS && new TextEncoder().encode(conv).length <= MAX_MARK_CONV_BYTES;

/**
 * Local marks that are ahead of zm's, as one request per project: what a browser read before zm
 * kept marks reaches the other devices. The old All room's mark and a conversation that is not in
 * `list` have no project to go to and stay local.
 */
export function marksAheadOf(
  local: SeenMarks,
  server: Readonly<Record<string, number>>,
  list: ConversationList,
  projects: readonly { readonly id: string; readonly slug: string }[],
): {
  readonly project: string;
  readonly marks: { readonly conv: string; readonly upto_ms: number }[];
}[] {
  const byProject = new Map<string, { conv: string; upto_ms: number }[]>();
  for (const [conv, upto_ms] of Object.entries(mergeMarks(local, {}))) {
    if (!zmMarkable(conv) || upto_ms <= (server[conv] ?? 0)) continue;
    const chat =
      findConversation(list, conv) ??
      (channelOf(conv) === undefined ? undefined : { id: conv, title: "", mail: [], unread: 0 });
    const project = chat === undefined ? undefined : markProject(chat, projects);
    if (project !== undefined)
      byProject.set(project, [...(byProject.get(project) ?? []), { conv, upto_ms }]);
  }
  return [...byProject].flatMap(([project, marks]) =>
    Array.from({ length: Math.ceil(marks.length / MARKS_PER_REQUEST) }, (_, page) => ({
      project,
      marks: marks.slice(page * MARKS_PER_REQUEST, (page + 1) * MARKS_PER_REQUEST),
    })),
  );
}

/** A group that grew out of a smaller chat: who started it, who is new, and where earlier messages stay. */
export interface MemberChange {
  readonly by: string;
  readonly added: readonly string[];
  readonly earlier: Conversation;
}

/**
 * Adding people starts the bigger set's conversation (a group is its members). Derived: the
 * largest, then latest, chat whose members are a strict subset of this group's.
 */
export function memberChange(
  list: Pick<ConversationList, "people" | "requests">,
  chat: Conversation,
  me: string | undefined,
): MemberChange | null {
  const first = chat.mail.at(-1);
  // A full room may not reach back to the group's start.
  if (first === undefined || !chat.id.startsWith(GROUP) || chat.mail.length >= ROOM_LIMIT)
    return null;
  const members = new Set(chatMembers(chat.id, me));
  const earlier = [...list.people, ...list.requests]
    .filter((other) => {
      const theirs = chatMembers(other.id, me);
      return (
        other.id !== chat.id &&
        theirs.length < members.size &&
        theirs.length > 1 &&
        theirs.every((address) => members.has(address)) &&
        (other.mail.at(-1) === undefined || createdMs(other.mail.at(-1)!) < createdMs(first))
      );
    })
    .sort(
      (left, right) =>
        chatMembers(right.id, me).length - chatMembers(left.id, me).length ||
        (right.mail[0] === undefined ? 0 : createdMs(right.mail[0])) -
          (left.mail[0] === undefined ? 0 : createdMs(left.mail[0])),
    )[0];
  if (earlier === undefined) return null;
  const before = new Set(chatMembers(earlier.id, me));
  return { by: first.from, added: [...members].filter((address) => !before.has(address)), earlier };
}

/**
 * The system line above a grown group's first message. Only your own adding is certain: from
 * another member's side the same rows could mean they added you.
 */
export function memberChangeText(change: MemberChange, me: string | undefined): string {
  const stay = `Earlier messages stay in ${change.earlier.title}.`;
  return change.by === me ? `You added ${nameList(change.added)}. ${stay}` : stay;
}

/**
 * Who a run of bubbles is from, when the room needs saying: none in a chat with one teammate or
 * for your own in a group; "bea to you" for direct mail in a project room.
 */
export function runLabel(
  first: ZmTeamMail,
  options: { readonly mine: boolean; readonly me: string | undefined; readonly oneToOne: boolean },
): string | null {
  if (options.oneToOne) return null;
  if (isGroupMail(first)) return options.mine ? null : speaker(first.from);
  const to = addressee(first);
  const direct = to !== undefined && to !== "owners";
  if (options.mine) return direct ? `To ${speaker(to)}` : null;
  return `${speaker(first.from)}${direct ? (to === options.me ? " to you" : ` to ${speaker(to)}`) : ""}`;
}

/** The panel badge: unread in projects and your chats. Updates are silent; Requests wait. */
export const badgeCount = (list: ConversationList): number =>
  [...list.projects, ...list.people].reduce((sum, chat) => sum + chat.unread, 0);

// Bots that send under a person's identity; never a teammate to chat with.
const NOT_TEAMMATES = new Set(["human:zm-github"]);

/** People to start a chat with: the server's list and everyone in the room, but you. */
export function teammates(
  mail: readonly ZmTeamMail[],
  me: string | undefined,
  known: readonly string[] = [],
): string[] {
  const people = new Set<string>();
  for (const address of [...known, ...mail.flatMap((entry) => [entry.from, entry.to])]) {
    if (address !== undefined && isPersonAddress(address) && address !== me) {
      if (!NOT_TEAMMATES.has(address)) people.add(address);
    }
  }
  return [...people].sort();
}

const PERSON_NAME = /^[A-Za-z0-9._-]+$/;

/**
 * New message's "To:" choices: teammates whose name holds what was typed, then the typed name
 * itself. Any name zm knows a person by works, and zm refuses one it does not.
 */
export function recipientChoices(people: readonly string[], query: string): string[] {
  const typed = query
    .trim()
    .replace(/^@/, "")
    .replace(/^human:/, "");
  const matches = people.filter((address) =>
    speaker(address).toLowerCase().includes(typed.toLowerCase()),
  );
  // zm keeps addresses lower case, so a typed name keys the same chat as zm's members.
  const exact = `human:${typed.toLowerCase()}`;
  const known = matches.some((address) => address.toLowerCase() === exact);
  return PERSON_NAME.test(typed) && !known ? [...matches, exact] : matches;
}

/**
 * "To:" as typed or pasted: each name before a comma becomes a chip (its first choice, once); the
 * rest stays in the field.
 */
export function takeRecipients(
  people: readonly string[],
  picked: readonly string[],
  value: string,
): { readonly picked: readonly string[]; readonly query: string } {
  const parts = value.split(",");
  const query = parts.pop() ?? "";
  const next = [...picked];
  for (const part of parts) {
    const first = recipientChoices(people, part)[0];
    if (first !== undefined && !next.includes(first)) next.push(first);
  }
  return { picked: next, query: parts.length === 0 ? query : query.trimStart() };
}

/** An avatar's letters: the first two words' initials, else the name's first two letters. */
export function initials(name: string): string {
  const words = name.split(/[-_.\s]+/).filter(Boolean);
  if (words.length > 1) {
    return words
      .slice(0, 2)
      .map((word) => word[0]?.toUpperCase())
      .join("");
  }
  return name.slice(0, 1).toUpperCase() + name.slice(1, 2);
}

/** The project a new chat message to a teammate goes through: the chat's latest, else the first. */
export function personProject<P extends { readonly id: string }>(
  projects: readonly P[],
  chat: readonly ZmTeamMail[],
): P | undefined {
  return projectById(projects, chat[0]?.project) ?? projects[0];
}

/** Where unread starts in `room`: its own mark, or the All room's when that is later. */
export function seenSince(marks: SeenMarks, room: string): number | undefined {
  const own = ownMark(marks, room);
  const all = ownMark(marks, ALL_ROOMS);
  if (own === undefined) return all;
  return all !== undefined && all > own ? all : own;
}

/**
 * The names a comment @-mentions, each once: `@bea` and `@cyd.g`, not the `@` inside an email
 * address. Whether a name is a teammate is zm's call: mail to an unknown person is refused.
 */
export function mentionNames(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(/(?<![\w@.])@([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)/g)) {
    if (match[1] !== undefined) names.add(match[1]);
  }
  return [...names];
}

const projectById = <P extends { readonly id: string }>(
  projects: readonly P[],
  id: string | undefined,
) => projects.find((entry) => entry.id === id);

/**
 * The project a new message goes to: a threaded reply lands in its parent's; otherwise the
 * room's or channel's, the one picked, else the first.
 */
export function postProject<P extends { readonly id: string; readonly slug: string }>(
  projects: readonly P[],
  options: {
    readonly replyTo: ZmTeamMail | null;
    readonly room: string;
    readonly picked: string | null;
  },
): P | undefined {
  if (options.replyTo?.project !== undefined) return projectById(projects, options.replyTo.project);
  return (
    projectById(projects, channelOf(options.room)?.project ?? options.room) ??
    projects.find((entry) => entry.slug === options.picked) ??
    projects[0]
  );
}

/** What sending `body` does: answer its sender alone, or post to everyone in a project. */
export type ComposeTarget =
  | { readonly kind: "reply"; readonly input: { readonly id: string; readonly body: string } }
  | { readonly kind: "post"; readonly input: ZmTeamPostInput };

/** Null when there is nothing to send or nowhere to send it. */
export function composeTarget(options: {
  readonly body: string;
  readonly replyTo: ZmTeamMail | null;
  readonly me: string | undefined;
  readonly room: string;
  readonly projects: readonly { readonly id: string; readonly slug: string }[];
  readonly picked: string | null;
  /** The teammate's `human:` address in a chat with them alone, or everyone else in a group. */
  readonly to?: string | readonly string[];
}): ComposeTarget | null {
  const { body, replyTo } = options;
  if (body === "") return null;
  const route = replyTo === null ? "everyone" : replyRoute(replyTo, options.me);
  if (route === null) return null;
  // zm's reply to a group's mail reaches every other member.
  if (replyTo !== null && (route === "sender" || isGroupMail(replyTo))) {
    return { kind: "reply", input: { id: replyTo.id, body } };
  }
  const project = postProject(options.projects, options);
  if (project === undefined) return null;
  return {
    kind: "post",
    input: {
      project: project.slug,
      body,
      ...(replyTo === null ? {} : { replyTo: replyTo.id }),
      ...(options.to === undefined || replyTo !== null ? {} : { to: options.to }),
    },
  };
}

/** Why zm refused a Team chat message, for the sender: what zm said, after its `zm: ` prefix. */
export function sendRefusal(detail: string): string {
  // zm before mail to several people reads the comma list as one bad address.
  if (/"human:[^"]*,[^"]*"/.test(detail))
    return "This Mac's zm can't message several people yet; it updates itself soon.";
  const unknown = /no human "human:([^"]+)"/.exec(detail);
  if (unknown !== null)
    return `Not sent: zm doesn't know ${unknown[1]} as a person on this project.`;
  const said = detail.lastIndexOf("zm: ");
  return `Not sent: ${said === -1 ? detail : detail.slice(said + "zm: ".length)}`;
}
