import type { ZmTeamMail } from "@t3tools/zm-client/schema";
import {
  type Receipt,
  receipt,
  receiptText,
  replyScope,
  type RoomItem,
  roomItems,
  runLabel,
  speaker,
  stampLabel,
} from "@t3tools/zm-client/teamChat";
import { BellRing, ChevronRight, CornerDownRight, Reply } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";

import { openIssueTab } from "../ZmIssueLine";
import { Body } from "./Body";
import type { RoomContext, Tone } from "./roomContext";

export function Timeline(props: {
  mail: readonly ZmTeamMail[];
  since: number | undefined;
  /** A grown group's system line, above its first message. */
  change: string | null;
  room: RoomContext;
}) {
  const [since] = useState(props.since);
  const items = roomItems(props.mail, { me: props.room.me, since });
  const [now] = useState(() => new Date());
  const status = receipt(props.mail, props.room.me);
  return (
    // column-reverse keeps the scroll pinned to the newest mail without measuring.
    <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto overscroll-contain">
      <ol className="flex flex-col px-3 pt-1 pb-3" aria-label="Messages">
        {items.length === 0 ? (
          <li className="py-6 text-center text-muted-foreground text-sm">No messages yet</li>
        ) : null}
        {props.change !== null ? (
          <li className="pt-4 text-center text-muted-foreground text-xs">{props.change}</li>
        ) : null}
        {items.map((item) => (
          <TimelineItem key={item.key} item={item} now={now} room={props.room} status={status} />
        ))}
      </ol>
    </div>
  );
}

type Status = Receipt | null;

function TimelineItem(props: { item: RoomItem; now: Date; room: RoomContext; status: Status }) {
  const { item } = props;
  if (item.kind === "time") {
    return (
      <li className="pt-4 pb-1 text-center text-muted-foreground text-xs">
        <time dateTime={item.at}>{stampLabel(item.at, props.now)}</time>
      </li>
    );
  }
  if (item.kind === "new") {
    return (
      <li className="flex items-center gap-2 pt-3 font-medium text-info text-xs" role="separator">
        <span className="h-px flex-1 bg-info/40" />
        New
        <span className="h-px flex-1 bg-info/40" />
      </li>
    );
  }
  const first = item.messages[0]?.mail;
  if (first === undefined) return null;
  const label = runLabel(first, {
    mine: item.mine,
    me: props.room.me,
    oneToOne: props.room.direct,
  });
  return (
    <li className={cn("flex flex-col pt-2", item.mine ? "items-end" : "items-start")}>
      {item.nudge ? (
        <span className="flex items-center gap-1 px-3 pb-0.5 font-medium text-2xs text-warning">
          <BellRing className="size-3" />
          {speaker(item.from)} · Urgent
        </span>
      ) : label !== null ? (
        <span className="px-3 pb-0.5 text-2xs text-muted-foreground">{label}</span>
      ) : null}
      <ul className={cn("flex w-full flex-col gap-0.5", item.mine ? "items-end" : "items-start")}>
        {item.messages.map((message, index) => (
          <Message
            key={message.mail.id}
            mail={message.mail}
            parent={message.parent}
            tone={item.nudge ? "nudge" : item.mine ? "mine" : "theirs"}
            last={index === item.messages.length - 1}
            room={props.room}
            status={props.status?.id === message.mail.id ? props.status : null}
          />
        ))}
      </ul>
    </li>
  );
}
// iMessage's own blue; the grey is the theme's muted surface so dark mode reads right.
const BUBBLE: Record<Tone, string> = {
  mine: "bg-[#0a84ff] text-white",
  theirs: "bg-muted text-foreground",
  nudge: "border border-warning/40 bg-warning/5 text-foreground",
};

const domId = (id: string) => `zm-mail-${id}`;

function Message(props: {
  mail: ZmTeamMail;
  parent: ZmTeamMail | undefined;
  tone: Tone;
  last: boolean;
  room: RoomContext;
  status: Status;
}) {
  const openIssue = openIssueTab;
  const { mail, parent, room, tone } = props;
  const route = replyScope(mail, room.me);
  const onReply = route !== null && room.may[route] ? room.onReply : undefined;
  const ref = mail.ref?.startsWith("bd:") ? mail.ref.slice("bd:".length) : undefined;
  const mine = tone === "mine";
  return (
    <li
      id={domId(mail.id)}
      tabIndex={-1}
      className={cn(
        "group/message flex max-w-[85%] items-center gap-1 rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        mine && "flex-row-reverse",
      )}
    >
      <div className={cn("flex min-w-0 flex-col", mine ? "items-end" : "items-start")}>
        {parent ? (
          <button
            type="button"
            className="flex max-w-full min-w-0 cursor-pointer items-center gap-1 px-3 pb-0.5 text-left text-2xs text-muted-foreground hover:text-foreground"
            onClick={() => {
              const target = document.getElementById(domId(parent.id));
              target?.scrollIntoView({ block: "center" });
              target?.focus({ preventScroll: true });
            }}
          >
            <CornerDownRight className="size-3 shrink-0" />
            <span className="shrink-0 font-medium">
              {parent.from === room.me ? "You" : speaker(parent.from)}
            </span>
            <span className="min-w-0 truncate">{parent.body.split("\n")[0]}</span>
          </button>
        ) : null}
        <div
          className={cn(
            "flex min-w-0 flex-col rounded-2xl px-3 py-1.5",
            BUBBLE[tone],
            props.last && (mine ? "rounded-br-md" : "rounded-bl-md"),
          )}
        >
          <Body mail={mail} tone={tone} room={room} />
          {ref ? (
            <button
              type="button"
              className={cn(
                "mt-0.5 flex cursor-pointer items-center self-start text-2xs underline-offset-2 hover:underline",
                mine ? "text-white/80" : "text-muted-foreground",
              )}
              onClick={() => openIssue(room.threadRef, ref)}
            >
              On {ref}
              <ChevronRight className="size-3" />
            </button>
          ) : null}
        </div>
        {props.status !== null ? <ReadStatus status={props.status} /> : null}
      </div>
      {onReply ? (
        <span className="shrink-0 opacity-0 group-focus-within/message:opacity-100 group-hover/message:opacity-100">
          <Button size="icon-xs" variant="ghost" aria-label="Reply" onClick={() => onReply(mail)}>
            <Reply />
          </Button>
        </span>
      ) : null}
    </li>
  );
}

function ReadStatus(props: { status: Receipt }) {
  const minute = useNowMinute();
  return (
    <span className="px-1 pt-0.5 text-2xs text-muted-foreground">
      {receiptText(props.status, new Date(`${minute}:00Z`))}
    </span>
  );
}
