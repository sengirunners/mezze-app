import * as Electron from "electron";
import * as Effect from "effect/Effect";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as PreviewPasskeys from "../../preview/Passkeys.ts";
import { Z3_PASSKEY_UNAVAILABLE_CHANNEL, type Z3PasskeyUnavailable } from "./channels.ts";
import { PASSKEY_MARKER, PASSKEY_PAGE_SCRIPT } from "./pageScript.ts";

const inject = (frame: Electron.WebFrameMain | null | undefined) =>
  void frame?.executeJavaScript(PASSKEY_PAGE_SCRIPT).catch(() => undefined);

/** A browser tab, or a popup it opened; `host` is the Z3 window that shows the notice. */
const watch = (contents: Electron.WebContents, host: () => Electron.WebContents | null) => {
  // dom-ready covers the main frame before load ends; finish-load adds iframes. The script is idempotent.
  contents.on("dom-ready", () => inject(contents.mainFrame));
  contents.on("did-frame-finish-load", (_event, _isMainFrame, processId, routingId) =>
    inject(Electron.webFrameMain.fromId(processId, routingId)),
  );
  contents.on("console-message", (event) => {
    if (event.message !== PASSKEY_MARKER) return;
    const window = host();
    if (!window || window.isDestroyed()) return;
    const payload: Z3PasskeyUnavailable = { url: contents.getURL() };
    window.send(Z3_PASSKEY_UNAVAILABLE_CHANNEL, payload);
  });
  // A sign-in often opens in a popup, which is a window rather than a webview.
  contents.on("did-create-window", (popup) => watch(popup.webContents, host));
};

/**
 * Builds without Apple's browser-passkey entitlement have no WebAuthn backend in the browser
 * panel (zm-hz6u), so a sign-in with a passkey fails silently. Tell the person and offer the
 * default browser instead. Signed builds turn the bridge on and skip this.
 */
export const installZ3PasskeyNotice = Effect.fn("z3.passkeys.install")(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const passkeys = yield* PreviewPasskeys.PreviewPasskeys;
  // Elsewhere Chromium's own WebAuthn works (Windows Hello, security keys).
  if (environment.platform !== "darwin" || passkeys.bridgeEnabled) return;
  Electron.app.on("web-contents-created", (_event, contents) => {
    if (contents.getType() === "webview") watch(contents, () => contents.hostWebContents);
  });
});
