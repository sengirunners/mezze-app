import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import { addressedTo } from "@t3tools/zm-client/decisions";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../components/ui/AppActivityIndicator";
import { AppBar } from "../components/ui/AppBar";
import { EmptyState } from "../components/ui/EmptyState";
import { ScreenScrollView as ScrollView } from "../components/ui/ScreenScrollView";
import { useEnvironments } from "../state/environments";
import { useEnvironmentQuery } from "../state/query";
import { notificationDecision } from "./homeCards.logic";
import { zmDecisions } from "./state";
import { useAskActions, ZmAskCard, ZmSignInOnMac } from "./ZmAskCard";
import { usePendingAnswer, useReportOpenAsks } from "./zmPendingAnswers";
import { ZmHomeScreen } from "./ZmHomeScreen";
import { ZmPlainError } from "./ZmPlainError";
import { zmFailure } from "./zmPlainErrors";

/** Opened from a notification: the one card it named, answered without leaving the sheet. */
export function ZmDecisionRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId; readonly askId: string }>) {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { isReady, presentationById } = useEnvironments();
  const source = presentationById.get(route.params.environmentId);
  const connected = source?.connection.phase === "connected";
  const seeAll = () => navigation.navigate("ZmDecisions");

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <AppBar
        title="Decision"
        onClose={() => navigation.goBack()}
        closeAccessibilityLabel="Close decision"
      />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1"
        contentContainerClassName="px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {connected ? (
          <NotificationDecision
            key={JSON.stringify([route.params.environmentId, route.params.askId])}
            {...route.params}
            seeAll={seeAll}
          />
        ) : isReady ? (
          <EmptyState
            title="Decision unavailable"
            detail="This phone isn't connected to the Mac that sent this notification."
            actionLabel="See all decisions"
            onAction={seeAll}
          />
        ) : (
          <AppActivityIndicator />
        )}
      </ScrollView>
    </View>
  );
}

function NotificationDecision({
  environmentId,
  askId,
  seeAll,
}: {
  readonly environmentId: EnvironmentId;
  readonly askId: string;
  readonly seeAll: () => void;
}) {
  const decisionsAtom = zmDecisions({ environmentId, input: {} });
  const decisions = useEnvironmentQuery(decisionsAtom);
  const { refresh, successResult } = decisions;
  // Home can have a cached answer. Wait for one fresh response, then keep the card mounted during polls.
  const [cached, setCached] = useState<typeof successResult | "pending">(
    successResult ?? "pending",
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- revalidate the notification against its source Mac
  useEffect(() => {
    if (cached && cached !== "pending") refresh();
  }, [cached, refresh]);
  if (cached && successResult && successResult !== cached) setCached(null);
  const list = cached || !decisions.isSuccess ? null : decisions.data;
  const result = notificationDecision(list, askId);
  const actions = useAskActions(environmentId, result.kind === "open" ? [result.group] : [], true);
  useReportOpenAsks(environmentId, decisionsAtom);
  // The store drops a completed send when the next inbox no longer lists its id.
  const sent = usePendingAnswer(environmentId, askId);
  const [settled, setSettled] = useState<string | null>(null);
  if (sent?.state.kind === "done" && sent.state.line !== settled) setSettled(sent.state.line);

  if (!list && decisions.failure === null) {
    return (
      <View className="items-center py-10">
        <AppActivityIndicator />
      </View>
    );
  } else if (!list) {
    const failure = zmFailure(decisions.failure);
    return (
      <ZmPlainError
        sentence={
          failure.kind === "plain" ? failure.sentence : "This phone isn't connected to that Mac."
        }
        detail={failure.kind === "plain" ? failure.detail : null}
        actionLabel="Try again"
        onAction={refresh}
      />
    );
  } else if (result.kind === "unavailable" && settled !== null) {
    return (
      <EmptyState
        title="Decision update"
        detail={settled}
        actionLabel="See all decisions"
        onAction={seeAll}
      />
    );
  } else if (result.kind === "unavailable") {
    return (
      <ZmPlainError
        sentence="This decision isn't available from that Mac right now."
        actionLabel="Try again"
        onAction={refresh}
        pending={decisions.isPending}
      />
    );
  } else if (result.kind !== "open") {
    const withdrawn = result.kind === "withdrawn";
    return (
      <EmptyState
        title={withdrawn ? "Question withdrawn" : "Already answered"}
        detail={
          withdrawn
            ? "The agent no longer needs an answer."
            : (settled ?? "An answer was recorded for this question.")
        }
        actionLabel="See all decisions"
        onAction={seeAll}
      />
    );
  } else {
    const { group } = result;
    return (
      <View className="gap-4">
        {actions.needsSignIn ? <ZmSignInOnMac onCheckAgain={actions.recheck} /> : null}
        <ZmAskCard
          group={group}
          addressedTo={addressedTo(group.primary, list.reader ?? [], list.readerPerson)}
          reader={list.reader ?? []}
          readerPerson={list.readerPerson}
          people={list.people}
          action={actions.actionOf(group)}
          route={actions.routeOf(group)}
          environmentId={environmentId}
          highlighted
          onDecided={refresh}
          onRefused={actions.onRefused}
        />
      </View>
    );
  }
}

/** Opened from a summary notification: every open decision. */
export function ZmDecisionsRouteScreen() {
  return <ZmHomeScreen initial="decisions" />;
}

/** Opened from a mention or urgent notification: Team chat. */
export function ZmChatRouteScreen() {
  return <ZmHomeScreen initial="chat" />;
}
