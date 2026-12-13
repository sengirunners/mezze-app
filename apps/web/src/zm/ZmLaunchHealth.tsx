import { useEffect } from "react";

import { zmUpdaterBridge } from "./zmUpdater";

/** How long the app shell must stay up before this launch counts as a good install. */
const HEALTHY_AFTER_MS = 10_000;

/**
 * Tells Z3's updater this build rendered. It sits in the root route's view, which the root error
 * page replaces, so a build whose render crashes on load never reports and the pending update swap
 * restores the previous app (`apps/desktop/src/zm/updater`).
 */
export function ZmLaunchHealth() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer reporting to the Electron main process
  useEffect(() => {
    const bridge = zmUpdaterBridge();
    if (!bridge) return;
    const timer = window.setTimeout(() => {
      bridge.reportHealthy().catch(() => undefined);
    }, HEALTHY_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return null;
}
