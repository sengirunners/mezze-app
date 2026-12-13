import type { ScopedThreadRef } from "@t3tools/contracts";
import { redirect, type AnyRouter, type ParsedLocation } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { isAppModalPage } from "~/components/sidebar/mainAppLocation";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "~/hooks/useLocalStorage";
import { withoutAssistantCitationHash } from "~/lib/assistantCitationNavigation";
import { useRightPanelStore } from "~/rightPanelStore";
import { resolveThreadRouteRef } from "~/threadRoutes";

import { nextZmLastLocation, zmRestoreHrefs, type ZmLastLocation } from "./lastLocation.logic";

export const ZM_SETTINGS_SURFACE_ID = "zm-settings";

const DockState = Schema.Struct({ docked: Schema.Boolean, href: Schema.String });
type DockState = typeof DockState.Type;
const DOCK_KEY = "z3:settings-dock";
const UNDOCKED: DockState = { docked: false, href: "/settings/general" };

const LastLocation = Schema.NullOr(
  Schema.Struct({ href: Schema.String, returnHref: Schema.NullOr(Schema.String) }),
);
const LOCATION_KEY = "z3:last-location";

/** Settings docked in the thread's right panel, and the settings page it shows. */
export const useZmSettingsDock = () => useLocalStorage(DOCK_KEY, UNDOCKED, DockState);
const writeDock = (next: DockState) => writeLocalStorageValue(DOCK_KEY, next, UNDOCKED, DockState);

// Pages without the app shell are never a page to return to (see mainAppLocation).
const SHELL_LESS_PATHS = new Set(["/pair", "/connect", "/connect-agent", "/guest"]);

let shownThread: ScopedThreadRef | null = null;
let returnHref: string | null = null;

/** The thread whose panel docked Settings opens in: the one shown, or the one under Settings. */
export const zmSettingsDockThread = () => shownThread;

/** Moves Settings into the shown thread's right panel; false where no thread is open. */
export function dockZmSettings(href: string): boolean {
  if (shownThread === null) return false;
  writeDock({ docked: true, href });
  useRightPanelStore.getState().openExtension(shownThread, ZM_SETTINGS_SURFACE_ID);
  return true;
}

/** Back to the full page, at the page docked Settings shows. */
export function undockZmSettings(ref: ScopedThreadRef, href: string) {
  writeDock({ docked: false, href });
  const panels = useRightPanelStore.getState();
  panels.closeSurface(ref, `ext:${ZM_SETTINGS_SURFACE_ID}`);
}

export const setDockedZmSettingsHref = (href: string) => writeDock({ docked: true, href });

/** Settings opened while docked (sidebar, palette, shortcut, a link): show it in the panel. */
export function redirectToDockedZmSettings(location: ParsedLocation) {
  const dock = readLocalStorageValue(DOCK_KEY, UNDOCKED, DockState);
  // A search result's hash targets one row of the full page.
  if (!dock.docked || location.hash !== "" || returnHref === null) return;
  if (!dockZmSettings(location.href)) return;
  throw redirect({ href: returnHref, replace: true });
}

interface Z3RestoreBridge {
  readonly take: () => Promise<boolean>;
}

/** Tracks the thread docked Settings opens beside, and reopens the last page after a restart. */
export function startZmSettingsDock(router: AnyRouter): () => void {
  const saved = readLocalStorageValue<ZmLastLocation | null, unknown>(
    LOCATION_KEY,
    null,
    LastLocation,
  );
  let restore: ZmLastLocation | null | undefined;
  const runRestore = () => {
    if (restore === undefined) return;
    const { pathname } = router.state.location;
    if (SHELL_LESS_PATHS.has(pathname)) return;
    const [first, second] = zmRestoreHrefs(restore, pathname);
    restore = undefined;
    if (first === undefined) return;
    void router
      .navigate({ href: first, replace: true })
      .then(() => (second === undefined ? undefined : router.navigate({ href: second })));
  };
  const bridge = (window as unknown as { z3Restore?: Z3RestoreBridge }).z3Restore;
  void bridge?.take().then((restarted) => {
    if (!restarted) return;
    restore = saved;
    runRestore();
  });

  const record = () => {
    const { pathname } = router.state.location;
    if (SHELL_LESS_PATHS.has(pathname)) return;
    const href = withoutAssistantCitationHash(router.state.location.href);
    if (!isAppModalPage(pathname)) {
      returnHref = href;
      shownThread = resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
    }
    writeLocalStorageValue(
      LOCATION_KEY,
      (previous) => nextZmLastLocation(previous, href),
      null,
      LastLocation,
    );
    runRestore();
  };
  record();
  return router.subscribe("onResolved", record);
}
