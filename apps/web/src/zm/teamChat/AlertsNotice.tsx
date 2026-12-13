import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { BellOff, X } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";
import { hasDesktopNotifications, hasNotificationSound } from "~/threadNotifications";

const readPermission = () =>
  typeof Notification === "undefined" || !window.isSecureContext ? null : Notification.permission;

/** Why a teammate's message would not pop up here: Z3's notifications are off or not allowed. */
export function AlertsNotice() {
  const mode = useClientSettings((settings) => settings.notificationMode);
  const [permission, setPermission] = useState(readPermission);
  const [busy, setBusy] = useState(false);
  const [dismissed, setDismissed] = useLocalStorage(
    "zm:team-chat:alerts-notice-dismissed",
    false,
    Schema.Boolean,
  );
  if (
    dismissed ||
    permission === null ||
    (hasDesktopNotifications(mode) && permission === "granted")
  ) {
    return null;
  }
  const turnOn = async () => {
    setBusy(true);
    const asked =
      permission === "granted" ? null : await settlePromise(() => Notification.requestPermission());
    setBusy(false);
    const next = asked === null ? "granted" : asked._tag === "Success" ? asked.value : "default";
    setPermission(next);
    if (next !== "granted" || hasDesktopNotifications(mode)) return;
    void updateClientSettings({
      notificationMode: hasNotificationSound(mode) ? "notifications-and-sound" : "notifications",
    });
  };
  return (
    <div className="flex items-center gap-2 border-b px-3 py-1.5 text-muted-foreground text-xs">
      <BellOff className="size-3.5 shrink-0" />
      {permission === "denied" ? (
        <span className="min-w-0 flex-1">
          Notifications are blocked. Allow them in system settings to see new messages.
        </span>
      ) : (
        <>
          <span className="min-w-0 flex-1">
            New messages won't notify you in the background. Turns on Mezze notifications, threads
            too.
          </span>
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void turnOn()}>
            Turn on
          </Button>
        </>
      )}
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label="Dismiss"
        onClick={() => setDismissed(true)}
      >
        <X />
      </Button>
    </div>
  );
}
