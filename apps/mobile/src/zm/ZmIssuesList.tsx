import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import { buildAutomationList } from "@t3tools/zm-client/automationList";
import { asksForReader, groupAsks } from "@t3tools/zm-client/decisions";
import {
  opensOnPhone,
  priorityWords,
  statusWords,
  todaySections,
  type TodayIssue,
} from "@t3tools/zm-client/today";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { EmptyState } from "../components/ui/EmptyState";
import { ListSection } from "../components/ui/ListSection";
import { NavigationRow } from "../components/ui/NavigationRow";
import { cn } from "../lib/cn";
import { relativeTime } from "../lib/time";
import { useEnvironmentQuery } from "../state/query";
import { zmDecisions, zmIssueBoard } from "./state";
import { useAutomationItems } from "./useAutomationItems";
import { ZmPlainError } from "./ZmPlainError";
import { zmFailure } from "./zmPlainErrors";

const DONE_ROWS = 8;

/** The reader's clock minus UTC, in minutes, so "today" is theirs. */
const readerUtcOffset = () => -new Date().getTimezoneOffset();

/** One Mac's issues, what needs the reader first. */
export function ZmIssuesList(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string | null;
  readonly visible: boolean;
  readonly onShowDecisions: () => void;
}) {
  const navigation = useNavigation();
  const [utcOffset] = useState(readerUtcOffset);
  const [showAllDone, setShowAllDone] = useState(false);
  const board = useEnvironmentQuery(
    props.visible
      ? zmIssueBoard({ environmentId: props.environmentId, input: { utcOffset } })
      : null,
  );
  const decisions = useEnvironmentQuery(
    props.visible ? zmDecisions({ environmentId: props.environmentId, input: {} }) : null,
  );
  const automations = useAutomationItems(props.environmentId, props.visible);

  if (board.data === null && board.failure !== null) {
    const failure = zmFailure(board.failure);
    if (failure.kind === "not-z3") return null;
    return (
      <ZmPlainError
        sentence={failure.sentence}
        detail={failure.detail}
        actionLabel="Try again"
        onAction={board.refresh}
      />
    );
  }
  if (board.data === null) return null;

  const decisionsWaiting = decisions.data
    ? groupAsks(
        asksForReader(
          decisions.data.decisions,
          decisions.data.reader ?? [],
          decisions.data.readerPerson,
        ),
      ).length
    : 0;
  const sections = todaySections({
    board: board.data,
    decisions: decisions.data?.decisions ?? [],
    reader: decisions.data?.reader ?? [],
    utcOffset,
  });
  const automationItems = automations.items ?? [];
  const automationsNeedingYou =
    automationItems.length === 0
      ? 0
      : buildAutomationList(automationItems, { groupBy: "purpose", label: null }).needsYou.length;
  const openAutomations = () =>
    navigation.navigate("ZmAutomations", { environmentId: props.environmentId });
  const done = showAllDone ? sections.doneToday : sections.doneToday.slice(0, DONE_ROWS);
  const nothing =
    sections.needsYou.length +
      sections.working.length +
      sections.blocked.length +
      sections.doneToday.length +
      automationsNeedingYou ===
    0;

  return (
    <View className="gap-6">
      {props.label ? (
        <Text textRole="label" className="font-t3-medium uppercase text-foreground-muted">
          {props.label}
        </Text>
      ) : null}
      {decisionsWaiting > 0 || automationsNeedingYou > 0 || sections.needsYou.length > 0 ? (
        <ListSection title="Needs you">
          {decisionsWaiting > 0 ? (
            <NavigationRow
              title={
                decisionsWaiting === 1
                  ? "1 decision is waiting"
                  : `${decisionsWaiting} decisions are waiting`
              }
              titleClassName="font-t3-medium"
              leading={<View className="size-2.5 rounded-full bg-warning" />}
              onPress={props.onShowDecisions}
            />
          ) : null}
          {automationsNeedingYou > 0 ? (
            <NavigationRow
              title={
                automationsNeedingYou === 1
                  ? "1 automation needs you"
                  : `${automationsNeedingYou} automations need you`
              }
              titleClassName="font-t3-medium"
              leading={<View className="size-2.5 rounded-full bg-warning" />}
              onPress={openAutomations}
            />
          ) : null}
          {sections.needsYou.map((issue) => (
            <IssueRow key={issue.id} issue={issue} environmentId={props.environmentId} />
          ))}
        </ListSection>
      ) : null}
      {sections.working.length > 0 ? (
        <ListSection title="Being worked on">
          {sections.working.map((issue) => (
            <IssueRow key={issue.id} issue={issue} environmentId={props.environmentId} />
          ))}
        </ListSection>
      ) : null}
      {sections.blocked.length > 0 ? (
        <ListSection title="Stuck">
          {sections.blocked.map((issue) => (
            <IssueRow key={issue.id} issue={issue} environmentId={props.environmentId} />
          ))}
        </ListSection>
      ) : null}
      {sections.doneToday.length > 0 ? (
        <ListSection
          title={`Done today · ${sections.doneToday.length}`}
          trailing={
            sections.doneToday.length > DONE_ROWS ? (
              <Text
                textRole="footnote"
                className="px-2 text-primary"
                onPress={() => setShowAllDone(!showAllDone)}
              >
                {showAllDone ? "Show less" : "Show all"}
              </Text>
            ) : null
          }
        >
          {done.map((issue) => (
            <IssueRow key={issue.id} issue={issue} environmentId={props.environmentId} />
          ))}
        </ListSection>
      ) : null}
      {automationItems.length > 0 && automationsNeedingYou === 0 ? (
        <ListSection title="Automations">
          <NavigationRow
            title={
              automationItems.length === 1
                ? "1 automation"
                : `${automationItems.length} automations`
            }
            subtitle="None need you"
            onPress={openAutomations}
          />
        </ListSection>
      ) : null}
      {nothing ? (
        <EmptyState
          variant="plain"
          title="A quiet day"
          detail="Nothing is being worked on, and nothing needs you."
        />
      ) : null}
    </View>
  );
}

export const ago = (at: string) => {
  const since = relativeTime(at);
  return since === "<1m" ? "just now" : `${since} ago`;
};

const DOT: Readonly<Record<string, string>> = {
  in_progress: "bg-primary",
  in_review: "bg-primary",
  blocked: "bg-warning",
  closed: "bg-success",
};

function IssueRow(props: { readonly issue: TodayIssue; readonly environmentId: EnvironmentId }) {
  const navigation = useNavigation();
  const { issue } = props;
  const opens = opensOnPhone(issue.id);
  const subtitle = [
    issue.why === "for-you"
      ? "For you"
      : issue.why === "urgent"
        ? "Urgent"
        : priorityWords(issue.priority),
    issue.why ? statusWords(issue.status) : null,
    issue.holder,
    issue.at ? ago(issue.at) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <NavigationRow
      title={issue.title}
      subtitle={subtitle}
      subtitleNumberOfLines={1}
      leading={
        <View className={cn("size-2.5 rounded-full", DOT[issue.status] ?? "bg-subtle-strong")} />
      }
      trailing={opens ? undefined : null}
      onPress={
        opens
          ? () =>
              navigation.navigate("ZmIssue", {
                environmentId: props.environmentId,
                issueId: issue.id,
              })
          : undefined
      }
    />
  );
}
