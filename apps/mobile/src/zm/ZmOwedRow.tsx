import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { owedView, type OwedAction } from "@t3tools/zm-client/owed";
import { useState } from "react";
import { Linking, Pressable, View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { useEnvironmentQuery } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import { zmOwed, zmSessionStop } from "./state";

const ACTIVE_RUN = new Set(["preparing", "queued", "starting", "running", "waiting"]);

/** The web's isLatestRunSettled: the latest run has ended and nothing else holds the thread. */
const turnEnded = (thread: Pick<EnvironmentThreadShell, "latestRun" | "runtime">) =>
  thread.latestRun !== null &&
  !ACTIVE_RUN.has(thread.latestRun.status) &&
  thread.runtime?.activeRunId !== thread.latestRun.runId;

/**
 * Fork seam above the phone's composer, once the latest run has settled: what this thread's own
 * zm session left unfinished, one plain sentence and at most one action per row. Nothing owed,
 * or no zm session behind the thread, shows nothing.
 */
export function ZmOwedRow(props: {
  readonly environmentId: EnvironmentId;
  readonly thread: Pick<EnvironmentThreadShell, "id" | "latestRun" | "runtime">;
}) {
  const ended = turnEnded(props.thread);
  const owed = useEnvironmentQuery(
    ended
      ? zmOwed({ environmentId: props.environmentId, input: { threadId: props.thread.id } })
      : null,
  );
  const [gapsOpen, setGapsOpen] = useState(false);
  if (!ended) return null;
  // A failed first check is not "nothing owed": say so in one muted line.
  if (owed.data === null && owed.error !== null) {
    return (
      <Text textRole="footnote" className="px-4 pb-2 text-foreground-muted">
        Could not check what this chat left running.
      </Text>
    );
  }
  const view = owedView(owed.data);
  if (view.rows.length === 0) return null;
  return (
    <View className="mx-4 mb-2 gap-1.5 rounded-2xl border border-border-subtle bg-card px-3 py-2.5">
      <Text textRole="footnote" accessibilityRole="header" className="font-medium text-foreground">
        Still running from this chat
      </Text>
      {view.rows.map((row) => (
        <View key={row.key} className="min-h-8 flex-row items-center gap-3">
          <Text textRole="footnote" className="min-w-0 flex-1 text-foreground">
            {row.sentence}
          </Text>
          {row.action ? (
            <OwedRowAction
              action={row.action}
              environmentId={props.environmentId}
              onChanged={owed.refresh}
            />
          ) : null}
        </View>
      ))}
      {owed.error !== null || view.incomplete ? (
        <Text textRole="footnote" className="text-foreground-muted">
          {owed.error !== null
            ? "Could not refresh this just now; it may be out of date."
            : "Part of this could not be checked just now."}
        </Text>
      ) : null}
      {view.unknown.length > 0 ? (
        <View className="gap-1">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: gapsOpen }}
            onPress={() => setGapsOpen((was) => !was)}
            hitSlop={6}
          >
            <Text textRole="footnote" className="text-foreground-muted">
              Work started outside zm may not show here · {gapsOpen ? "Hide" : "Details"}
            </Text>
          </Pressable>
          {gapsOpen
            ? view.unknown.map((gap) => (
                <Text
                  key={`${gap.kind}:${gap.name}:${gap.why}`}
                  textRole="footnote"
                  className="text-foreground-muted"
                >
                  {gap.name.replaceAll("_", " ")}: {gap.why}
                </Text>
              ))
            : null}
        </View>
      ) : null}
    </View>
  );
}

function RowButton(props: {
  readonly label: string;
  readonly onPress: () => void;
  readonly tone?: "danger";
  readonly disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled === true }}
      disabled={props.disabled}
      onPress={props.onPress}
      hitSlop={6}
      className="shrink-0 active:opacity-70"
    >
      <Text
        textRole="footnote"
        className={props.tone === "danger" ? "text-danger-foreground" : "text-foreground"}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

function OwedRowAction(props: {
  readonly action: OwedAction;
  readonly environmentId: EnvironmentId;
  readonly onChanged: () => void;
}) {
  const navigation = useNavigation();
  const { action } = props;
  if (action.kind === "open_url") {
    return (
      <RowButton
        label="Open"
        onPress={() => void Linking.openURL(action.url).catch(() => undefined)}
      />
    );
  }
  if (action.kind === "open_decisions") {
    return (
      <RowButton
        label="Open"
        onPress={() =>
          navigation.dispatch(
            StackActions.push("ZmDecision", {
              environmentId: props.environmentId,
              askId: action.askId,
            }),
          )
        }
      />
    );
  }
  return (
    <StopHelper
      address={action.address}
      environmentId={props.environmentId}
      onStopped={props.onChanged}
    />
  );
}

/** Stop, confirmed once; hidden without the scope to stop a session. */
function StopHelper(props: {
  readonly address: string;
  readonly environmentId: EnvironmentId;
  readonly onStopped: () => void;
}) {
  const stop = useAtomCommand(zmSessionStop, "stop the helper");
  const canStop = useAtomValue(zmSessionStop.permissionAtom(props.environmentId));
  const [phase, setPhase] = useState<"idle" | "confirming" | "stopping" | "stopped">("idle");
  if (!canStop) return null;
  if (phase === "stopped") {
    return (
      <Text textRole="footnote" className="shrink-0 text-foreground-muted">
        Stopped
      </Text>
    );
  }
  if (phase === "idle") return <RowButton label="Stop" onPress={() => setPhase("confirming")} />;
  return (
    <View className="shrink-0 flex-row gap-3">
      <RowButton
        label="Stop it"
        tone="danger"
        disabled={phase === "stopping"}
        onPress={async () => {
          setPhase("stopping");
          const result = await stop({
            environmentId: props.environmentId,
            input: { address: props.address },
          });
          if (result._tag === "Success") {
            setPhase("stopped");
            props.onStopped();
            return;
          }
          setPhase("idle");
        }}
      />
      <RowButton label="Cancel" onPress={() => setPhase("idle")} />
    </View>
  );
}
