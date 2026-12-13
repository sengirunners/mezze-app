import { activeSkinThemeId } from "../skinEnhance";
import { showSkinMoment } from "./skinOverlay";
import { skinScript } from "./skinScript";

/** A finished turn, while a played skin paints the app: its parade crosses the window. */
export function celebrateSkinTurn(): void {
  const themeId = activeSkinThemeId();
  const cheers = skinScript(themeId)?.cheers;
  if (themeId === null || !cheers || typeof document === "undefined") return;
  if (document.visibilityState !== "visible") return;
  showSkinMoment({
    kind: "parade",
    themeId,
    cheer: cheers[Math.floor(Math.random() * cheers.length)]!,
  });
}
