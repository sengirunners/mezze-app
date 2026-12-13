import type { EnvironmentId } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { agentTitle } from "@t3tools/zm-client/agents";
import { STATE } from "@t3tools/zm-client/copy";
import { askHeadline, notDoneAskIds } from "@t3tools/zm-client/decisions";
import type { ApprovedHand } from "@t3tools/zm-client/hand";
import { speaker } from "@t3tools/zm-client/teamChat";
import { AsyncResult, type AtomRegistry } from "effect/reactivity";

import { toastManager } from "../components/ui/toast";
import { getClientSettings } from "../hooks/useSettings";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
  setNotificationBadge,
} from "../threadNotifications";
import { decisionRoute } from "./zmDecisionRoute";
import { allDecisionsAtom } from "./all/allDecisions";
import { watchUnstartedHands } from "./hand/unstartedHands";
import { zmAgentsWatch, zmAutomations, zmInbox, zmMail } from "./state";
import { openZmSurface } from "./nav/recentThread";
import { askAlerts, NOTHING_SEEN, type ZmAlertSeen, zmAlertStep } from "./zmAlerts.logic";
import { setZmBadgeCount, lastThreadBadgeCount } from "./zmBadge";
import { startZmPasskeyNotice } from "./zmPasskeyNotice";
import { startZmUpdater } from "./zmUpdater";

const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const clip = (text: string) => (text.length > 140 ? `${text.slice(0, 139)}…` : text);

function banner(title: string, body: string, tag: string, onClick: () => void) {
  if (
    (document.visibilityState === "visible" && document.hasFocus()) ||
    typeof Notification === "undefined" ||
    Notification.permission !== "granted"
  )
    return;
  try {
    // zmAlerts plays T3's own sound when that setting is on.
    const notification = new Notification(title, { body: clip(body), tag, silent: true });
    notification.addEventListener("click", () => {
      notification.close();
      window.focus();
      void window.desktopBridge?.revealWindow().catch(() => undefined);
      onClick();
    });
  } catch {
    // Some browsers expose Notification but reject desktop presentation.
  }
}

interface ZmAlert {
  readonly title: string;
  readonly body: string;
  readonly tag: string;
  readonly type: "warning" | "error" | "info";
  readonly action: string;
  readonly open: () => void;
}

/** Like thread notifications: an in-app toast while Z3 has focus (if enabled), else a banner. */
function present(alert: ZmAlert, inApp: boolean, desktop: boolean) {
  if (inApp && document.visibilityState === "visible" && document.hasFocus()) {
    const id = toastManager.add({
      type: alert.type,
      title: alert.title,
      description: clip(alert.body),
      data: { hideCopyButton: true },
      actionProps: {
        children: alert.action,
        onClick: () => {
          toastManager.close(id);
          alert.open();
        },
      },
    });
    return;
  }
  if (desktop) banner(alert.title, alert.body, alert.tag, alert.open);
}

/**
 * Alerts (and the sound) for new zm asks, defaults zm applied, needs-human mail, Team chat, failing
 * automations, agents here stopped at a prompt and approved hand briefs whose agent never started on
 * the primary environment, and the open asks on the Dock badge, through T3's own notification path
 * and its Notifications setting. Also offers a restart when a Z3 update is ready (`zmUpdater.ts`).
 */
export function startZmAlerts(registry: AtomRegistry.AtomRegistry, router: AnyRouter): () => void {
  let stopEnvironment = () => {};
  let seen: ZmAlertSeen = NOTHING_SEEN;
  // A click opens the surface that holds it in the right panel of the chat on screen.
  // With no chat to open it in, a decision falls back to the Decisions page.
  const onDecisionsPage = () => router.state.location.pathname === "/decisions";
  const go = (extensionId: string) => () => {
    if (extensionId === "zm-decisions" && onDecisionsPage()) return;
    if (!openZmSurface(router, extensionId))
      void router.navigate({ to: extensionId === "zm-decisions" ? "/decisions" : "/" });
  };
  // Once per launch: briefs approved on a Z3 that could not start them, offered at the top of Decisions.
  const offerHands = (entries: ReadonlyArray<ApprovedHand>) => {
    const { notificationMode, inAppNotificationsEnabled: inApp } = getClientSettings();
    present(
      {
        title:
          entries.length === 1
            ? "Your agent hasn't started"
            : `${entries.length} agents haven't started`,
        body: `You approved ${entries.map((entry) => askHeadline(entry.ask)).join(" · ")}. Start ${entries.length === 1 ? "it" : "them"} from Decisions.`,
        tag: "zm-hands-unstarted",
        type: "warning",
        action: "Open decisions",
        open: go("zm-decisions"),
      },
      inApp,
      hasDesktopNotifications(notificationMode),
    );
  };

  const watch = (environmentId: EnvironmentId | null) => {
    stopEnvironment();
    seen = NOTHING_SEEN;
    setZmBadgeCount(0);
    setNotificationBadge(lastThreadBadgeCount());
    if (environmentId === null) {
      stopEnvironment = () => {};
      return;
    }
    const inboxAtom = zmInbox({ environmentId, input: {} });
    const teamAtom = zmMail({ environmentId, input: {} });
    const automationsAtom = zmAutomations({ environmentId, input: {} });
    const agentsAtom = zmAgentsWatch({ environmentId, input: {} });
    const look = () => {
      const { notificationMode, inAppNotificationsEnabled: inApp } = getClientSettings();
      const on = hasDesktopNotifications(notificationMode);
      // Every machine of the reader's, merged: a card waiting on the studio box alerts here too.
      const merged = registry.get(allDecisionsAtom);
      const decisions = merged.mine ?? null;
      const inbox = AsyncResult.getOrElse(registry.get(inboxAtom), () => null);
      const team = AsyncResult.getOrElse(registry.get(teamAtom), () => null);
      const automations = AsyncResult.getOrElse(registry.get(automationsAtom), () => null);
      const agents = AsyncResult.getOrElse(registry.get(agentsAtom), () => null);
      const step = zmAlertStep(seen, {
        decisions,
        mail: inbox?.mail ?? null,
        team,
        automations,
        agents,
        now: Date.now(),
      });
      seen = step.seen;
      const count =
        step.asks.length +
        step.failed.length +
        step.mail.length +
        step.team.length +
        step.broken.length +
        step.waiting.length;
      if (count > 0) {
        const sound = () => hasNotificationSound(getClientSettings().notificationMode);
        if (sound()) void playNotificationSound("input", sound);
      }
      if (on) {
        if (step.badge !== null) {
          setZmBadgeCount(step.badge);
          setNotificationBadge(lastThreadBadgeCount());
        }
      } else setZmBadgeCount(0);
      if (!on && !inApp) return;
      const show = (alert: ZmAlert) => present(alert, inApp, on);
      if (inApp && document.visibilityState === "visible" && document.hasFocus()) {
        for (const { by, choice } of step.taken) {
          toastManager.add({ type: "info", title: STATE.answeredElsewhere(by, choice) });
        }
      }
      const sourceOf = (askId: string) =>
        merged.rows.find((row) => row.entry.ask?.id === askId)!.from;
      const openAsk = (askId: string) => {
        const route = decisionRoute(sourceOf(askId), askId);
        return () => void router.navigate(route);
      };
      for (const { asks, route } of askAlerts(step.asks, merged.rows)) {
        const summary = asks.length > 1;
        show({
          title: summary ? `${asks.length} decisions need you` : "Decision needed",
          body: asks.map(askHeadline).join(" · "),
          tag: summary
            ? `zm-asks-summary-${route.params.environmentId}`
            : `zm-ask-${route.params.askId}`,
          type: "warning",
          action: summary ? "Open decisions" : "Open decision",
          open: () => void router.navigate(route),
        });
      }
      for (const ask of step.failed) {
        show({
          title: "Did not happen",
          body: askHeadline(ask),
          tag: `zm-ask-failed-${ask.id}`,
          type: "error",
          action: "Open decision",
          open: openAsk(ask.id),
        });
      }
      for (const mail of step.mail) {
        const notDone = notDoneAskIds(mail.body).flatMap(
          (id) => decisions?.decisions.find((entry) => entry.ask?.id === id)?.ask ?? [],
        );
        show({
          title: notDone.length > 0 ? "Approved, not done" : `Mail from ${mail.from}`,
          body: notDone.length > 0 ? notDone.map(askHeadline).join(" · ") : mail.body,
          tag: `zm-mail-${mail.id}`,
          type: "info",
          action: notDone.length === 1 ? "Open decision" : "Open mail",
          open: notDone.length === 1 ? openAsk(notDone[0]!.id) : go("zm-decisions"),
        });
      }
      for (const mail of step.team)
        show({
          title: `${speaker(mail.from)} in Team chat`,
          body: mail.body,
          tag: `zm-mail-${mail.id}`,
          type: "info",
          action: "Open chat",
          open: go("zm-team-chat"),
        });
      for (const task of step.broken)
        show({
          title: "Automation failing",
          body:
            task.autoPausedAt === null
              ? `${task.title} failed.`
              : `${task.title} failed ${task.failureStreak} times in a row and is paused.`,
          tag: `zm-automation-${task.taskId}`,
          type: "error",
          action: "Open automations",
          open: go("zm-automations"),
        });
      for (const agent of step.waiting)
        show({
          title: `${capitalize(agent.agent)} is waiting for you`,
          body: agentTitle(agent),
          tag: `zm-agent-${agent.address}`,
          type: "warning",
          action: "Open agents",
          open: go("zm-agents"),
        });
    };
    const stops = [
      registry.subscribe(allDecisionsAtom, look),
      registry.subscribe(inboxAtom, look),
      registry.subscribe(teamAtom, look),
      registry.subscribe(automationsAtom, look),
      registry.subscribe(agentsAtom, look),
    ];
    look();
    const stopHands = watchUnstartedHands(registry, environmentId, offerHands);
    stopEnvironment = () => {
      for (const stop of stops) stop();
      stopHands();
    };
  };

  // The desktop zeroes the badge while focused; put the asks back when the window is left.
  const onBlur = () => setNotificationBadge(lastThreadBadgeCount());
  window.addEventListener("blur", onBlur);
  const stopPrimary = registry.subscribe(primaryEnvironmentIdAtom, watch, { immediate: true });
  const stopUpdater = startZmUpdater();
  const stopPasskeyNotice = startZmPasskeyNotice();
  return () => {
    stopPrimary();
    stopUpdater();
    stopPasskeyNotice();
    stopEnvironment();
    window.removeEventListener("blur", onBlur);
    setZmBadgeCount(0);
  };
}
