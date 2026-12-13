import { isZmSkinUnlockPhrase } from "@t3tools/shared/themePalettes";
import { PaletteIcon } from "lucide-react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "../components/CommandPalette.logic";
import { notifyThemeSaveFailure } from "../components/CommandPaletteThemeItems";
import { useTheme } from "../hooks/useTheme";

/** The hidden Presbyterian skin, offered only while the palette query is its phrase. */
export function useZmSkinUnlockItem(query: string): CommandPaletteActionItem | null {
  const { setTheme } = useTheme();
  if (!isZmSkinUnlockPhrase(query)) return null;
  return {
    kind: "action",
    value: "action:zm-skin-unlock",
    searchTerms: [query, "Presbyterian"],
    title: "Presbyterian",
    description: "Decently and in order",
    icon: <PaletteIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      if (!setTheme("presbyterian")) notifyThemeSaveFailure();
    },
  };
}
