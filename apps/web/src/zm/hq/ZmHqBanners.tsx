import type { EnvironmentId } from "@t3tools/contracts";
import { X } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";

import { WARN_TEXT } from "./hqStyle";
import { formatClock, hqBanners } from "./hq.logic";
import { useHq } from "./useHq";
import { useOpenZmSurface } from "../nav/recentThread";

// A "moved" notice shows once: dismissing it holds across the panel closing and opening.
let dismissedBanners: ReadonlySet<string> = new Set();

/**
 * HQ's exceptions, shown above Decisions (the page that holds what needs a person): only when
 * something is wrong or a move just ran. Nothing renders while HQ cannot be read, which is every
 * release build until S11a's routes are connected (hqAdapter.ts).
 */
export function ZmHqBanners(props: { environmentId: EnvironmentId }) {
  const { status, error } = useHq(props.environmentId);
  const [dismissed, setDismissed] = useState(dismissedBanners);
  const openSurface = useOpenZmSurface();
  // An answer that is not current is not shown as news; the HQ screen says it is old.
  if (status === null || error !== null) return null;
  const banners = hqBanners(status, formatClock).filter((banner) => !dismissed.has(banner.id));
  if (banners.length === 0) return null;
  return (
    <section aria-label="HQ" className="flex flex-col gap-1.5 px-2 pt-2">
      {banners.map((banner) => (
        <Alert key={banner.id} variant={banner.tone === "warn" ? "warning" : "info"}>
          <AlertDescription>
            <p className={banner.tone === "warn" ? WARN_TEXT : undefined}>{banner.text}</p>
            <div className="flex gap-2">
              {banner.href !== undefined ? (
                <Button size="xl" variant="outline" render={<a href={banner.href} />}>
                  {`Go to HQ on ${status.hq.machine}`}
                </Button>
              ) : status.canManage ? (
                <Button size="xl" variant="outline" onClick={() => openSurface("zm-hq")}>
                  Open HQ screen
                </Button>
              ) : null}
              {banner.dismissible ? (
                <Button
                  size="icon-xl"
                  variant="ghost"
                  aria-label="Dismiss"
                  onClick={() => {
                    dismissedBanners = new Set([...dismissed, banner.id]);
                    setDismissed(dismissedBanners);
                  }}
                >
                  <X />
                </Button>
              ) : null}
            </div>
          </AlertDescription>
        </Alert>
      ))}
    </section>
  );
}
