import { toastManager } from "~/components/ui/toast";
import { ensureLocalApi } from "~/localApi";

/** `window.z3Passkeys`, exposed by `apps/desktop/src/zm/passkeys/preload.ts`. */
interface ZmPasskeysBridge {
  readonly onUnavailable: (listener: (event: { readonly url: string }) => void) => () => void;
}

// A page may retry a failed passkey request; one notice per site at a time is enough.
const QUIET_MS = 60_000;

/** The browser panel can't do passkeys in this build (zm-hz6u): say so and offer the default browser. */
export function startZmPasskeyNotice(): () => void {
  const bridge = (window as unknown as { z3Passkeys?: ZmPasskeysBridge }).z3Passkeys;
  if (!bridge) return () => {};
  const shownAt = new Map<string, number>();
  return bridge.onUnavailable(({ url }) => {
    if (!URL.canParse(url)) return;
    const { origin, host } = new URL(url);
    const now = Date.now();
    if (now - (shownAt.get(origin) ?? -Infinity) < QUIET_MS) return;
    shownAt.set(origin, now);
    const id = toastManager.add({
      type: "warning",
      title: "Passkeys don't work in Mezze's browser yet",
      description: `They need a signed Mezze build. Open ${host} in your default browser to sign in with a passkey.`,
      actionProps: {
        children: "Open in browser",
        onClick: () => {
          toastManager.close(id);
          void ensureLocalApi().shell.openExternal(url);
        },
      },
    });
  });
}
