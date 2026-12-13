import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  ScheduledTaskId,
} from "@t3tools/contracts";
import {
  attentionOf,
  type AutomationEntry,
  type AutomationGroup,
  type AutomationItem,
  buildAutomationList,
  describeDigest,
  engineNote,
  type GroupBy,
  noopNote,
  shareNote,
  runTickLabel,
  inTrouble,
  plainSchedule,
  plainStatus,
} from "@t3tools/zm-client/automationList";
import {
  cloudDiffSizeLabel,
  cloudProductLabel,
  cloudRunSendFailureWords,
  cloudRunStateLabel,
  type AutomationRun,
  type ZmCloudRun,
} from "@t3tools/zm-client/automations";
import { useState, type ReactNode } from "react";
import { Linking, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../components/ui/AppActivityIndicator";
import { AppBar } from "../components/ui/AppBar";
import { AppText as Text, AppTextInput } from "../components/ui/AppText";
import { Button } from "../components/ui/Button";
import { SymbolView } from "../components/ui/AppSymbol";
import * as Dialog from "../components/ui/Dialog";
import { EmptyState } from "../components/ui/EmptyState";
import { ListSection } from "../components/ui/ListSection";
import { Menu } from "../components/ui/Menu";
import { ScreenScrollView as ScrollView } from "../components/ui/ScreenScrollView";
import { SegmentedControl } from "../components/ui/SegmentedControl";
import { cn } from "../lib/cn";
import { serverEnvironment } from "../state/server";
import { readEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useEnvironmentQuery } from "../state/query";
import { zmCloudRunSend, zmCloudRuns } from "./state";
import { useAutomationItems } from "./useAutomationItems";
import { ZmPlainError } from "./ZmPlainError";
import { ZmTeamAutomations } from "./ZmTeamAutomations";
import { zmFailure } from "./zmPlainErrors";

const MAX_CONTENT_WIDTH = 640;

const GROUP_BY = [
  { value: "purpose", label: "Purpose" },
  { value: "desk", label: "Desk" },
  { value: "project", label: "Project" },
  { value: "runsOn", label: "Runs on" },
] as const satisfies ReadonlyArray<{ value: GroupBy; label: string }>;

/** Static colour per run state: the ticks never animate. */
const TICK: Record<AutomationRun["status"], string> = {
  succeeded: "bg-adaptive-emerald-600-400",
  failed: "bg-danger-foreground",
  expired: "bg-danger-foreground",
  lost: "bg-danger",
  skipped: "bg-subtle-strong",
  running: "bg-adaptive-sky-600-400",
};

const HEALTH_DOT: Record<AutomationItem["summary"]["health"], string> = {
  healthy: "bg-adaptive-emerald-600-400",
  degraded: "bg-warning",
  paused: "bg-subtle-strong",
};

/**
 * One Mac's automations (the desktop's Automations surface): Needs you open first, then
 * groups by purpose with families folded and rolled up, Services apart with their health.
 * Opened from the Today tab's automations row.
 */
export function ZmAutomationsRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId }>) {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { environmentId } = route.params;
  const { items, automationsFailure, tasksError, refresh } = useAutomationItems(
    environmentId,
    true,
  );
  const [groupBy, setGroupBy] = useState<GroupBy>("purpose");
  // Needs you starts open, groups folded; a tap overrides either.
  const [opened, setOpened] = useState<ReadonlyMap<string, boolean>>(new Map());
  const isOpen = (key: string, fallback: boolean) => opened.get(key) ?? fallback;
  const toggle = (key: string, fallback: boolean) =>
    setOpened((current) => new Map(current).set(key, !isOpen(key, fallback)));

  let body: ReactNode;
  if (automationsFailure !== null || tasksError !== null) {
    const failure = automationsFailure === null ? null : zmFailure(automationsFailure);
    body = (
      <ZmPlainError
        sentence={
          failure === null
            ? "Mezze couldn't load this Mac's scheduled tasks."
            : failure.kind === "plain"
              ? failure.sentence
              : "This Mac isn't running Mezze, so it has no automations list."
        }
        detail={failure?.kind === "plain" ? failure.detail : tasksError}
        actionLabel="Try again"
        onAction={refresh}
      />
    );
  } else if (items === null) {
    body = (
      <View className="items-center py-10">
        <AppActivityIndicator />
      </View>
    );
  } else if (items.length === 0) {
    body = (
      <EmptyState
        variant="plain"
        title="No automations yet"
        detail="Start one from Mezze on your Mac, in Automations."
      />
    );
  } else {
    const list = buildAutomationList(items, { groupBy, label: null });
    const row = (item: AutomationItem, index: number) => (
      <AutomationRow
        key={item.taskId}
        environmentId={environmentId}
        item={item}
        first={index === 0}
        onChanged={refresh}
      />
    );
    const healthy = list.services.filter((item) => item.summary.health === "healthy").length;
    body = (
      <View className="gap-5">
        <SegmentedControl
          options={GROUP_BY}
          selected={groupBy}
          onSelect={setGroupBy}
          size="compact"
        />
        {list.needsYou.length > 0 ? (
          <FoldSection
            title="Needs you"
            count={list.needsYou.length}
            rollup=""
            warning
            open={isOpen("needs-you", true)}
            onToggle={() => toggle("needs-you", true)}
          >
            {list.needsYou.map(row)}
          </FoldSection>
        ) : null}
        {list.groups.map((group) => (
          <GroupSection
            key={`${groupBy}:${group.key}`}
            group={group}
            open={isOpen(`${groupBy}:${group.key}`, false)}
            onToggle={() => toggle(`${groupBy}:${group.key}`, false)}
            isOpen={isOpen}
            toggle={toggle}
            row={row}
          />
        ))}
        {list.services.length > 0 ? (
          <FoldSection
            title="Services"
            count={list.services.length}
            rollup={`${healthy}/${list.services.length} healthy`}
            open={isOpen("services", false)}
            onToggle={() => toggle("services", false)}
          >
            {list.services.map((item, index) => (
              <View
                key={item.taskId}
                className={cn(
                  "min-h-12 flex-row items-center gap-3 px-4 py-3",
                  index > 0 && "border-t border-border-subtle",
                )}
              >
                <HealthDot item={item} />
                <Text textRole="body" numberOfLines={1} className="min-w-0 shrink text-foreground">
                  {item.title}
                </Text>
              </View>
            ))}
          </FoldSection>
        ) : null}
      </View>
    );
  }
  // Shown with or without automations: an agent can start a cloud run on a Mac with none.
  const cloudRuns =
    items === null ? null : (
      <FoldSection
        title="Cloud runs"
        rollup="Tasks handed to a cloud sandbox"
        open={isOpen("cloud-runs", false)}
        onToggle={() => toggle("cloud-runs", false)}
      >
        <CloudRunList environmentId={environmentId} />
      </FoldSection>
    );

  const team = (
    <FoldSection
      title="Team"
      rollup="Every job in zm, on every machine"
      open={isOpen("team", false)}
      onToggle={() => toggle("team", false)}
    >
      <ZmTeamAutomations environmentId={environmentId} />
    </FoldSection>
  );

  return (
    <View collapsable={false} className="flex-1">
      <AppBar title="Automations" onBack={() => navigation.goBack()} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <View className="w-full gap-5 self-center" style={{ maxWidth: MAX_CONTENT_WIDTH }}>
          {team}
          {body}
          {cloudRuns}
        </View>
      </ScrollView>
    </View>
  );
}

function Chevron(props: { readonly open: boolean }) {
  return (
    <SymbolView
      name={props.open ? "chevron.down" : "chevron.right"}
      size={12}
      tintColorClassName="accent-chevron"
      type="monochrome"
    />
  );
}

/** A section whose title row folds it; folded, the title row carries the roll-up. */
function FoldSection(props: {
  readonly title: string;
  readonly count?: number;
  readonly rollup: string;
  readonly warning?: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  return (
    <View className="gap-2">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: props.open }}
        accessibilityLabel={[
          props.title,
          props.count === undefined ? null : String(props.count),
          props.open ? null : props.rollup,
        ]
          .filter(Boolean)
          .join(", ")}
        onPress={props.onToggle}
        hitSlop={6}
        className="min-w-0 flex-row items-center gap-2 px-2 active:opacity-70"
      >
        <Chevron open={props.open} />
        <Text
          textRole="footnote"
          className={cn(
            "shrink-0 font-t3-medium",
            props.warning ? "text-warning-foreground" : "text-foreground-muted",
          )}
        >
          {props.title}
        </Text>
        {props.count === undefined ? null : (
          <Text textRole="footnote" className="shrink-0 tabular-nums text-foreground-muted">
            {props.count}
          </Text>
        )}
        {props.open || props.rollup === "" ? null : (
          <Text
            textRole="footnote"
            numberOfLines={1}
            className="min-w-0 shrink text-foreground-muted"
          >
            {props.rollup}
          </Text>
        )}
      </Pressable>
      {props.open ? <ListSection>{props.children}</ListSection> : null}
    </View>
  );
}

/** Mounted only while its section is open: each read asks GitHub about every run shown. */
function CloudRunList(props: { readonly environmentId: EnvironmentId }) {
  const runs = useEnvironmentQuery(zmCloudRuns({ environmentId: props.environmentId, input: {} }));
  if (runs.data === null) {
    return (
      <View className="px-4 py-3">
        {runs.error ? (
          <Text textRole="footnote" className="text-foreground-muted">
            Couldn't load cloud runs.
          </Text>
        ) : (
          <AppActivityIndicator />
        )}
      </View>
    );
  }
  if (runs.data.runs.length === 0) {
    return (
      <View className="px-4 py-3">
        <Text textRole="footnote" className="text-foreground-muted">
          No cloud runs yet.
        </Text>
      </View>
    );
  }
  return runs.data.runs.map((run, index) => (
    <CloudRunRow
      key={run.runId}
      environmentId={props.environmentId}
      run={run}
      first={index === 0}
    />
  ));
}

function CloudRunRow(props: {
  readonly environmentId: EnvironmentId;
  readonly run: ZmCloudRun;
  readonly first: boolean;
}) {
  const { run } = props;
  const canMessage = useAtomValue(zmCloudRunSend.permissionAtom(props.environmentId));
  const [replying, setReplying] = useState(false);
  const open = (url: string) => () => void Linking.openURL(url).catch(() => undefined);
  return (
    <View className={cn("gap-1 px-4 py-3", !props.first && "border-t border-border-subtle")}>
      <Text textRole="body" className="text-foreground">
        {cloudRunStateLabel(run.state)}
      </Text>
      <Text textRole="footnote" numberOfLines={1} className="text-foreground-muted">
        {run.repo} · {cloudProductLabel(run.target)} · {run.environment?.label ?? "default"}
        {run.diff && (run.diff.files > 0 || run.state === "ready")
          ? ` · ${cloudDiffSizeLabel(run.diff)}`
          : null}
      </Text>
      <View className="flex-row gap-4">
        <Pressable accessibilityRole="link" onPress={open(run.sessionUrl)} hitSlop={6}>
          <Text textRole="footnote" className="text-foreground">
            {run.target === "codex-cloud" ? "Task" : "Session"}
          </Text>
        </Pressable>
        {run.pullRequest ? (
          <Pressable accessibilityRole="link" onPress={open(run.pullRequest.url)} hitSlop={6}>
            <Text textRole="footnote" className="text-foreground">
              Pull request
            </Text>
          </Pressable>
        ) : null}
        {run.target === "claude-cloud" && canMessage ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: replying }}
            onPress={() => setReplying((was) => !was)}
            hitSlop={6}
          >
            <Text textRole="footnote" className="text-foreground">
              Message
            </Text>
          </Pressable>
        ) : null}
      </View>
      {replying && run.target === "claude-cloud" && canMessage ? (
        <CloudRunReply environmentId={props.environmentId} runId={run.runId} />
      ) : null}
    </View>
  );
}

/**
 * One more message to the run's session. Claude Code queues it and does not wait, so what shows
 * is that it was sent; the session's reply is read on claude.ai.
 */
function CloudRunReply(props: { readonly environmentId: EnvironmentId; readonly runId: string }) {
  const send = useAtomCommand(zmCloudRunSend, {
    label: "zm cloud run send",
    reportFailure: false,
  });
  const [text, setText] = useState("");
  const [phase, setPhase] = useState<"idle" | "sending" | "sent">("idle");
  const [failure, setFailure] = useState<string | null>(null);
  const sending = phase === "sending";

  const submit = async () => {
    const message = text.trim();
    if (message === "" || sending) return;
    setPhase("sending");
    setFailure(null);
    const result = await send({
      environmentId: props.environmentId,
      input: { runId: props.runId, message },
    });
    if (result._tag === "Success") {
      setText("");
      setPhase("sent");
      return;
    }
    const error = squashAtomCommandFailure(result);
    setPhase("idle");
    setFailure(
      cloudRunSendFailureWords(
        error instanceof Error ? error.message : String(error),
        isAtomCommandInterrupted(result),
      ),
    );
  };

  return (
    <View className="gap-2 pt-1.5">
      <AppTextInput
        accessibilityLabel="Message to the cloud session"
        multiline
        autoFocus
        editable={!sending}
        value={text}
        onChangeText={(value) => {
          setText(value);
          setPhase("idle");
          setFailure(null);
        }}
        placeholder="A correction, or an answer to what it was stuck on"
        className="min-h-16 rounded-2xl border border-input-border bg-input px-4 py-3 text-base text-foreground"
      />
      <View className="flex-row">
        <Button
          tone="primary"
          size="compact"
          label="Send"
          disabled={text.trim() === ""}
          loading={sending}
          onPress={() => void submit()}
        />
      </View>
      {phase === "sent" ? (
        <Text
          textRole="footnote"
          accessibilityLiveRegion="polite"
          className="text-foreground-muted"
        >
          Sent. Its reply is read on claude.ai, in the session.
        </Text>
      ) : null}
      {failure !== null ? (
        <Text
          textRole="footnote"
          accessibilityLiveRegion="polite"
          className="text-danger-foreground"
        >
          Not sent: {failure}
        </Text>
      ) : null}
    </View>
  );
}

function GroupSection(props: {
  readonly group: AutomationGroup;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly isOpen: (key: string, fallback: boolean) => boolean;
  readonly toggle: (key: string, fallback: boolean) => void;
  readonly row: (item: AutomationItem, index: number) => ReactNode;
}) {
  const { group } = props;
  const entry = (child: AutomationEntry, index: number) => {
    if (child.kind === "task") return props.row(child.item, index);
    const key = `family:${group.key}:${child.family}`;
    const open = props.isOpen(key, false);
    return (
      <View key={key} className={cn(index > 0 && "border-t border-border-subtle")}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={`${child.family}, ${child.items.length}, ${child.rollup}`}
          onPress={() => props.toggle(key, false)}
          className="min-h-12 flex-row items-center gap-3 bg-card px-4 py-3 active:opacity-70"
        >
          <Chevron open={open} />
          <Text textRole="body" numberOfLines={1} className="shrink-0 text-foreground">
            {child.family}
          </Text>
          <Text textRole="footnote" className="shrink-0 tabular-nums text-foreground-muted">
            {child.items.length}
          </Text>
          <Text
            textRole="footnote"
            numberOfLines={1}
            className="min-w-0 shrink text-foreground-muted"
          >
            {child.rollup}
          </Text>
        </Pressable>
        {open ? (
          <View className="border-t border-border-subtle pl-4">
            {child.items.map((item, member) => props.row(item, member))}
          </View>
        ) : null}
      </View>
    );
  };
  return (
    <FoldSection
      title={group.title}
      count={group.count}
      rollup={group.rollup}
      open={props.open}
      onToggle={props.onToggle}
    >
      {group.entries.map(entry)}
    </FoldSection>
  );
}

function HealthDot(props: { readonly item: AutomationItem }) {
  return (
    <View
      accessibilityLabel={props.item.summary.health}
      className={cn("size-2.5 rounded-full", HEALTH_DOT[props.item.summary.health])}
    />
  );
}

/** The last runs, oldest on the left so the newest sits nearest the row's text end. */
function RunTicks(props: { readonly runs: ReadonlyArray<AutomationRun> }) {
  if (props.runs.length === 0) return null;
  // Hermes has no Array#toReversed.
  const runs = [...props.runs].reverse();
  return (
    <View
      accessible
      accessibilityLabel={`Last runs: ${runs.map(runTickLabel).join(", ")}`}
      className="flex-row items-center gap-0.5"
    >
      {runs.map((run) => (
        <View key={run.id} className={cn("h-3 w-1 rounded-sm", TICK[run.status])} />
      ))}
    </View>
  );
}

function AutomationRow(props: {
  readonly environmentId: EnvironmentId;
  readonly item: AutomationItem;
  readonly first: boolean;
  readonly onChanged: () => void;
}) {
  const { item, environmentId } = props;
  const navigation = useNavigation();
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState(false);
  const runNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "automation run now",
    reportFailure: false,
  });
  const setEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "automation pause",
    reportFailure: false,
  });
  const act = async (action: "run" | "toggle") => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    setBusy(true);
    const id = ScheduledTaskId.make(item.taskId);
    const result =
      action === "run"
        ? await runNow({ environmentId, input: { id } })
        : await setEnabled({ environmentId, input: { id, enabled: !item.enabled } });
    setBusy(false);
    props.onChanged();
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      Dialog.alert("Could not update the automation", String(squashAtomCommandFailure(result)));
    }
  };
  const attention = inTrouble(item) ? attentionOf(item) : null;
  // On a Needs you row, a tap opens whoever is on it: the fix agent's thread or the ask.
  const lastThreadId =
    attention?.kind === "fixing" ? attention.threadId : (item.summary.runs[0]?.threadId ?? null);
  const lastUrl = item.summary.runs[0]?.url ?? null;
  const openLast =
    attention?.kind === "asked"
      ? () =>
          navigation.dispatch(
            StackActions.push("ZmDecision", { environmentId, askId: attention.askId }),
          )
      : lastThreadId !== null
        ? () =>
            navigation.dispatch(
              StackActions.push("Thread", { environmentId, threadId: lastThreadId }),
            )
        : lastUrl !== null
          ? () => void Linking.openURL(lastUrl).catch(() => undefined)
          : undefined;
  const runnable = item.summary.action === "agent" && item.summary.scheduleText !== null;
  const schedule = plainSchedule(item.summary);
  const status = plainStatus(item);
  const engine = engineNote(item.summary.runs[0]);
  const noops = noopNote(item.summary);
  const unshared = shareNote(item.summary);
  const digest = describeDigest(item);
  const suggestions = item.summary.digest?.suggestions ?? [];

  return (
    <View
      className={cn(
        "flex-row items-center gap-3 bg-card py-2 pl-4",
        !props.first && "border-t border-border-subtle",
      )}
    >
      <HealthDot item={item} />
      <Pressable
        accessibilityRole={openLast ? "button" : undefined}
        accessibilityHint={
          openLast === undefined
            ? undefined
            : attention?.kind === "asked"
              ? "Opens the decision"
              : attention?.kind === "fixing"
                ? "Opens the fix agent's thread"
                : "Opens the last run"
        }
        disabled={openLast === undefined}
        onPress={openLast}
        className="min-w-0 flex-1 gap-0.5 py-1 active:opacity-70"
      >
        <Text textRole="body" numberOfLines={1} className="text-foreground">
          {item.title}
        </Text>
        {item.summary.description === null ? null : (
          <Text textRole="caption" numberOfLines={2} className="text-foreground-muted">
            {item.summary.description}
          </Text>
        )}
        {digest === null ? null : (
          <Text textRole="caption" numberOfLines={8} className="text-foreground-muted">
            {[digest, ...suggestions.map((line, index) => `${index + 1}. ${line}`)].join("\n")}
          </Text>
        )}
        <Text
          textRole="footnote"
          numberOfLines={1}
          className={
            status.tone === "warning" ? "text-warning-foreground" : "text-foreground-muted"
          }
        >
          {`${schedule.charAt(0).toUpperCase()}${schedule.slice(1)} · ${status.text}${
            engine !== null && (status.at !== null || status.text === "Running now")
              ? ` ${engine}`
              : ""
          }${noops === null ? "" : ` · ${noops}`}${unshared === null ? "" : ` · ${unshared}`}${
            attention === null
              ? ""
              : attention.kind === "fixing"
                ? " · Agent fixing"
                : attention.kind === "reporting"
                  ? ` · Reporting → ${attention.work}`
                  : attention.kind === "held"
                    ? ` · Held by ${attention.work}`
                    : " · Asked you"
          }`}
        </Text>
      </Pressable>
      <RunTicks runs={item.summary.runs} />
      <Menu
        actions={[
          ...(runnable
            ? [{ id: "run", title: "Run now", attributes: { disabled: !canOperate || busy } }]
            : []),
          {
            id: "toggle",
            title: item.enabled ? "Pause" : "Resume",
            attributes: { disabled: !canOperate || busy },
          },
        ]}
        onPressAction={({ nativeEvent }) => {
          if (nativeEvent.event === "run" || nativeEvent.event === "toggle") {
            void act(nativeEvent.event);
          }
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Actions for ${item.title}`}
          disabled={busy}
          className="h-11 w-11 items-center justify-center"
        >
          {busy ? (
            <AppActivityIndicator />
          ) : (
            <SymbolView
              name="ellipsis"
              size={18}
              tintColorClassName="accent-icon"
              type="monochrome"
            />
          )}
        </Pressable>
      </Menu>
    </View>
  );
}
