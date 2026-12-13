import { useAtomValue } from "@effect/atom-react";
import {
  StackActions,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import type { ZmProject, ZmTeamMail } from "@t3tools/zm-client/schema";
import {
  chatMembers,
  chatRecipients,
  chatWith,
  composeTarget,
  type Conversation,
  conversations,
  findConversation,
  initials,
  isPeopleChat,
  memberChange,
  memberChangeText,
  messageParts,
  peopleTitle,
  personProject,
  postProject,
  readableIds,
  readMarker,
  type Receipt,
  receipt,
  receiptText,
  REQUESTS,
  recipientChoices,
  takeRecipients,
  replyRoute,
  replyScope,
  roomItems,
  type RoomItem,
  runLabel,
  sendRefusal,
  speaker,
  stampLabel,
  teammates,
  UPDATES,
} from "@t3tools/zm-client/teamChat";
import { useEffect, useEffectEvent, useRef, useState, type ComponentRef } from "react";
import { Platform, Pressable, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../components/ui/AppActivityIndicator";
import { AppBar } from "../components/ui/AppBar";
import { AppText as Text, AppTextInput } from "../components/ui/AppText";
import { IconButton } from "../components/ui/IconButton";
import { ScreenScrollView as ScrollView } from "../components/ui/ScreenScrollView";
import { ListFilterMenu } from "../features/layout/workspace/ListFilterMenu";
import { useAppActive } from "../lib/appState";
import { useNowMinuteMs } from "../lib/clock";
import { environmentCatalog } from "../connection/catalog";
import { cn } from "../lib/cn";
import { useEnvironmentQuery } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import { zmMail, zmMailGotIt, zmMailReply, zmProjects, zmTeamPost } from "./state";
import { useMarkChatRead, useTeamChatMarks } from "./teamChatMarks";
import { MailText, MailTiles } from "./ZmMailText";
import { ZmPlainError } from "./ZmPlainError";
import { ZmRequestsScreen, ZmUpdatesScreen } from "./ZmUpdates";
import { zmAnswerFailure, zmFailure } from "./zmPlainErrors";

const MAX_CONTENT_WIDTH = 640;
const NO_PROJECTS: readonly ZmProject[] = [];

const isPerson = (id: string) => id.startsWith("human:");
// zm takes 2 to 8 people besides you.
const MAX_PEOPLE = 8;

/** What every bubble needs to render and act. */
interface RoomContext {
  readonly me: string | undefined;
  /** A chat with one teammate: bubbles need no names. */
  readonly direct: boolean;
  readonly prefixes: readonly string[];
  readonly openIssue: (id: string) => void;
  /** Set when this phone may answer the message: hold a bubble to reply. */
  readonly onReply: ((mail: ZmTeamMail) => void) | undefined;
  readonly may: Readonly<Record<"everyone" | "sender", boolean>>;
  /** Sent or Read under your newest message to teammates. */
  readonly status: Receipt | null;
}

/** One Team chat conversation; Updates and Requests open here too, under their own ids. */
export function ZmConversationRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId; readonly conversationId: string }>) {
  const { environmentId, conversationId } = route.params;
  if (conversationId === UPDATES) return <ZmUpdatesScreen environmentId={environmentId} />;
  if (conversationId === REQUESTS) return <ZmRequestsScreen environmentId={environmentId} />;
  return <ConversationScreen environmentId={environmentId} conversationId={conversationId} />;
}

/** iMessage style: you on the right in blue, teammates on the left. */
function ConversationScreen({
  environmentId,
  conversationId,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: string;
}) {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const target = { environmentId, input: {} };
  // Poll only while this chat is on screen, not under an issue opened from it.
  const focused = useIsFocused();
  const mail = useEnvironmentQuery(focused ? zmMail(target) : null);
  const projects = useEnvironmentQuery(focused ? zmProjects(target) : null).data ?? NO_PROJECTS;
  const may = {
    everyone: useAtomValue(zmTeamPost.permissionAtom(environmentId)),
    sender: useAtomValue(zmMailReply.permissionAtom(environmentId)),
  };
  const [replyTo, setReplyTo] = useState<ZmTeamMail | null>(null);
  // Read once per mount so stamps don't shift while you read.
  const [now] = useState(() => new Date());
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  // The chat opens at the newest message and follows new ones until you scroll back to read.
  const following = useRef(true);

  const me = mail.data?.me;
  const marks = useTeamChatMarks(environmentId, mail.data?.marks);
  const list = conversations(mail.data?.mail ?? [], { me, projects, marks });
  const chat: Conversation = findConversation(list, conversationId) ?? {
    // Teammates you have not talked with yet: the chat starts with your first message.
    id: conversationId,
    title: isPeopleChat(conversationId) ? peopleTitle(conversationId, me) : "Team chat",
    mail: [],
    unread: 0,
  };
  const people = isPeopleChat(chat.id) ? chat.id : undefined;
  // A link (a notification's, say) to a Mac this phone isn't paired with, or a project it lacks.
  // A paired Mac that is only reconnecting keeps "Try again" below.
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const lost =
    catalog.isReady && !catalog.entries.has(environmentId)
      ? "This phone isn't paired with that Mac."
      : people === undefined &&
          mail.data !== null &&
          projects.length > 0 &&
          !projects.some((entry) => entry.id === conversationId)
        ? "This chat isn't on that Mac."
        : null;

  const appActive = useAppActive();
  useMarkChatRead({
    environmentId,
    chat,
    projects,
    serverMarks: mail.data?.marks,
    polled: mail.successResult,
    active: focused && appActive && lost === null,
  });
  const unread =
    focused && appActive && people !== undefined ? readableIds(chat.mail, me).join(" ") : "";
  const gotIt = useAtomCommand(zmMailGotIt, { label: "mark chat read", reportFailure: false });
  const mayRead = useAtomValue(zmMailGotIt.permissionAtom(environmentId));
  const [mark] = useState(readMarker);
  const markRead = useEffectEvent((ids: string) =>
    mark(ids.split(" "), async (id) => {
      const result = await gotIt({ environmentId, input: { id } });
      return result._tag === "Success";
    }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells zm the person read what is on screen (the sender's Read); a failed one goes again when they come back.
  useEffect(() => {
    if (mayRead && unread !== "") markRead(unread);
  }, [mayRead, unread]);

  let body;
  if (lost !== null) {
    body = (
      <ZmPlainError
        sentence={lost}
        actionLabel="All chats"
        onAction={() => navigation.dispatch(StackActions.replace("ZmChat"))}
      />
    );
  } else if (mail.data === null && mail.failure === null) {
    body = (
      <View className="items-center py-10">
        <AppActivityIndicator />
      </View>
    );
  } else if (mail.data === null) {
    const failure = zmFailure(mail.failure);
    body = (
      <ZmPlainError
        sentence={
          failure.kind === "plain" ? failure.sentence : "This phone isn't connected to that Mac."
        }
        detail={failure.kind === "plain" ? failure.detail : null}
        actionLabel="Try again"
        onAction={mail.refresh}
      />
    );
  } else {
    const room: RoomContext = {
      me,
      direct: isPerson(chat.id),
      prefixes: projects.map((entry) => entry.slug),
      openIssue: (issueId) => navigation.navigate("ZmIssue", { environmentId, issueId }),
      onReply: may.everyone || may.sender ? setReplyTo : undefined,
      may,
      status: receipt(chat.mail, me),
    };
    const items = roomItems(chat.mail, { me, since: undefined });
    const change = memberChange(list, chat, me);
    body =
      items.length === 0 ? (
        <Text textRole="footnote" className="py-10 text-center text-foreground-muted">
          {people === undefined
            ? "No messages yet. Everyone on this project will see what you send."
            : `No messages yet. Only you and ${chat.title} will see this chat.`}
        </Text>
      ) : (
        <>
          {change !== null ? (
            <Text textRole="caption" className="pt-4 text-center text-foreground-muted">
              {memberChangeText(change, me)}
            </Text>
          ) : null}
          {items.map((item) => (
            <RoomRow key={item.key} item={item} now={now} room={room} />
          ))}
        </>
      );
  }

  return (
    <KeyboardAvoidingView
      automaticOffset
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      className="flex-1"
    >
      <AppBar
        title={chat.title}
        onBack={() => navigation.goBack()}
        actions={
          people === undefined ||
          !may.everyone ||
          lost !== null ||
          chatMembers(people, me).length > MAX_PEOPLE
            ? []
            : [
                {
                  accessibilityLabel: "Add people",
                  icon: "person.badge.plus",
                  onPress: () =>
                    navigation.navigate("ZmNewMessage", {
                      environmentId,
                      members: chatMembers(people, me)
                        .filter((address) => address !== me)
                        .join(","),
                    }),
                },
              ]
        }
      />
      <ScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        onScrollBeginDrag={() => {
          following.current = false;
        }}
        onContentSizeChange={() => {
          if (following.current) scroll.current?.scrollToEnd({ animated: false });
        }}
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1"
        contentContainerClassName="px-5 pt-2 pb-4"
      >
        <View className="w-full gap-1 self-center" style={{ maxWidth: MAX_CONTENT_WIDTH }}>
          {body}
        </View>
      </ScrollView>
      {mail.data === null || lost !== null ? null : (
        <View
          className="w-full self-center px-5"
          style={{ maxWidth: MAX_CONTENT_WIDTH, paddingBottom: Math.max(insets.bottom, 12) }}
        >
          <Composer
            environmentId={environmentId}
            chat={chat}
            to={people === undefined ? undefined : chatRecipients(people, me)}
            me={me}
            projects={projects}
            replyTo={replyTo}
            may={may}
            onCancelReply={() => setReplyTo(null)}
            onSent={() => {
              following.current = true;
              setReplyTo(null);
              mail.refresh();
            }}
          />
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

/**
 * "To:" over teammates as chips: Return, a comma or a tap adds one, Backspace takes the last back,
 * and Chat (or Return on an empty field) opens your chat with them, new or not.
 */
export function ZmNewMessageRouteScreen({
  route,
}: StaticScreenProps<{
  readonly environmentId: EnvironmentId;
  /** Add people: the chat's members so far, besides you, comma separated. */
  readonly members?: string;
}>) {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { environmentId } = route.params;
  const mail = useEnvironmentQuery(zmMail({ environmentId, input: {} }));
  const me = mail.data?.me;
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<readonly string[]>(() =>
    (route.params.members ?? "").split(",").filter((address) => address.startsWith("human:")),
  );
  const people = teammates(mail.data?.mail ?? [], me, mail.data?.people);
  const full = picked.length >= (me === undefined ? 1 : MAX_PEOPLE);
  const choices = full
    ? []
    : recipientChoices(people, query).filter((address) => !picked.includes(address));
  const add = (address: string) => {
    setPicked((previous) => (previous.includes(address) ? previous : [...previous, address]));
    setQuery("");
  };
  const target = chatWith(picked, me);
  const open = () => {
    if (target !== null)
      navigation.dispatch(
        StackActions.replace("ZmConversation", { environmentId, conversationId: target }),
      );
  };

  return (
    <View className="flex-1">
      <AppBar
        title={route.params.members === undefined ? "New message" : "Add people"}
        onBack={() => navigation.goBack()}
        confirm={{ label: "Chat", onPress: open, disabled: target === null }}
      />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        className="flex-1"
        contentContainerClassName="px-5 pt-2"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <View className="w-full gap-1 self-center" style={{ maxWidth: MAX_CONTENT_WIDTH }}>
          <View className="flex-row flex-wrap items-center gap-2 border-b border-border pb-2">
            <Text textRole="body" className="text-foreground-muted">
              To:
            </Text>
            {picked.map((address) => (
              <Pressable
                key={address}
                accessibilityRole="button"
                accessibilityLabel={`Remove ${speaker(address)}`}
                onPress={() =>
                  setPicked((previous) => previous.filter((entry) => entry !== address))
                }
                className="rounded-full bg-subtle px-3 py-1"
              >
                <Text textRole="footnote" className="text-foreground">
                  {speaker(address)} ×
                </Text>
              </Pressable>
            ))}
            <AppTextInput
              accessibilityLabel="To"
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="go"
              editable={!full}
              value={query}
              onChangeText={(value) => {
                const next = takeRecipients(people, picked, value);
                setPicked(next.picked.slice(0, me === undefined ? 1 : MAX_PEOPLE));
                setQuery(next.query);
              }}
              onKeyPress={(event) => {
                if (event.nativeEvent.key === "Backspace" && query === "")
                  setPicked((previous) => previous.slice(0, -1));
              }}
              onSubmitEditing={() => {
                const first = choices[0];
                if (query.trim() === "") open();
                else if (first !== undefined) add(first);
              }}
              submitBehavior="submit"
              placeholder={picked.length === 0 ? "Teammate" : ""}
              className="min-h-10 min-w-24 flex-1 py-2 text-base text-foreground"
            />
          </View>
          {mail.data === null && mail.failure !== null ? (
            <ZmPlainError
              sentence="Mezze can't list your teammates right now. You can still type a name."
              actionLabel="Try again"
              onAction={mail.refresh}
            />
          ) : null}
          {choices.map((address) => (
            <Pressable
              key={address}
              accessibilityRole="button"
              onPress={() => add(address)}
              className="flex-row items-center gap-3 py-2.5"
            >
              <View className="size-9 items-center justify-center rounded-full bg-subtle">
                <Text textRole="caption" className="font-t3-medium text-foreground">
                  {initials(speaker(address))}
                </Text>
              </View>
              <Text textRole="body" className="text-foreground">
                {speaker(address)}
              </Text>
            </Pressable>
          ))}
          {choices.length === 0 && picked.length === 0 ? (
            <Text textRole="footnote" className="py-6 text-center text-foreground-muted">
              Type a teammate's zm name
            </Text>
          ) : null}
        </View>
      </ScrollView>
    </View>
  );
}

function ReadStatus(props: { status: Receipt }) {
  const now = useNowMinuteMs();
  return (
    <Text textRole="caption" className="px-1 text-foreground-muted">
      {receiptText(props.status, new Date(now))}
    </Text>
  );
}

function RoomRow(props: { item: RoomItem; now: Date; room: RoomContext }) {
  const { item, room } = props;
  if (item.kind === "time") {
    return (
      <Text textRole="caption" className="pt-4 pb-1 text-center text-foreground-muted">
        {stampLabel(item.at, props.now)}
      </Text>
    );
  }
  // The phone never shows a "new" divider: the chat opens at the newest message.
  if (item.kind === "new") return null;
  const first = item.messages[0]?.mail;
  if (first === undefined) return null;
  const label = item.nudge
    ? `${speaker(item.from)} · Urgent`
    : runLabel(first, { mine: item.mine, me: room.me, oneToOne: room.direct });
  return (
    <View className={cn("gap-0.5 pt-2", item.mine ? "items-end" : "items-start")}>
      {label !== null ? (
        <Text
          textRole="caption"
          className={cn(
            "px-3",
            item.nudge ? "font-t3-medium text-warning-foreground" : "text-foreground-muted",
          )}
        >
          {label}
        </Text>
      ) : null}
      {item.messages.map((message, index) => (
        <Bubble
          key={message.mail.id}
          mail={message.mail}
          parent={message.parent}
          tone={item.nudge ? "nudge" : item.mine ? "mine" : "theirs"}
          last={index === item.messages.length - 1}
          room={room}
        />
      ))}
    </View>
  );
}

type Tone = "mine" | "theirs" | "nudge";

// iMessage's own blue; the grey is the theme's subtle surface so dark mode reads right.
const BUBBLE: Record<Tone, string> = {
  mine: "bg-[#0a84ff]",
  theirs: "bg-subtle",
  nudge: "border border-warning-border bg-card",
};

function Bubble(props: {
  mail: ZmTeamMail;
  parent: ZmTeamMail | undefined;
  tone: Tone;
  last: boolean;
  room: RoomContext;
}) {
  const { mail, parent, room, tone } = props;
  const mine = tone === "mine";
  const route = replyScope(mail, room.me);
  const onReply = route !== null && room.may[route] ? room.onReply : undefined;
  const ref = mail.ref?.startsWith("bd:") ? mail.ref.slice("bd:".length) : undefined;
  const textColor = mine ? "text-white" : "text-foreground";
  const parts = messageParts(mail.body, room.prefixes);
  return (
    <View className={cn("max-w-[85%] gap-0.5", mine ? "items-end" : "items-start")}>
      {parent ? (
        <Text textRole="caption" numberOfLines={1} className="px-3 text-foreground-muted">
          ↳ {parent.from === room.me ? "You" : speaker(parent.from)}: {parent.body.split("\n")[0]}
        </Text>
      ) : null}
      <Pressable
        onLongPress={onReply ? () => onReply(mail) : undefined}
        accessibilityHint={onReply ? "Hold to reply" : undefined}
        accessibilityActions={onReply ? [{ name: "longpress", label: "Reply" }] : undefined}
        onAccessibilityAction={onReply ? () => onReply(mail) : undefined}
        className={cn(
          "gap-0.5 rounded-[18px] px-3.5 py-2",
          BUBBLE[tone],
          props.last && (mine ? "rounded-br-md" : "rounded-bl-md"),
        )}
      >
        <MailText parts={parts} openIssue={room.openIssue} className={textColor} />
        {ref ? (
          <Text
            textRole="caption"
            className={mine ? "text-white/80" : "text-foreground-muted"}
            onPress={() => room.openIssue(ref)}
          >
            On {ref} ›
          </Text>
        ) : null}
      </Pressable>
      <MailTiles parts={parts} mine={mine} />
      {room.status?.id === mail.id ? <ReadStatus status={room.status} /> : null}
    </View>
  );
}

function Composer(props: {
  environmentId: EnvironmentId;
  chat: Conversation;
  /** The teammate in a chat with one, or everyone else in a group. */
  to: string | readonly string[] | undefined;
  me: string | undefined;
  projects: readonly ZmProject[];
  replyTo: ZmTeamMail | null;
  may: Readonly<Record<"everyone" | "sender", boolean>>;
  onCancelReply: () => void;
  onSent: () => void;
}) {
  const post = useAtomCommand(zmTeamPost, { label: "message the team", reportFailure: false });
  const answer = useAtomCommand(zmMailReply, { label: "reply to a message", reportFailure: false });
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [failure, setFailure] = useState<ReturnType<typeof zmAnswerFailure> | null>(null);
  const { replyTo, to } = props;

  if (!props.may.everyone && !props.may.sender) {
    return (
      <Text textRole="footnote" className="pt-2 text-foreground-muted">
        This phone can read Team chat but not send. Pair it again from Mezze on your Mac to send.
      </Text>
    );
  }

  const options = {
    replyTo,
    me: props.me,
    room: props.chat.id,
    projects: props.projects,
    picked: picked ?? personProject(props.projects, props.chat.mail)?.slug ?? null,
    ...(to === undefined ? {} : { to }),
  };
  const project = postProject(props.projects, options);
  const compose = composeTarget({ ...options, body: text.trim() });
  const allowed =
    compose !== null && (compose.kind === "reply" ? props.may.sender : props.may.everyone);
  // A chat with a teammate spans projects; zm still sends each message through one.
  const choosesProject = replyTo === null && to !== undefined && props.projects.length > 1;

  const send = async () => {
    if (compose === null || !allowed || sending) return;
    setSending(true);
    setFailure(null);
    const result =
      compose.kind === "reply"
        ? await answer({ environmentId: props.environmentId, input: compose.input })
        : await post({ environmentId: props.environmentId, input: compose.input });
    setSending(false);
    if (isAtomCommandInterrupted(result)) return;
    if (result._tag !== "Success") {
      setFailure(zmAnswerFailure(squashAtomCommandFailure(result)));
      return;
    }
    setText("");
    props.onSent();
  };

  const placeholder =
    replyTo === null
      ? `Message ${props.chat.title}`
      : `Reply to ${replyTo.from === props.me || replyRoute(replyTo, props.me) === "everyone" ? "everyone" : speaker(replyTo.from)}`;

  return (
    <View className="gap-2 pt-2">
      {replyTo !== null ? (
        <View className="flex-row items-center gap-2 px-2">
          <Text
            textRole="caption"
            numberOfLines={1}
            className="min-w-0 flex-1 text-foreground-muted"
          >
            ↳ {replyTo.from === props.me ? "You" : speaker(replyTo.from)}:{" "}
            {replyTo.body.split("\n")[0]}
          </Text>
          <Text textRole="caption" className="text-primary" onPress={props.onCancelReply}>
            Cancel
          </Text>
        </View>
      ) : null}
      <View className="flex-row items-end gap-2 rounded-[22px] border border-input-border bg-input py-1 pr-1 pl-4">
        <AppTextInput
          accessibilityLabel={placeholder}
          multiline
          value={text}
          onChangeText={setText}
          placeholder={placeholder}
          className="max-h-36 min-h-10 min-w-0 flex-1 py-2.5 text-base text-foreground"
        />
        <IconButton
          icon="arrow.up"
          accessibilityLabel="Send"
          variant="primary"
          disabled={!allowed || sending}
          onPress={() => void send()}
        />
      </View>
      {choosesProject && project !== undefined ? (
        <View className="flex-row px-1">
          <ListFilterMenu
            label={`via ${project.slug}`}
            accessibilityLabel="Send through project"
            actions={props.projects.map((entry) => ({
              id: entry.slug,
              title: entry.slug,
              state: entry.slug === project.slug ? "on" : "off",
            }))}
            onSelect={setPicked}
          />
        </View>
      ) : null}
      {failure ? (
        <ZmPlainError
          sentence={
            failure.detail === undefined
              ? "Your message wasn't sent. Mezze can't reach zm right now."
              : sendRefusal(failure.detail)
          }
          detail={failure.detail}
          actionLabel="Dismiss"
          onAction={() => setFailure(null)}
        />
      ) : null}
    </View>
  );
}
