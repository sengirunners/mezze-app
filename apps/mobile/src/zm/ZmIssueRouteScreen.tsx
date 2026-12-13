import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { briefAttachments, type ZmShownAttachment } from "@t3tools/zm-client/briefs";
import type { BdComment, ZmIssueDetail } from "@t3tools/zm-client/schema";
import { issueTexts, priorityWords, statusWords } from "@t3tools/zm-client/today";
import { useState } from "react";
import { KeyboardAvoidingView, Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../components/ui/AppActivityIndicator";
import { AppBar } from "../components/ui/AppBar";
import { AppText as Text, AppTextInput } from "../components/ui/AppText";
import { Button } from "../components/ui/Button";
import { ListSection } from "../components/ui/ListSection";
import { NavigationRow } from "../components/ui/NavigationRow";
import { ScreenScrollView as ScrollView } from "../components/ui/ScreenScrollView";
import { useEnvironmentQuery } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import { zmIssue, zmWorkComment } from "./state";
import { ZmAttachmentStrip } from "./ZmMedia";
import { ago } from "./ZmIssuesList";
import { ZmPlainError } from "./ZmPlainError";
import { zmAnswerFailure, zmFailure } from "./zmPlainErrors";

const MAX_CONTENT_WIDTH = 640;
const DESCRIPTION_LINES = 14;

/** One issue: what it is, where it stands, its comments, and a place to add one. */
export function ZmIssueRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId; readonly issueId: string }>) {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { environmentId, issueId } = route.params;
  const detail = useEnvironmentQuery(zmIssue({ environmentId, input: { id: issueId } }));
  const [openedAt] = useState(Date.now);

  let body;
  if (detail.data === null && detail.failure === null) {
    body = (
      <View className="items-center py-10">
        <AppActivityIndicator />
      </View>
    );
  } else if (detail.data === null) {
    const failure = zmFailure(detail.failure);
    body = (
      <ZmPlainError
        sentence={
          failure.kind === "plain" ? failure.sentence : "This phone isn't connected to that Mac."
        }
        detail={failure.kind === "plain" ? failure.detail : null}
        actionLabel="Try again"
        onAction={detail.refresh}
      />
    );
  } else {
    body = (
      <IssueBody
        detail={detail.data}
        environmentId={environmentId}
        attachments={briefAttachments(detail.data.issue, openedAt)}
        onCommented={detail.refresh}
      />
    );
  }

  return (
    <KeyboardAvoidingView
      className="flex-1"
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      keyboardVerticalOffset={insets.top}
    >
      <AppBar title="Issue" onBack={() => navigation.goBack()} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        className="flex-1"
        contentContainerClassName="px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <View className="w-full gap-6 self-center" style={{ maxWidth: MAX_CONTENT_WIDTH }}>
          {body}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function IssueBody(props: {
  readonly detail: ZmIssueDetail;
  readonly environmentId: EnvironmentId;
  readonly attachments: ReadonlyArray<ZmShownAttachment>;
  readonly onCommented: () => void;
}) {
  const navigation = useNavigation();
  const { issue, children, comments, holder } = props.detail;
  const facts = [
    statusWords(issue.status),
    priorityWords(issue.priority),
    holder ? `${holder.split("/")[0]} is on it` : issue.assignee ? issue.assignee : null,
    issue.updated_at ? `updated ${ago(issue.updated_at)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const done = children.filter((child) => child.status === "closed").length;
  const blockers = (issue.dependencies ?? []).filter(
    (dependency) => dependency.dependency_type === "blocks" && dependency.status !== "closed",
  );

  return (
    <>
      <View className="gap-2">
        <Text textRole="title" selectable className="font-t3-bold text-foreground">
          {issue.title}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          {facts}
        </Text>
      </View>
      {issue.description ? <LongText text={issue.description} /> : null}
      {issueTexts(issue).map(({ label, text }) => (
        <LongText key={label} label={label} text={text} />
      ))}
      {props.attachments.length > 0 ? (
        <ZmAttachmentStrip
          environmentId={props.environmentId}
          issueId={issue.id}
          attachments={props.attachments}
        />
      ) : null}
      {issue.status === "closed" && issue.close_reason ? (
        <View className="rounded-2xl bg-subtle p-4">
          <Text textRole="footnote" selectable className="text-foreground">
            Done: {issue.close_reason}
          </Text>
        </View>
      ) : null}
      {blockers.length > 0 ? (
        <ListSection title="Waiting on">
          {blockers.map((blocker) => (
            <NavigationRow
              key={blocker.id}
              title={blocker.title}
              subtitle={statusWords(blocker.status)}
              onPress={() =>
                navigation.navigate("ZmIssue", {
                  environmentId: props.environmentId,
                  issueId: blocker.id,
                })
              }
            />
          ))}
        </ListSection>
      ) : null}
      {children.length > 0 ? (
        <ListSection title={`Parts · ${done} of ${children.length} done`}>
          {children.map((child) => (
            <NavigationRow
              key={child.id}
              title={child.title}
              subtitle={statusWords(child.status)}
              subtitleNumberOfLines={1}
              onPress={() =>
                navigation.navigate("ZmIssue", {
                  environmentId: props.environmentId,
                  issueId: child.id,
                })
              }
            />
          ))}
        </ListSection>
      ) : null}
      <View className="gap-3">
        <Text textRole="footnote" className="px-2 font-t3-medium text-foreground-muted">
          {comments.length === 0 ? "Comments" : `Comments · ${comments.length}`}
        </Text>
        {comments.map((comment) => (
          <CommentBubble key={comment.id} comment={comment} />
        ))}
        <CommentComposer
          issueId={issue.id}
          environmentId={props.environmentId}
          onCommented={props.onCommented}
        />
      </View>
    </>
  );
}

/** A long text folded until Show more, under its label unless it is the description. */
function LongText(props: { readonly text: string; readonly label?: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <View className="gap-1">
      {props.label ? (
        <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
          {props.label}
        </Text>
      ) : null}
      <Text
        textRole="body"
        selectable
        numberOfLines={expanded ? undefined : DESCRIPTION_LINES}
        className="text-foreground"
      >
        {props.text}
      </Text>
      {props.text.split("\n").length > DESCRIPTION_LINES || props.text.length > 900 ? (
        <Text textRole="footnote" className="text-primary" onPress={() => setExpanded(!expanded)}>
          {expanded ? "Show less" : "Show more"}
        </Text>
      ) : null}
    </View>
  );
}

function CommentBubble(props: { readonly comment: BdComment }) {
  const { comment } = props;
  return (
    <View className="gap-1 rounded-[18px] bg-card px-4 py-3">
      <Text textRole="caption" className="font-t3-medium text-foreground-muted">
        {[comment.author, ago(comment.created_at)].filter(Boolean).join(" · ")}
      </Text>
      <Text textRole="body" selectable className="text-foreground">
        {comment.text}
      </Text>
    </View>
  );
}

function CommentComposer(props: {
  readonly issueId: string;
  readonly environmentId: EnvironmentId;
  readonly onCommented: () => void;
}) {
  const comment = useAtomCommand(zmWorkComment, {
    label: "comment on issue",
    reportFailure: false,
  });
  const allowed = useAtomValue(zmWorkComment.permissionAtom(props.environmentId));
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<ReturnType<typeof zmAnswerFailure> | null>(null);

  if (!allowed) {
    return (
      <Text textRole="footnote" className="px-2 text-foreground-muted">
        This phone can read issues but not comment. Pair it again from Mezze on your Mac to comment.
      </Text>
    );
  }

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setFailure(null);
    const result = await comment({
      environmentId: props.environmentId,
      input: { workId: `bd:${props.issueId}`, body },
    });
    setSending(false);
    if (isAtomCommandInterrupted(result)) return;
    if (result._tag !== "Success") {
      setFailure(zmAnswerFailure(squashAtomCommandFailure(result)));
      return;
    }
    setText("");
    props.onCommented();
  };

  return (
    <View className="gap-2.5">
      <AppTextInput
        accessibilityLabel="Add a comment"
        multiline
        value={text}
        onChangeText={setText}
        placeholder="Add a comment"
        className="min-h-20 rounded-2xl border border-input-border bg-input px-4 py-3 text-base text-foreground"
      />
      <View className="flex-row">
        <Button
          tone="primary"
          size="compact"
          label="Comment"
          disabled={text.trim().length === 0}
          loading={sending}
          onPress={() => void send()}
        />
      </View>
      {failure ? (
        <ZmPlainError
          sentence="Your comment wasn't sent. Mezze can't reach zm right now."
          detail={failure.detail}
          actionLabel="Dismiss"
          onAction={() => setFailure(null)}
        />
      ) : null}
    </View>
  );
}
