import type { EnvironmentId } from "@t3tools/contracts";
import { Inbox } from "lucide-react";
import { useEffect } from "react";

import { SidebarInset } from "~/components/ui/sidebar";
import { usePrimaryEnvironmentId } from "~/state/environments";

import { ZmDecisionsContent } from "./ZmDecisionsSurface";
import { ZmSurfaceStatus } from "./ZmSurfaceStatus";

/** The page a phone opens and adds to its home screen; see `ZmPhoneDecisionsRow`. */
export const ZM_PHONE_DECISIONS_PATH = "/decisions";
const PHONE_MANIFEST = "/decisions.webmanifest";

/**
 * Points Add to Home Screen at Decisions: iOS reads the manifest and the apple-* tags from the
 * live page when the person taps it, so swapping them while this page shows is enough.
 */
function usePhoneAppHead() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- edits document <head> tags outside React
  useEffect(() => {
    const manifest = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    const previous = manifest?.getAttribute("href") ?? null;
    manifest?.setAttribute("href", PHONE_MANIFEST);
    const added = [
      ["apple-mobile-web-app-capable", "yes"],
      ["mobile-web-app-capable", "yes"],
      ["apple-mobile-web-app-title", "Decisions"],
      ["apple-mobile-web-app-status-bar-style", "black-translucent"],
    ].map(([name, content]) => {
      const meta = document.createElement("meta");
      meta.name = name!;
      meta.content = content!;
      document.head.append(meta);
      return meta;
    });
    return () => {
      if (previous !== null) manifest?.setAttribute("href", previous);
      for (const meta of added) meta.remove();
    };
  }, []);
}

export function ZmPhoneDecisions(props: { environmentId?: EnvironmentId; askId?: string }) {
  const primary = usePrimaryEnvironmentId();
  const environmentId = props.environmentId ?? primary;
  usePhoneAppHead();
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      {/* Finger-sized rows: the shared list is sized for a desktop panel. */}
      <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col pointer-coarse:[&_[data-zm-row]]:min-h-11 pt-safe pr-safe pb-safe pl-safe">
        <header className="flex min-h-12 shrink-0 items-center ps-14 pe-4 md:ps-4">
          <h1 className="font-semibold text-base">Decisions</h1>
        </header>
        {environmentId ? (
          <ZmDecisionsContent
            key={JSON.stringify([environmentId, props.askId])}
            environmentId={environmentId}
            requestedAskId={props.askId}
            visible
            stablePage
          />
        ) : (
          <ZmSurfaceStatus icon={Inbox} title="Connecting to Mezze…" error={null} />
        )}
      </div>
    </SidebarInset>
  );
}
