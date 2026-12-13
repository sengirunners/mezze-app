import { useAtomValue } from "@effect/atom-react";
import { useIsFocused, useNavigation } from "@react-navigation/native";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { UPDATES_FEED } from "@t3tools/zm-client/copy";
import {
  postReach,
  replyReach,
  reportSender,
  TURN_INTO_DECISION,
} from "@t3tools/zm-client/decisions";
import type { ZmProject, ZmTeamMail } from "@t3tools/zm-client/schema";
import {
  conversations,
  isPost,
  messageParts,
  type NoticeLine,
  noticeLines,
  replyTarget,
  rowLabel,
  type SeenMarks,
  sendRefusal,
  speaker,
  type UpdateCard,
} from "@t3tools/zm-client/teamChat";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../components/ui/AppActivityIndicator";
import { AppBar } from "../components/ui/AppBar";
import { AppText as Text, AppTextInput } from "../components/ui/AppText";
import { Button } from "../components/ui/Button";
import { IconButton } from "../components/ui/IconButton";
import { ScreenScrollView as ScrollView } from "../components/ui/ScreenScrollView";
import { useEnvironmentQuery } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import { zmMail, zmMailReply, zmProjects, zmSessions } from "./state";
import { MailText, MailTiles } from "./ZmMailText";
import { ZmPlainError } from "./ZmPlainError";
import { PersonRow } from "./ZmTeamChat";
import { zmAnswerFailure, zmFailure } from "./zmPlainErrors";

const MAX_CONTENT_WIDTH = 640;
const NO_MARKS: SeenMarks = {};
const NO_PROJECTS: readonly ZmProject[] = [];

interface CardContext {
  readonly environmentId: EnvironmentId;
  readonly me: string | undefined;
  readonly prefixes: readonly string[];
  readonly openIssue: (id: string) => void;
  readonly mayReply: boolean;
  /** Null until zm ls answers: nothing that needs a live agent is offered before then. */
  readonly live: ReadonlySet<string> | null;
  readonly now: Date;
  readonly onSent: () => void;
}

/**
 * Agents' reports, newest first, each with its replies and who sees them; zm's own notices sit
 * folded at the end. A reply goes to the agent that posted.
 */
export function ZmUpdatesScreen(props: { readonly environmentId: EnvironmentId }) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { environmentId } = props;
  const target = { environmentId, input: {} };
  const focused = useIsFocused();
  const mail = useEnvironmentQuery(focused ? zmMail(target) : null);
  const projects = useEnvironmentQuery(focused ? zmProjects(target) : null).data ?? NO_PROJECTS;
  const sessions = useEnvironmentQuery(focused ? zmSessions(target) : null);
  const mayReply = useAtomValue(zmMailReply.permissionAtom(environmentId));
  const [now] = useState(() => new Date());
  const [showNotices, setShowNotices] = useState(false);

  let body;
  if (mail.data === null && mail.failure === null) {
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
    const updates = conversations(mail.data.mail, {
      me: mail.data.me,
      projects,
      marks: NO_MARKS,
      updates: mail.data.updates ?? [],
    }).updates;
    const { cards } = updates;
    const notices = noticeLines(updates.notices);
    const context: CardContext = {
      environmentId,
      me: mail.data.me,
      prefixes: projects.map((entry) => entry.slug),
      openIssue: (issueId) => navigation.navigate("ZmIssue", { environmentId, issueId }),
      mayReply,
      live:
        sessions.data === null
          ? null
          : new Set(sessions.data.sessions.map((session) => session.address)),
      now,
      onSent: mail.refresh,
    };
    const list = (entries: readonly UpdateCard[]) =>
      entries.map((card) => (
        <Card
          key={card.report.id}
          card={card}
          projects={projects.filter((entry) => card.projects.includes(entry.id))}
          context={context}
        />
      ));
    body = (
      <>
        <Text textRole="footnote" className="border-b border-border pb-2 text-foreground-muted">
          {UPDATES_FEED.purpose}
        </Text>
        {cards.length === 0 ? (
          <Text textRole="footnote" className="py-10 text-center text-foreground-muted">
            {UPDATES_FEED.empty}
          </Text>
        ) : (
          list(cards)
        )}
        {notices.length > 0 ? (
          <View className="gap-1.5 pt-3">
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: showNotices }}
              onPress={() => setShowNotices((value) => !value)}
            >
              <Text textRole="footnote" className="text-primary">
                {UPDATES_FEED.notices(notices.length)}
              </Text>
            </Pressable>
            {showNotices ? (
              <>
                <Text textRole="footnote" className="text-foreground-muted">
                  {UPDATES_FEED.noticesWhy}
                </Text>
                {notices.map((line) => (
                  <Notice
                    key={line.mail.id}
                    line={line}
                    projects={projects.filter((entry) => line.projects.includes(entry.id))}
                    context={context}
                  />
                ))}
              </>
            ) : null}
          </View>
        ) : null}
      </>
    );
  }

  return (
    <View className="flex-1">
      <AppBar title="Updates" onBack={() => navigation.goBack()} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        className="flex-1"
        contentContainerClassName="px-5 pt-2"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <View className="w-full self-center" style={{ maxWidth: MAX_CONTENT_WIDTH }}>
          {body}
        </View>
      </ScrollView>
    </View>
  );
}

/** One of zm's notices: one line, labelled zm, opened to read in full; nothing to answer or clear. */
function Notice(props: {
  readonly line: NoticeLine;
  readonly projects: readonly ZmProject[];
  readonly context: CardContext;
}) {
  const { mail, earlier } = props.line;
  const [open, setOpen] = useState(false);
  const head = ["zm", ...props.projects.map((project) => project.slug)].join(" · ");
  return (
    <View className="gap-1 border-b border-border py-2">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
      >
        <Text textRole="footnote" className="text-foreground-muted">
          {head} · {rowLabel(mail.created, props.context.now)}
          {earlier > 0 ? ` · ${UPDATES_FEED.earlier(earlier)}` : ""}
        </Text>
        {open ? null : (
          <Text textRole="body" numberOfLines={1} className="text-foreground">
            {mail.body.split("\n", 1)[0]}
          </Text>
        )}
      </Pressable>
      {open ? <MailBody mail={mail} context={props.context} /> : null}
    </View>
  );
}

function Card(props: {
  readonly card: UpdateCard;
  readonly projects: readonly ZmProject[];
  readonly context: CardContext;
}) {
  const { report, replies } = props.card;
  const { context } = props;
  const [open, setOpen] = useState(false);
  const [turned, setTurned] = useState(false);
  const [busy, setBusy] = useState(false);
  const reply = useAtomCommand(zmMailReply, "turn a report into a decision");
  const flagged = report.judged === "decision";
  const post = isPost(report);
  const target = replyTarget(props.card, context.me);
  const sender =
    context.live === null || target === undefined ? undefined : reportSender(target, context.live);
  const reach = post
    ? postReach(sender)
    : sender === undefined
      ? undefined
      : replyReach(report, sender);
  const unheard = target === undefined || (reach !== undefined && !reach.open);
  // A machine's group mailbox has no agent reading replies, but its next session files a card;
  // a resumable agent reads the request as a new turn.
  const mayTurn = sender === "live" || sender === "resumable" || report.from.startsWith("machine:");
  const turnIntoDecision = async () => {
    if (busy) return;
    setBusy(true);
    const result = await reply({
      environmentId: context.environmentId,
      input: { id: report.id, body: TURN_INTO_DECISION },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setTurned(true);
      context.onSent();
    }
  };
  return (
    <View className="gap-1.5 border-b border-border py-3">
      <View className="flex-row items-center gap-2">
        {props.projects.map((project) => (
          <View key={project.id} className="rounded-md border border-border px-1.5">
            <Text textRole="caption" className="text-foreground-muted">
              {project.slug}
            </Text>
          </View>
        ))}
        <Text textRole="footnote" numberOfLines={1} className="min-w-0 font-t3-medium">
          {post && report.from === context.me ? "You" : speaker(report.from)}
        </Text>
        {flagged ? (
          <Text textRole="caption" className="font-t3-medium text-warning-foreground">
            Decision?
          </Text>
        ) : null}
        <Text textRole="caption" className="ml-auto text-foreground-muted">
          {rowLabel(report.created, context.now)}
        </Text>
      </View>
      <MailBody mail={report} context={context} />
      {reach === undefined ? null : (
        <Text textRole="footnote" className="text-foreground-muted">
          {reach.line}
        </Text>
      )}
      {turned ? (
        <Text textRole="footnote" className="text-foreground-muted">
          Asked {speaker(report.from)} to file it as a decision; its card will show in Decisions.
        </Text>
      ) : null}
      <View className="flex-row items-center gap-4">
        {replies.length > 0 || (context.mayReply && !unheard) ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            onPress={() => setOpen((value) => !value)}
          >
            <Text textRole="footnote" className="text-primary">
              {replies.length === 0
                ? "Reply"
                : `${replies.length} ${replies.length === 1 ? "reply" : "replies"}`}
            </Text>
          </Pressable>
        ) : null}
        {flagged && context.mayReply && mayTurn && !turned ? (
          <Button
            tone="primary"
            size="compact"
            label="Turn into a decision"
            loading={busy}
            onPress={() => void turnIntoDecision()}
          />
        ) : null}
      </View>
      {open ? (
        <View className="gap-2 border-l-2 border-border pl-3">
          {replies.map((entry) => (
            <View key={entry.id} className="gap-0.5">
              <View className="flex-row items-baseline gap-2">
                <Text textRole="caption" className="font-t3-medium text-foreground">
                  {entry.from === context.me ? "You" : speaker(entry.from)}
                </Text>
                <Text textRole="caption" className="text-foreground-muted">
                  {rowLabel(entry.created, context.now)}
                </Text>
              </View>
              <MailBody mail={entry} context={context} />
            </View>
          ))}
          {context.mayReply && target !== undefined && !unheard ? (
            <ReplyBox report={target} context={context} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function MailBody(props: { readonly mail: ZmTeamMail; readonly context: CardContext }) {
  const parts = messageParts(props.mail.body, props.context.prefixes);
  return (
    <>
      <MailText parts={parts} openIssue={props.context.openIssue} className="text-foreground" />
      <MailTiles parts={parts} mine={false} />
    </>
  );
}

function ReplyBox(props: { readonly report: ZmTeamMail; readonly context: CardContext }) {
  const answer = useAtomCommand(zmMailReply, { label: "reply to an update", reportFailure: false });
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<ReturnType<typeof zmAnswerFailure> | null>(null);
  const send = async () => {
    const body = text.trim();
    if (body === "" || sending) return;
    setSending(true);
    setFailure(null);
    const result = await answer({
      environmentId: props.context.environmentId,
      input: { id: props.report.id, body },
    });
    setSending(false);
    if (isAtomCommandInterrupted(result)) return;
    if (result._tag !== "Success") {
      setFailure(zmAnswerFailure(squashAtomCommandFailure(result)));
      return;
    }
    setText("");
    props.context.onSent();
  };
  const placeholder = `Reply to ${speaker(props.report.from)}`;
  return (
    <View className="gap-2">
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
          accessibilityLabel="Send reply"
          variant="primary"
          disabled={text.trim() === "" || sending}
          onPress={() => void send()}
        />
      </View>
      {failure ? (
        <ZmPlainError
          sentence={
            failure.detail === undefined
              ? "Your reply wasn't sent. Mezze can't reach zm right now."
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

/** Teammates who wrote to you and you never wrote back; answering one moves it to your chats. */
export function ZmRequestsScreen(props: { readonly environmentId: EnvironmentId }) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { environmentId } = props;
  const target = { environmentId, input: {} };
  const focused = useIsFocused();
  const mail = useEnvironmentQuery(focused ? zmMail(target) : null);
  const projects = useEnvironmentQuery(focused ? zmProjects(target) : null).data ?? NO_PROJECTS;
  const [now] = useState(() => new Date());
  const me = mail.data?.me;
  const { requests } = conversations(mail.data?.mail ?? [], { me, projects, marks: NO_MARKS });
  return (
    <View className="flex-1">
      <AppBar title="Requests" onBack={() => navigation.goBack()} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1"
        contentContainerClassName="px-5 pt-2"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <View className="w-full self-center" style={{ maxWidth: MAX_CONTENT_WIDTH }}>
          <Text textRole="footnote" className="pb-1 text-foreground-muted">
            People you haven't written to. Reply and they move to your chats.
          </Text>
          {requests.map((chat) => (
            <PersonRow
              key={chat.id}
              chat={chat}
              me={me}
              now={now}
              onPress={() =>
                navigation.navigate("ZmConversation", { environmentId, conversationId: chat.id })
              }
            />
          ))}
        </View>
      </ScrollView>
    </View>
  );
}
