import { applySkinAppIcon } from "./skinAppIcon";
import { applySkinChrome } from "./skinChrome";
import { skinScript } from "./skinScript";
import { applySkinVoice } from "./skinVoice";

/** Everything a played skin paints beyond colors; null takes it all back. */
export function applySkinTakeover(themeId: string | null): void {
  void applySkinAppIcon(themeId);
  applySkinChrome(themeId);
  applySkinVoice(skinScript(themeId)?.words ?? null);
}
