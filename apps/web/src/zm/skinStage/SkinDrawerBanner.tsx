import { useSyncExternalStore } from "react";

import { activeSkinThemeId, skinDrawerFlavor, subscribeSkinEnhanced } from "../skinEnhance";
import { SkinBanner } from "./SkinBanner";
import { SkinOverlays } from "./SkinOverlays";
import { SkinRankStrip } from "./SkinRankStrip";

/** The sidebar's banner while a played skin paints the app, and the skin's full-window moments. */
export function SkinDrawerBanner() {
  const themeId = useSyncExternalStore(subscribeSkinEnhanced, activeSkinThemeId, () => null);
  const flavor = skinDrawerFlavor(themeId);
  return (
    <>
      {flavor ? (
        <SkinBanner
          key={flavor.themeId}
          sayings={flavor.sayings}
          themeId={flavor.themeId}
          title={flavor.title}
        />
      ) : null}
      {flavor ? <SkinRankStrip /> : null}
      <SkinOverlays />
    </>
  );
}
