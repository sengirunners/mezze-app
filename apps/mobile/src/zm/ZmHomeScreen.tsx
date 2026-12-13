import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useIsFocused, useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import { addressedTo, groupAsks, routeAsks } from "@t3tools/zm-client/decisions";
import { groupSessions, sessionTitle } from "@t3tools/zm-client/sessionGroups";
import type { ZmDecision, ZmSession } from "@t3tools/zm-client/schema";
import { use, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../components/ui/AppText";
import { EmptyState } from "../components/ui/EmptyState";
import { useNowMinuteMs } from "../lib/clock";
import { ScreenScrollView as ScrollView } from "../components/ui/ScreenScrollView";
import { SegmentedControl } from "../components/ui/SegmentedControl";
import { cn } from "../lib/cn";
import { SettingsScreen } from "../features/settings/components/SettingsScreen";
import { useEnvironments } from "../state/environments";
import { useEnvironmentQuery } from "../state/query";
import { zmAllDecisions } from "./allDecisions";
import type { AllDecisions } from "./allDecisions.logic";
import { zmDecisions, zmSessions } from "./state";
import { decidedCards, splitNotChecked } from "./homeCards.logic";
import { useAskActions, ZmAskCard, ZmSignInOnMac } from "./ZmAskCard";
import { ZmDecidedCard } from "./ZmDecidedCard";
import { useReportOpenAsks } from "./zmPendingAnswers";
import { ZmIssuesList } from "./ZmIssuesList";
import { ZmPlainError } from "./ZmPlainError";
import { zmUnreadChatAcross } from "./teamChatMarks";
import { ZmTeamChat } from "./ZmTeamChat";
import { useZmPush } from "./zmPush";

const MAX_CONTENT_WIDTH = 640;
const GLANCE_ROWS = 4;

/** Connected servers; each one that is a Z3 shows its own decisions. */
export function useConnectedEnvironments() {
  const { environments, isReady } = useEnvironments();
  return {
    isReady,
    environments: environments.filter(
      (entry) => entry.connection.phase === "connected" && entry.serverConfig !== null,
    ),
  };
}

export type ZmHomeSection = "issues" | "decisions" | "chat";

const sections = (unreadChats: number) =>
  [
    { value: "decisions", label: "Needs you" },
    { value: "issues", label: "Work" },
    unreadChats > 0
      ? {
          value: "chat",
          label: `Chat ${unreadChats}`,
          accessibilityLabel: `Chat, ${unreadChats} unread`,
        }
      : { value: "chat", label: "Chat" },
  ] satisfies readonly {
    value: ZmHomeSection;
    label: string;
    accessibilityLabel?: string;
  }[];

/**
 * Z3's Home tab, where the app opens: Needs you (what agents ask you, merged across Macs), Work
 * (the issue board) and Team chat, from every connected Mac. Notifications open it on Needs you
 * or Chat.
 */
export function ZmHomeScreen(props: {
  readonly workspace?: boolean;
  readonly initial?: ZmHomeSection;
}) {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const [section, setSection] = useState<ZmHomeSection>(props.initial ?? "decisions");
  const { environments, isReady } = useConnectedEnvironments();
  const all = useAtomValue(zmAllDecisions(focused));
  const push = useZmPush(
    environments.map((entry) => entry.environmentId),
    all.base,
  );
  // Polls zm's mail while Home is on screen, so the Chat count shows from any part.
  const unreadChats = useAtomValue(
    zmUnreadChatAcross(
      JSON.stringify(focused ? environments.map((entry) => entry.environmentId) : []),
    ),
  );

  return (
    <SettingsScreen title="Home" workspaceRoot={props.workspace}>
      <KeyboardAvoidingView
        automaticOffset
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        className="flex-1"
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          className="flex-1"
          contentContainerClassName="px-5 pt-4"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        >
          <View className="w-full gap-6 self-center" style={{ maxWidth: MAX_CONTENT_WIDTH }}>
            {isReady && environments.length === 0 ? (
              <EmptyState
                title="Connect to your Mac"
                detail="Pair this phone with Mezze on your Mac to see your issues and answer what your agents ask."
                actionLabel="Pair with my Mac"
                onAction={() => navigation.navigate("ConnectionsNew")}
              />
            ) : (
              <SegmentedControl
                options={sections(unreadChats)}
                selected={section}
                onSelect={setSection}
                role="tab"
              />
            )}
            {push.state === "ask" ? (
              <EmptyState
                title="Know when you're needed"
                detail="Get a notification when an agent asks you to decide something, a teammate mentions you, or something is urgent. Nothing else."
                actionLabel="Turn on notifications"
                onAction={() => void push.turnOn()}
              />
            ) : push.state === "denied" ? (
              <ZmPlainError
                sentence="Notifications are off, so you'll only see new decisions and mentions here."
                actionLabel="Open Settings"
                onAction={push.openSettings}
              />
            ) : null}
            {section === "decisions" ? (
              <MergedDecisions
                all={all}
                environmentIds={environments.map((entry) => entry.environmentId)}
                labels={new Map(environments.map((entry) => [entry.environmentId, entry.label]))}
                visible={focused}
              />
            ) : (
              environments.map((entry) =>
                section === "issues" ? (
                  <ZmIssuesList
                    key={entry.environmentId}
                    environmentId={entry.environmentId}
                    label={environments.length > 1 ? entry.label : null}
                    visible={focused}
                    onShowDecisions={() => setSection("decisions")}
                  />
                ) : (
                  <ZmTeamChat
                    key={entry.environmentId}
                    environmentId={entry.environmentId}
                    label={environments.length > 1 ? entry.label : null}
                    visible={focused}
                  />
                ),
              )
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SettingsScreen>
  );
}

/**
 * Every connected Mac's decisions as one list (`zmAllDecisions`, the desktop's merge): each card
 * once, whichever Mac listed it, routed by whom it is for. A Mac that cannot be read is a Went
 * wrong row with Try again; its last list stays.
 */
function MergedDecisions(props: {
  readonly all: AllDecisions;
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly labels: ReadonlyMap<EnvironmentId, string>;
  readonly visible: boolean;
}) {
  const { all } = props;
  const registry = use(RegistryContext);
  const list = all.mine;
  const base = all.base;
  // Which Mac's copy of each card won: it reads the card's draft, item and attachments.
  const from = new Map(
    all.rows.flatMap((row) => (row.entry.ask ? [[row.entry.ask.id, row.from] as const] : [])),
  );
  const reader = list?.reader ?? [];
  const routed = list
    ? // Only rows a Mac of the reader's own lists: one seen only through someone else's is not theirs.
      routeAsks(list.decisions, reader, {
        machine: list.machine,
        person: list.readerPerson,
        people: list.people,
      })
    : undefined;
  const mine = splitNotChecked(routed ? groupAsks(routed.mine) : []).open;
  const everyone = splitNotChecked(routed ? groupAsks(routed.everyone) : []).open;
  // Cards zm could not check wait for an owner's release, after the open ones.
  const notChecked = splitNotChecked(
    routed ? groupAsks([...routed.mine, ...routed.everyone]) : [],
  ).notChecked;
  const cardReader = { names: reader, person: list?.readerPerson };
  const now = useNowMinuteMs();
  const { wentWrong, waiting, decided } = decidedCards(list?.decisions ?? [], cardReader, now);
  const people = (routed?.others ?? []).map((box) => ({ ...box, groups: groupAsks(box.entries) }));
  // Asks held for an outside party wait in that party's box, not on the reader.
  const boxes = (routed?.held ?? []).map((box) => ({ ...box, groups: groupAsks(box.entries) }));
  const listing = base ?? props.environmentIds[0];
  const actions = useAskActions(
    // Read only with a list; before one there are no cards to route.
    listing ?? ("" as EnvironmentId),
    [
      ...mine,
      ...everyone,
      ...notChecked,
      ...people.flatMap((box) => box.groups),
      ...boxes.flatMap((b) => b.groups),
      ...[...wentWrong, ...waiting, ...decided].map((entry) => ({
        primary: entry,
        duplicates: [],
      })),
    ],
    props.visible,
  );
  const refresh = (environmentId: string) =>
    registry.refresh(zmDecisions({ environmentId: environmentId as EnvironmentId, input: {} }));
  const refreshAll = () => {
    for (const environmentId of all.lists.keys()) refresh(environmentId);
  };

  const renderCard = (group: (typeof mine)[number]) => {
    const ask = group.primary.ask!;
    return (
      <ZmAskCard
        key={ask.id}
        group={group}
        addressedTo={addressedTo(group.primary, reader, list?.readerPerson)}
        reader={reader}
        readerPerson={list?.readerPerson}
        people={list?.people}
        action={actions.actionOf(group)}
        route={actions.routeOf(group)}
        environmentId={(from.get(ask.id) ?? listing) as EnvironmentId}
        onDecided={refreshAll}
        onRefused={actions.onRefused}
      />
    );
  };

  const renderDecided = (entry: ZmDecision) => (
    <ZmDecidedCard
      key={entry.ask!.id}
      entry={entry}
      reader={cardReader}
      via={actions.routeOf({ primary: entry, duplicates: [] }).answer}
      onRecorded={refreshAll}
    />
  );

  const reporters = props.environmentIds.map((environmentId) => (
    <OpenAsksReporter key={environmentId} environmentId={environmentId} visible={props.visible} />
  ));
  if (listing === undefined || (list === undefined && all.problems.length === 0)) {
    return <>{reporters}</>;
  }
  return (
    <View className="gap-4">
      {reporters}
      {all.problems.map((problem) => (
        <ZmPlainError
          key={problem.environmentId}
          sentence={`Items on ${
            problem.machine ??
            props.labels.get(problem.environmentId as EnvironmentId) ??
            "another Mac"
          } may be missing.`}
          actionLabel="Try again"
          onAction={() => refresh(problem.environmentId)}
        />
      ))}
      {props.environmentIds.map((environmentId) => (
        <EnvironmentAgents
          key={environmentId}
          environmentId={environmentId}
          visible={props.visible}
        />
      ))}
      {actions.needsSignIn ? <ZmSignInOnMac onCheckAgain={actions.recheck} /> : null}
      {list !== undefined &&
      all.complete &&
      mine.length + everyone.length + notChecked.length + wentWrong.length === 0 ? (
        <EmptyState
          variant="plain"
          title="You're all caught up"
          detail="Nothing needs a decision from you right now."
        />
      ) : null}
      {mine.length > 0 ? (
        <ZmSection label="Needs you" count={mine.length} atLeast={all.atLeast}>
          {mine.map(renderCard)}
        </ZmSection>
      ) : null}
      {everyone.length > 0 ? (
        <ZmSection label="For all owners" count={everyone.length}>
          {everyone.map(renderCard)}
        </ZmSection>
      ) : null}
      {notChecked.length > 0 ? (
        <ZmSection label="Not checked" count={notChecked.length}>
          {notChecked.map(renderCard)}
        </ZmSection>
      ) : null}
      {wentWrong.length > 0 ? (
        <ZmSection label="Went wrong" count={wentWrong.length}>
          {wentWrong.map(renderDecided)}
        </ZmSection>
      ) : null}
      {/* What waits on someone else folds here, uncounted, until it is the reader's turn. */}
      {people.length + boxes.length + waiting.length > 0 ? (
        <ZmSection label="Waiting on others" folded>
          {people.map((person) => (
            <ZmSection
              key={person.name}
              label={`For ${person.name}`}
              login={person.github}
              count={person.groups.length}
              folded
            >
              {person.groups.map(renderCard)}
            </ZmSection>
          ))}
          {boxes.map((box) => (
            <ZmSection
              key={box.key}
              label={`Waiting on ${box.title}`}
              count={box.groups.length}
              folded
            >
              {box.groups.map(renderCard)}
            </ZmSection>
          ))}
          {waiting.length > 0 ? (
            <ZmSection label="Approved, in progress" count={waiting.length} folded>
              {waiting.map(renderDecided)}
            </ZmSection>
          ) : null}
        </ZmSection>
      ) : null}
      {decided.length > 0 ? (
        <ZmSection label="Decided" count={decided.length} folded>
          {decided.map(renderDecided)}
        </ZmSection>
      ) : null}
    </View>
  );
}

/** Tells the held-answer store what this Mac lists as open (`useReportOpenAsks`). */
function OpenAsksReporter(props: {
  readonly environmentId: EnvironmentId;
  readonly visible: boolean;
}) {
  useReportOpenAsks(
    props.environmentId,
    props.visible ? zmDecisions({ environmentId: props.environmentId, input: {} }) : null,
  );
  return null;
}

function EnvironmentAgents(props: {
  readonly environmentId: EnvironmentId;
  readonly visible: boolean;
}) {
  const sessions = useEnvironmentQuery(
    props.visible ? zmSessions({ environmentId: props.environmentId, input: {} }) : null,
  );
  return sessions.data ? <AgentsGlance sessions={sessions.data.sessions} /> : null;
}

/** Whom the cards below are for; a folded section stays one line until opened. */
function ZmSection(props: {
  readonly label: string;
  /** A person's GitHub login, muted beside the label. */
  readonly login?: string | undefined;
  /** Left out on a fold that is never counted. */
  readonly count?: number;
  /** Some Mac's zm cut its list: the count is "at least". */
  readonly atLeast?: boolean;
  readonly folded?: boolean;
  readonly children: React.ReactNode;
}) {
  const [open, setOpen] = useState(props.folded !== true);
  return (
    <View className="gap-3">
      <Pressable
        accessibilityRole="button"
        accessibilityState={props.folded ? { expanded: open } : {}}
        disabled={props.folded !== true}
        onPress={() => setOpen((value) => !value)}
      >
        <Text textRole="label" className="font-t3-medium text-foreground-muted">
          {props.folded ? (open ? "▾ " : "▸ ") : ""}
          {props.label}
          {props.login ? <Text className="text-foreground-muted/70"> @{props.login}</Text> : null}
          {props.count === undefined ? "" : ` · ${props.count}${props.atLeast ? "+" : ""}`}
        </Text>
      </Pressable>
      {open ? props.children : null}
    </View>
  );
}

const STATE_DOT: Record<string, string> = {
  needs_human: "bg-warning",
  running: "bg-primary",
};

/** What the agents are doing, read-only: those that need you, then those working. */
function AgentsGlance(props: { readonly sessions: ReadonlyArray<ZmSession> }) {
  const needYou = props.sessions.filter((session) => session.state === "needs_human").length;
  const working = props.sessions.filter((session) => session.state === "running").length;
  const shown = groupSessions(
    props.sessions.filter(
      (session) => session.state === "needs_human" || session.state === "running",
    ),
  )
    .flatMap((group) => group.sessions)
    .slice(0, GLANCE_ROWS);
  const summary = [
    needYou > 0 ? `${needYou} need${needYou === 1 ? "s" : ""} you` : null,
    `${working} working`,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <View className="gap-2 rounded-[22px] border border-border bg-card p-4">
      <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
        Agents · {summary}
      </Text>
      {shown.map((session) => (
        <View key={session.address} className="flex-row items-center gap-2.5">
          <View
            className={cn("size-2 rounded-full", STATE_DOT[session.state] ?? "bg-subtle-strong")}
          />
          <Text textRole="footnote" numberOfLines={1} className="min-w-0 shrink text-foreground">
            {sessionTitle(session)}
          </Text>
          <Text textRole="caption" className="text-foreground-muted">
            {session.machine}
          </Text>
        </View>
      ))}
    </View>
  );
}
