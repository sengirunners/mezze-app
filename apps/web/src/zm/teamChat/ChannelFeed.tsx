import { useAtomValue } from "@effect/atom-react";
import {
  type ChannelThread,
  type CreatedChannel,
  rowLabel,
  speaker,
} from "@t3tools/zm-client/teamChat";
import { useState } from "react";

import { Button } from "~/components/ui/button";

import { zmMailReply } from "../state";
import { Body } from "./Body";
import { type FeedContext, ReplyBox, ReplyView } from "./UpdatesFeed";

/**
 * A channel people created: each post with the replies under it as one thread, the thread with the
 * newest activity first. Replies open under their post; zm keeps a reply in the channel.
 */
export function ChannelFeed(props: {
  channel: CreatedChannel;
  room: FeedContext;
  onSent: () => void;
}) {
  const [now] = useState(() => new Date());
  const { channel } = props;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
      {channel.purpose !== undefined && channel.purpose !== "" ? (
        <p className="border-b px-3 py-2 text-muted-foreground text-xs">{channel.purpose}</p>
      ) : null}
      {channel.archived ? (
        <p className="border-b px-3 py-2 text-muted-foreground text-xs">
          Archived: nothing more can be posted here.
        </p>
      ) : null}
      {channel.threads.length === 0 ? (
        <p className="px-4 py-6 text-center text-muted-foreground text-xs">No posts yet</p>
      ) : (
        <ol aria-label={`${channel.title} posts`} className="flex flex-col divide-y">
          {channel.threads.map((thread) => (
            <li key={thread.post.id}>
              <ThreadView
                thread={thread}
                archived={channel.archived}
                now={now}
                room={props.room}
                onSent={props.onSent}
              />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function ThreadView(props: {
  thread: ChannelThread;
  archived: boolean;
  now: Date;
  room: FeedContext;
  onSent: () => void;
}) {
  const { post, replies } = props.thread;
  const [open, setOpen] = useState(true);
  const mayReply = useAtomValue(zmMailReply.permissionAtom(props.room.environmentId));
  const canReply = mayReply && !props.archived;
  return (
    <article className="flex flex-col gap-1 px-3 py-2.5">
      <header className="flex min-w-0 items-center gap-1.5 text-xs">
        <span className="min-w-0 truncate font-medium">
          {post.from === props.room.me ? "You" : speaker(post.from)}
        </span>
        <time dateTime={post.created} className="ms-auto shrink-0 text-muted-foreground">
          {rowLabel(post.created, props.now)}
        </time>
      </header>
      <Body mail={post} tone="theirs" room={props.room} />
      {replies.length > 0 || canReply ? (
        <div className="flex items-center gap-1">
          <Button
            size="xs"
            variant="ghost"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {replies.length === 0
              ? "Reply"
              : `${replies.length} ${replies.length === 1 ? "reply" : "replies"}`}
          </Button>
        </div>
      ) : null}
      {open ? (
        <div className="flex flex-col gap-2 border-s-2 ps-3">
          {replies.map((entry) => (
            <ReplyView key={entry.id} mail={entry} now={props.now} room={props.room} />
          ))}
          {canReply ? <ReplyBox report={post} room={props.room} onSent={props.onSent} /> : null}
        </div>
      ) : null}
    </article>
  );
}
