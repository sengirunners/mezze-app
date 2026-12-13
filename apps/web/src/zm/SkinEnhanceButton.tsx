import { PauseIcon, PlayIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

import { Button } from "../components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import {
  isSkinEnhanced,
  isZmSkinTheme,
  skinDrawerFlavor,
  subscribeSkinEnhanced,
  toggleSkinEnhanced,
} from "./skinEnhance";
import { SkinSprite } from "./skinStage/SkinBanner";
import { useSkinConfetti } from "./skinStage/SkinConfetti";
import { showSkinMoment } from "./skinStage/skinOverlay";
import { playSkinSting } from "./skinStage/skinSound";

export { isZmSkinTheme };

export function SkinEnhanceButton({ themeId, label }: { themeId: string; label: string }) {
  const on = useSyncExternalStore(
    subscribeSkinEnhanced,
    () => isSkinEnhanced(themeId),
    () => false,
  );
  const confetti = useSkinConfetti();
  const flavor = on ? skinDrawerFlavor(themeId) : null;
  const Icon = on ? PauseIcon : PlayIcon;
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              aria-label={on ? `Stop ${label}` : `Play ${label}`}
              aria-pressed={on}
              data-skin-enhanced={on ? "true" : "false"}
              data-skin-sprite={flavor?.sprite}
              size="icon-xs"
              variant={on ? "secondary" : "ghost"}
              onClick={(event) => {
                event.stopPropagation();
                if (!on) {
                  confetti.fire(themeId, event.currentTarget.getBoundingClientRect());
                  playSkinSting(themeId);
                  showSkinMoment({ kind: "intro", themeId });
                }
                toggleSkinEnhanced(themeId);
              }}
            >
              <Icon />
            </Button>
          }
        />
        <TooltipPopup>
          <span className="flex max-w-56 items-center gap-2">
            <SkinSprite size={32} themeId={themeId} />
            <span>
              {flavor?.sayings[0] ?? `Play ${label}: icons, fonts, app icon and a banner`}
            </span>
          </span>
        </TooltipPopup>
      </Tooltip>
      {confetti.node}
    </>
  );
}
