// Changing the setting relaunches desktop, so one sync IPC read per renderer is enough.
const enabledByBridge = new WeakMap<object, boolean>();

export function isLocalEnvironmentDisabled(): boolean {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  if (bridge === undefined) return false;
  let enabled = enabledByBridge.get(bridge);
  if (enabled === undefined) {
    enabled = bridge.getLocalEnvironmentEnabled() !== false;
    enabledByBridge.set(bridge, enabled);
  }
  return !enabled;
}
