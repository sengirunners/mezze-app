import { useAtomValue } from "@effect/atom-react";
import type { ZmProject, ZmTeamMail } from "@t3tools/zm-client/schema";
import {
  channelList,
  channelOf,
  channelSince,
  chatMembers,
  chatRecipients,
  chatWith,
  findChannel,
  isPeopleChat,
  markConvs,
  markProject,
  memberChange,
  memberChangeText,
  mergeMarks,
  ownMark,
  peopleTitle,
  readableIds,
  readMarker,
  REQUESTS,
  teammates,
  UPDATES,
  zmMarkable,
} from "@t3tools/zm-client/teamChat";
import { ChevronLeft, MessagesSquare, UserPlus } from "lucide-react";
import * as Schema from "effect/Schema";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import type { RightPanelExtension, RightPanelExtensionContentProps } from "./rightPanelExtensions";
import { zmMail, zmMailGotIt, zmMailReply, zmProjects, zmTeamPost } from "./state";
import { AlertsNotice } from "./teamChat/AlertsNotice";
import { ChannelFeed } from "./teamChat/ChannelFeed";
import { ChatList, RequestList } from "./teamChat/ChatList";
import { Composer } from "./teamChat/Composer";
import { NewChat } from "./teamChat/NewChat";
import { Timeline } from "./teamChat/Timeline";
import { UpdatesFeed } from "./teamChat/UpdatesFeed";
import { useSendReadMarks, useTeamChatSeenMarks } from "./teamChatMarks";
import { ZmSurfaceStatus } from "./ZmSurfaceStatus";

const NO_PROJECTS: readonly ZmProject[] = [];
const NEW_CHAT = "new";
const FoldedSchema = Schema.Array(Schema.String);
const NONE_FOLDED: readonly string[] = [];

/**
 * Like Slack: All updates at the top, each project's channels under a header that folds (per
 * device), direct messages below, Requests last, and a compose button.
 */
function ZmTeamChatContent(props: RightPanelExtensionContentProps) {
  const [open, setOpen] = useState<string | null>(null);
  // Where Back goes: the list, or Requests for a chat opened from there.
  const [back, setBack] = useState<string | null>(null);
  // Add people: the chat it started from, and its members so far for New message's "To:".
  const [adding, setAdding] = useState<
    { readonly from: string; readonly members: readonly string[] } | undefined
  >(undefined);
  const [replyTo, setReplyTo] = useState<ZmTeamMail | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const [marks, setMarks] = useTeamChatSeenMarks(props.environmentId);
  const [folded, setFolded] = useLocalStorage(
    `zm:team-chat:folded:${props.environmentId}`,
    NONE_FOLDED,
    FoldedSchema,
  );
  const mail = useEnvironmentQuery(
    props.visible ? zmMail({ environmentId: props.environmentId, input: {} }) : null,
  );
  const projects =
    useEnvironmentQuery(
      props.visible ? zmProjects({ environmentId: props.environmentId, input: {} }) : null,
    ).data ?? NO_PROJECTS;
  const all = mail.data?.mail ?? [];
  const me = mail.data?.me;
  const list = channelList(all, {
    me,
    projects,
    marks,
    updates: mail.data?.updates ?? [],
    ...(mail.data?.channels === undefined ? {} : { channels: mail.data.channels }),
  });
  const channel = open === null ? undefined : channelOf(open);
  const chat =
    open === null || open === NEW_CHAT || open === REQUESTS
      ? undefined
      : (findChannel(list, open) ??
        // A channel whose project is gone: back to the list.
        (channel !== undefined
          ? undefined
          : {
              // Teammates you have not talked with yet: the chat starts with your first message.
              id: open,
              title: peopleTitle(open, me),
              mail: [],
              unread: 0,
            }));
  const newest = chat?.mail[0] === undefined ? undefined : Date.parse(chat.mail[0].created);
  const markSlug = chat === undefined ? undefined : markProject(chat, projects);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records what was read in localStorage, for the next visit's divider.
  useEffect(() => {
    if (!props.visible || open === null || newest === undefined || Number.isNaN(newest)) return;
    setMarks((previous) =>
      (ownMark(previous, open) ?? 0) >= newest
        ? previous
        : mergeMarks(previous, { [open]: newest }),
    );
  }, [props.visible, open, newest, setMarks]);

  // zm hears of it only from a window in front, and again when the window comes back to the front.
  const marking = useSendReadMarks(props.environmentId);
  // zm answered without marks (an older daemon, or too slow): the browser's own stay the record.
  const hasMarks = mail.data?.marks !== undefined;
  const sentMark = useRef<{ conv: string; at: number } | null>(null);
  const markOnZm = useEffectEvent((conv: string, slug: string, upto: number) => {
    if (document.visibilityState !== "visible" || !document.hasFocus()) return;
    if (!zmMarkable(conv) || upto <= (mail.data?.marks?.[conv] ?? 0)) return;
    if (sentMark.current?.conv === conv && sentMark.current.at >= upto) return;
    sentMark.current = { conv, at: upto };
    const read = markConvs(conv).map((key) => ({ conv: key, upto_ms: upto }));
    void marking.send(slug, read).then((ok) => {
      if (!ok && sentMark.current?.conv === conv && sentMark.current.at === upto) {
        sentMark.current = null;
      }
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells zm what was read so every device agrees, once the window is in front.
  useEffect(() => {
    if (!props.visible || !marking.allowed || !hasMarks) return;
    if (open === null || markSlug === undefined || newest === undefined || Number.isNaN(newest)) {
      return;
    }
    const send = () => markOnZm(open, markSlug, newest);
    send();
    document.addEventListener("visibilitychange", send);
    window.addEventListener("focus", send);
    return () => {
      document.removeEventListener("visibilitychange", send);
      window.removeEventListener("focus", send);
    };
  }, [props.visible, marking.allowed, hasMarks, open, markSlug, newest]);

  const people = chat !== undefined && isPeopleChat(chat.id) ? chat.id : undefined;
  const unread =
    props.visible && people !== undefined && chat !== undefined
      ? readableIds(chat.mail, me).join(" ")
      : "";
  const gotIt = useAtomCommand(zmMailGotIt, { label: "mark chat read", reportFailure: false });
  const mayRead = useAtomValue(zmMailGotIt.permissionAtom(props.environmentId));
  const [mark] = useState(readMarker);
  const markRead = useEffectEvent((ids: string) => {
    // A window in the background is not reading: zmAlerts banners there instead.
    if (document.visibilityState !== "visible" || !document.hasFocus()) return;
    mark(ids.split(" "), async (id) => {
      const result = await gotIt({ environmentId: props.environmentId, input: { id } });
      return result._tag === "Success";
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells zm the person read what is on screen (the sender's Read), once the window is in front.
  useEffect(() => {
    if (!mayRead || unread === "") return;
    const read = () => markRead(unread);
    read();
    document.addEventListener("visibilitychange", read);
    window.addEventListener("focus", read);
    return () => {
      document.removeEventListener("visibilitychange", read);
      window.removeEventListener("focus", read);
    };
  }, [mayRead, unread]);

  const may = {
    everyone: useAtomValue(zmTeamPost.permissionAtom(props.environmentId)),
    sender: useAtomValue(zmMailReply.permissionAtom(props.environmentId)),
  };
  const go = (id: string | null, from: string | null = null) => {
    setReplyTo(null);
    setAdding(undefined);
    setOpen(id);
    setBack(from);
  };
  if (mail.data === null) {
    return (
      <ZmSurfaceStatus icon={MessagesSquare} title="Could not read zm mail" error={mail.error} />
    );
  }
  if (open === NEW_CHAT) {
    return (
      <NewChat
        people={teammates(all, me, mail.data?.people)}
        {...(adding === undefined ? {} : { initial: adding.members })}
        canGroup={me !== undefined}
        onBack={() => go(adding?.from ?? null)}
        onPick={(addresses) => go(chatWith(addresses, me))}
      />
    );
  }
  if (open === REQUESTS) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <Header title="Requests" onBack={() => go(null)} />
        <RequestList requests={list.requests} me={me} onOpen={(id) => go(id, REQUESTS)} />
      </div>
    );
  }
  if (chat === undefined) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <AlertsNotice />
        <ChatList
          updates={list.updates}
          projects={list.projects}
          people={list.people}
          requests={list.requests}
          me={me}
          canStart={may.everyone}
          folded={new Set(folded)}
          onFold={(project) =>
            setFolded((previous) =>
              previous.includes(project)
                ? previous.filter((entry) => entry !== project)
                : [...previous, project],
            )
          }
          onOpen={go}
          onNew={() => go(NEW_CHAT)}
          onRequests={() => go(REQUESTS)}
        />
      </div>
    );
  }
  const channelTitle =
    channel === undefined
      ? chat.title
      : `${chat.title} · ${projects.find((entry) => entry.id === channel.project)?.slug ?? ""}`;
  const feed =
    chat.id === UPDATES
      ? list.updates
      : list.projects.find((project) => project.agents.id === chat.id)?.agents;
  if (feed !== undefined) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <Header title={channelTitle} onBack={() => go(null)} />
        <UpdatesFeed
          updates={feed}
          projects={projects}
          room={{
            me,
            prefixes: projects.map((entry) => entry.slug),
            threadRef: props.threadRef,
            environmentId: props.environmentId,
          }}
          visible={props.visible}
          onSent={mail.refresh}
        />
        {chat.id === UPDATES ? null : (
          <Composer
            key={chat.id}
            ref={composer}
            environmentId={props.environmentId}
            chat={chat}
            // zm's announce: every session on the project sees it.
            to="all"
            projects={projects}
            me={me}
            replyTo={null}
            onCancelReply={() => {}}
            onSent={mail.refresh}
          />
        )}
      </div>
    );
  }
  const created = list.projects
    .flatMap((project) => project.created)
    .find((entry) => entry.id === chat.id);
  if (created !== undefined) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <Header title={channelTitle} onBack={() => go(null)} />
        <ChannelFeed
          channel={created}
          room={{
            me,
            prefixes: projects.map((entry) => entry.slug),
            threadRef: props.threadRef,
            environmentId: props.environmentId,
          }}
          onSent={mail.refresh}
        />
        {created.archived ? null : (
          <Composer
            key={chat.id}
            ref={composer}
            environmentId={props.environmentId}
            chat={chat}
            to={`channel:${created.name}`}
            projects={projects}
            me={me}
            replyTo={null}
            onCancelReply={() => {}}
            onSent={mail.refresh}
          />
        )}
      </div>
    );
  }
  const change = memberChange(list, chat, me);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Header
        title={channelTitle}
        backLabel={back === REQUESTS ? "Requests" : undefined}
        onBack={() => go(back)}
        {...(people === undefined ||
        !may.everyone ||
        // zm takes 8 people besides you.
        chatMembers(people, me).length > 8
          ? {}
          : {
              onAddPeople: () => {
                setAdding({
                  from: people,
                  members: chatMembers(people, me).filter((address) => address !== me),
                });
                setOpen(NEW_CHAT);
              },
            })}
      />
      <Timeline
        // Remounting on each visit re-reads where unread starts, so the divider stays put while you read.
        key={`${chat.id}:${props.visible}`}
        mail={chat.mail}
        since={channelSince(marks, chat.id)}
        change={change === null ? null : memberChangeText(change, me)}
        room={{
          me,
          direct: chat.id.startsWith("human:"),
          prefixes: projects.map((entry) => entry.slug),
          threadRef: props.threadRef,
          environmentId: props.environmentId,
          may,
          onReply: (target) => {
            setReplyTo(target);
            composer.current?.focus();
          },
        }}
      />
      <Composer
        key={chat.id}
        ref={composer}
        environmentId={props.environmentId}
        chat={chat}
        to={people === undefined ? undefined : chatRecipients(people, me)}
        projects={projects}
        me={me}
        replyTo={replyTo}
        onCancelReply={() => setReplyTo(null)}
        onSent={() => {
          setReplyTo(null);
          mail.refresh();
        }}
      />
    </div>
  );
}

function Header(props: {
  title: string;
  onBack: () => void;
  backLabel?: string | undefined;
  onAddPeople?: () => void;
}) {
  return (
    <div className="flex items-center gap-1 border-b px-2 py-1.5">
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={props.backLabel ?? "All chats"}
        onClick={props.onBack}
      >
        <ChevronLeft />
      </Button>
      <h2 className="min-w-0 flex-1 truncate font-medium text-sm">{props.title}</h2>
      {props.onAddPeople ? (
        <Button size="icon-xs" variant="ghost" aria-label="Add people" onClick={props.onAddPeople}>
          <UserPlus />
        </Button>
      ) : null}
    </div>
  );
}

export const zmTeamChatSurface: RightPanelExtension = {
  id: "zm-team-chat",
  label: "Team chat",
  icon: MessagesSquare,
  shortcut: "C",
  Content: ZmTeamChatContent,
};
