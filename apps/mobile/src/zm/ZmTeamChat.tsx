import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import type { ZmTeamMail } from "@t3tools/zm-client/schema";
import {
  type Conversation,
  conversations,
  initials,
  REQUESTS,
  rowLabel,
  speaker,
} from "@t3tools/zm-client/teamChat";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../components/ui/AppSymbol";
import { AppText as Text } from "../components/ui/AppText";
import { EmptyState } from "../components/ui/EmptyState";
import { IconButton } from "../components/ui/IconButton";
import { useEnvironmentQuery } from "../state/query";
import { zmMail, zmProjects, zmTeamPost } from "./state";
import { useTeamChatMarks } from "./teamChatMarks";
import { ZmPlainError } from "./ZmPlainError";
import { zmFailure } from "./zmPlainErrors";

/**
 * One Mac's Team chat as Messages lays it out: Updates and every project pinned at the top, chats
 * with teammates below, newest first, Requests last, and a compose button. Each opens as its
 * own screen.
 */
export function ZmTeamChat(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string | null;
  readonly visible: boolean;
}) {
  const navigation = useNavigation();
  const target = { environmentId: props.environmentId, input: {} };
  const mail = useEnvironmentQuery(props.visible ? zmMail(target) : null);
  const projects = useEnvironmentQuery(props.visible ? zmProjects(target) : null).data ?? [];
  const canStart = useAtomValue(zmTeamPost.permissionAtom(props.environmentId));
  const marks = useTeamChatMarks(props.environmentId, mail.data?.marks);
  // Read once per mount so row times don't shift while you read.
  const [now] = useState(() => new Date());

  if (mail.data === null) {
    if (mail.failure === null) return null;
    const failure = zmFailure(mail.failure);
    if (failure.kind === "not-z3") return null;
    return (
      <ZmPlainError
        sentence={failure.sentence}
        detail={failure.detail}
        actionLabel="Try again"
        onAction={mail.refresh}
      />
    );
  }

  const me = mail.data.me;
  const list = conversations(mail.data.mail, {
    me,
    projects,
    marks,
    updates: mail.data.updates ?? [],
  });
  const newestRequest = list.requests[0];
  const open = (conversationId: string) =>
    navigation.navigate("ZmConversation", { environmentId: props.environmentId, conversationId });

  return (
    <View className="gap-3">
      <View className="min-h-10 flex-row items-center gap-2">
        <Text
          textRole="label"
          className="min-w-0 flex-1 font-t3-medium uppercase text-foreground-muted"
        >
          {props.label ?? ""}
        </Text>
        {canStart ? (
          <IconButton
            icon="square.and.pencil"
            accessibilityLabel="New message"
            onPress={() =>
              navigation.navigate("ZmNewMessage", { environmentId: props.environmentId })
            }
          />
        ) : null}
      </View>
      <ChatRow
        avatar={{ icon: "bell.badge" }}
        title={list.updates.title}
        latest={list.updates.mail[0]}
        preview={(latest) => `${speaker(latest.from)}: ${latest.body}`}
        empty="Agents' reports show here."
        now={now}
        onPress={() => open(list.updates.id)}
      />
      <View accessibilityLabel="Projects" className="flex-row flex-wrap gap-y-4">
        {list.projects.map((chat) => (
          <ProjectPin key={chat.id} chat={chat} me={me} onPress={() => open(chat.id)} />
        ))}
      </View>
      {list.people.length === 0 && newestRequest === undefined ? (
        <EmptyState
          variant="plain"
          title="No chats yet"
          detail={
            canStart
              ? "Chats with teammates show here. Start one with the compose button."
              : "Chats with teammates show here."
          }
        />
      ) : (
        <View accessibilityLabel="Chats" className="border-t border-border">
          {list.people.map((chat) => (
            <PersonRow key={chat.id} chat={chat} me={me} now={now} onPress={() => open(chat.id)} />
          ))}
          {newestRequest !== undefined ? (
            <ChatRow
              avatar={{ icon: "person.badge.plus" }}
              title={`Requests · ${list.requests.length}`}
              latest={newestRequest.mail[0]}
              preview={(latest) => `${speaker(latest.from)}: ${latest.body}`}
              now={now}
              onPress={() => open(REQUESTS)}
            />
          ) : null}
        </View>
      )}
    </View>
  );
}

/** A project's bubble, with the latest sender's initials on its corner. */
function ProjectPin(props: {
  readonly chat: Conversation;
  readonly me: string | undefined;
  readonly onPress: () => void;
}) {
  const latest = props.chat.mail[0];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={unreadLabel(props.chat.title, props.chat.unread)}
      onPress={props.onPress}
      className="w-1/4 items-center gap-1.5"
    >
      <View className="size-16 items-center justify-center rounded-full bg-subtle">
        {props.chat.unread > 0 ? <UnreadCount count={props.chat.unread} corner /> : null}
        <Text textRole="body" className="font-t3-medium text-foreground">
          {initials(props.chat.title)}
        </Text>
        {latest !== undefined ? (
          <View className="absolute -right-1 -bottom-1 size-7 items-center justify-center rounded-full border-2 border-background bg-card">
            <Text textRole="caption" className="text-foreground-muted">
              {latest.from === props.me ? "You" : initials(speaker(latest.from))}
            </Text>
          </View>
        ) : null}
      </View>
      <Text
        textRole="caption"
        numberOfLines={1}
        className={
          props.chat.unread > 0
            ? "max-w-full px-1 font-t3-bold text-foreground"
            : "max-w-full px-1 text-foreground"
        }
      >
        {props.chat.title}
      </Text>
    </Pressable>
  );
}

export function PersonRow(props: {
  readonly chat: Conversation;
  readonly me: string | undefined;
  readonly now: Date;
  readonly onPress: () => void;
}) {
  return (
    <ChatRow
      avatar={{ letters: initials(props.chat.title) }}
      title={props.chat.title}
      latest={props.chat.mail[0]}
      preview={(latest) => `${latest.from === props.me ? "You: " : ""}${latest.body}`}
      unread={props.chat.unread}
      now={props.now}
      onPress={props.onPress}
    />
  );
}

function ChatRow(props: {
  readonly avatar: { readonly letters: string } | { readonly icon: AppSymbolName };
  readonly title: string;
  readonly latest: ZmTeamMail | undefined;
  readonly preview: (latest: ZmTeamMail) => string;
  readonly empty?: string;
  readonly unread?: number;
  readonly now: Date;
  readonly onPress: () => void;
}) {
  const { latest } = props;
  const unread = props.unread ?? 0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={unreadLabel(props.title, unread)}
      onPress={props.onPress}
      className="flex-row items-start gap-3 border-b border-border py-3"
    >
      <View className="size-11 items-center justify-center rounded-full bg-subtle">
        {"icon" in props.avatar ? (
          <SymbolView
            name={props.avatar.icon}
            size={18}
            tintColorClassName="accent-icon"
            type="monochrome"
          />
        ) : (
          <Text textRole="footnote" className="font-t3-medium text-foreground">
            {props.avatar.letters}
          </Text>
        )}
      </View>
      <View className="min-w-0 flex-1 gap-0.5">
        <View className="flex-row items-baseline gap-2">
          <Text
            textRole="body"
            numberOfLines={1}
            className={
              unread > 0
                ? "min-w-0 flex-1 font-t3-bold text-foreground"
                : "min-w-0 flex-1 font-t3-medium text-foreground"
            }
          >
            {props.title}
          </Text>
          {unread > 0 ? <UnreadCount count={unread} /> : null}
          {latest !== undefined ? (
            <Text textRole="caption" className="text-foreground-muted">
              {rowLabel(latest.created, props.now)}
            </Text>
          ) : null}
        </View>
        {latest !== undefined ? (
          <Text textRole="footnote" numberOfLines={2} className="text-foreground-muted">
            {props.preview(latest)}
          </Text>
        ) : props.empty !== undefined ? (
          <Text textRole="footnote" className="text-foreground-muted">
            {props.empty}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

const unreadLabel = (title: string, unread: number) =>
  unread > 0 ? `${title}, ${unread} unread` : title;

/** Unread messages in a chat: beside a row's title, or on a project bubble's corner. */
function UnreadCount(props: { readonly count: number; readonly corner?: boolean }) {
  return (
    <View
      className={
        props.corner
          ? "absolute -top-1 -right-1 min-w-5 items-center rounded-full bg-primary px-1"
          : "min-w-5 items-center rounded-full bg-primary px-1"
      }
    >
      <Text textRole="caption" className="font-t3-bold text-primary-foreground">
        {props.count > 99 ? "99+" : props.count}
      </Text>
    </View>
  );
}
