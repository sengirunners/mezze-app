import type { ZmTeamMail } from "@t3tools/zm-client/schema";
import type { Conversation, ProjectChannels } from "@t3tools/zm-client/teamChat";
import { initials, rowLabel, speaker } from "@t3tools/zm-client/teamChat";
import { ChevronRight, Hash, Inbox, Megaphone, SquarePen } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

/**
 * All updates first, then each project's channels under a header that folds, then Direct
 * messages and Requests.
 */
export function ChatList(props: {
  updates: Conversation;
  projects: readonly ProjectChannels[];
  people: readonly Conversation[];
  requests: readonly Conversation[];
  me: string | undefined;
  canStart: boolean;
  folded: ReadonlySet<string>;
  onFold: (project: string) => void;
  onOpen: (id: string) => void;
  onNew: () => void;
  onRequests: () => void;
}) {
  const [now] = useState(() => new Date());
  const newestRequest = props.requests[0];
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
      <div className="flex items-center justify-end px-2 pt-1.5">
        {props.canStart ? (
          <Button size="icon-xs" variant="ghost" aria-label="New message" onClick={props.onNew}>
            <SquarePen />
          </Button>
        ) : null}
      </div>
      <ChatRow
        avatar={<Megaphone className="size-4" />}
        title={props.updates.title}
        latest={props.updates.mail[0]}
        preview={(latest) => `${speaker(latest.from)}: ${latest.body}`}
        unread={props.updates.unread > 0}
        empty="Agents' reports show here."
        now={now}
        onClick={() => props.onOpen(props.updates.id)}
      />
      <div className="flex flex-col border-t py-1.5">
        {props.projects.map((project) => (
          <ProjectGroup
            key={project.id}
            project={project}
            folded={props.folded.has(project.id)}
            onFold={() => props.onFold(project.id)}
            onOpen={props.onOpen}
          />
        ))}
      </div>
      <h3 className="border-t px-3 pt-2.5 pb-1 font-medium text-muted-foreground text-xs uppercase tracking-wide">
        Direct messages
      </h3>
      {props.people.length === 0 && props.requests.length === 0 ? (
        <p className="px-4 py-4 text-center text-muted-foreground text-xs">
          Chats with teammates show here.
        </p>
      ) : (
        <ul aria-label="Direct messages" className="flex flex-col">
          {props.people.map((chat) => (
            <li key={chat.id}>
              <PersonRow chat={chat} me={props.me} now={now} onOpen={props.onOpen} />
            </li>
          ))}
          {newestRequest !== undefined ? (
            <li>
              <ChatRow
                avatar={<Inbox className="size-4" />}
                title={`Requests · ${props.requests.length}`}
                latest={newestRequest.mail[0]}
                preview={(latest) => `${speaker(latest.from)}: ${latest.body}`}
                unread={props.requests.some((chat) => chat.unread > 0)}
                now={now}
                onClick={props.onRequests}
              />
            </li>
          ) : null}
        </ul>
      )}
    </div>
  );
}

/** A project's header folds its channels; folded, it shows their unread (`#agents` is silent). */
function ProjectGroup(props: {
  project: ProjectChannels;
  folded: boolean;
  onFold: () => void;
  onOpen: (id: string) => void;
}) {
  const { agents, general, created } = props.project;
  const unreadCount =
    general.unread +
    created.reduce((sum, channel) => sum + (channel.archived ? 0 : channel.unread), 0);
  return (
    <section aria-label={props.project.title}>
      <button
        type="button"
        aria-expanded={!props.folded}
        className="flex w-full cursor-pointer items-center gap-1 px-2 pt-1.5 pb-0.5 text-left font-medium text-muted-foreground text-xs uppercase tracking-wide hover:text-foreground"
        onClick={props.onFold}
      >
        <ChevronRight className={cn("size-3.5 shrink-0", props.folded ? null : "rotate-90")} />
        <span className="min-w-0 flex-1 truncate">{props.project.title}</span>
        {props.folded && unreadCount > 0 ? (
          <Badge size="sm" variant="info" aria-label={`${unreadCount} unread`}>
            {unreadCount}
          </Badge>
        ) : null}
      </button>
      {props.folded ? null : (
        <ul className="flex flex-col">
          {[agents, general, ...created].map((channel) => (
            <li key={channel.id}>
              <ChannelRow
                channel={channel}
                silent={channel === agents}
                onOpen={() => props.onOpen(channel.id)}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** A silent channel shows new mail as a dot; one that counts shows how many. */
function ChannelRow(props: {
  channel: Conversation & { readonly archived?: boolean };
  silent: boolean;
  onOpen: () => void;
}) {
  const { channel } = props;
  const unread = channel.unread > 0;
  return (
    <button
      type="button"
      aria-label={
        unread
          ? `${channel.title}, ${props.silent ? "new" : `${channel.unread} unread`}`
          : undefined
      }
      className={cn(
        "flex w-full cursor-pointer items-center gap-1.5 py-1 ps-6 pe-3 text-left text-sm hover:bg-accent",
        unread && !props.silent ? "font-medium text-foreground" : "text-muted-foreground",
      )}
      onClick={props.onOpen}
    >
      <Hash className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        {channel.title.replace(/^#/, "")}
        {channel.archived === true ? " (archived)" : ""}
      </span>
      {unread ? (
        props.silent ? (
          <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground" />
        ) : (
          <Badge size="sm" variant="info">
            {channel.unread}
          </Badge>
        )
      ) : null}
    </button>
  );
}

/** Teammates who wrote to you and you never wrote back: they wait here until you answer. */
export function RequestList(props: {
  requests: readonly Conversation[];
  me: string | undefined;
  onOpen: (id: string) => void;
}) {
  const [now] = useState(() => new Date());
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
      <p className="px-3 pt-2 pb-1 text-muted-foreground text-xs">
        People you haven't written to. Reply and they move to your chats.
      </p>
      <ul aria-label="Requests" className="flex flex-col">
        {props.requests.map((chat) => (
          <li key={chat.id}>
            <PersonRow chat={chat} me={props.me} now={now} onOpen={props.onOpen} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function PersonRow(props: {
  chat: Conversation;
  me: string | undefined;
  now: Date;
  onOpen: (id: string) => void;
}) {
  const { chat } = props;
  return (
    <ChatRow
      avatar={initials(chat.title)}
      title={chat.title}
      latest={chat.mail[0]}
      preview={(latest) => `${latest.from === props.me ? "You: " : ""}${latest.body}`}
      unread={chat.unread > 0}
      now={props.now}
      onClick={() => props.onOpen(chat.id)}
    />
  );
}

function ChatRow(props: {
  avatar: ReactNode;
  title: string;
  latest: ZmTeamMail | undefined;
  preview: (latest: ZmTeamMail) => string;
  unread: boolean;
  empty?: string;
  now: Date;
  onClick: () => void;
}) {
  const { latest } = props;
  return (
    <button
      type="button"
      className="relative flex w-full cursor-pointer items-start gap-2.5 px-3 py-2 text-left hover:bg-accent"
      onClick={props.onClick}
    >
      {props.unread ? (
        <span
          role="img"
          aria-label="Unread"
          className="absolute top-5 left-1 size-1.5 rounded-full bg-info"
        />
      ) : null}
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-secondary font-semibold text-xs">
        {props.avatar}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate font-medium text-sm">{props.title}</span>
          {latest !== undefined ? (
            <time dateTime={latest.created} className="shrink-0 text-muted-foreground text-xs">
              {rowLabel(latest.created, props.now)}
            </time>
          ) : null}
        </span>
        {latest !== undefined ? (
          <span className="line-clamp-2 text-muted-foreground text-xs">
            {props.preview(latest)}
          </span>
        ) : props.empty !== undefined ? (
          <span className="text-muted-foreground text-xs">{props.empty}</span>
        ) : null}
      </span>
    </button>
  );
}
