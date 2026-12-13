import { describe, expect, it } from "vite-plus/test";
import {
  BUILT_IN_THEMES,
  isZmSkinUnlockPhrase,
  zmThemeListed,
  type ThemeColorRole,
} from "@t3tools/shared/themePalettes";

import { getThemeColorsForMode, getThemeModes, themeColorToHex } from "../themePalette";

const SKIN_IDS = ["commune", "coop", "chicago", "desert", "presbyterian"];

function luminance(value: string): number {
  const hex = themeColorToHex(value)!;
  return [1, 3, 5]
    .map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255)
    .map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
}

function contrastRatio(first: string, second: string): number {
  const [lighter, darker] = [luminance(first), luminance(second)].toSorted((a, b) => b - a);
  return (lighter! + 0.05) / (darker! + 0.05);
}

const READABLE_PAIRS: ReadonlyArray<[foreground: ThemeColorRole, background: ThemeColorRole]> = [
  ["text", "canvas"],
  ["text", "surfaceRaised"],
  ["text", "surfaceOverlay"],
  ["textMuted", "canvas"],
  ["mutedForeground", "muted"],
  ["placeholder", "surfaceRaised"],
  ["accent", "canvas"],
  ["accentForeground", "accent"],
  ["accentSurfaceForeground", "accentSurface"],
  ["messageForeground", "messageSurface"],
  ["messageActionForeground", "messageAction"],
  ["secondaryForeground", "secondary"],
  ["sidebarForeground", "sidebarRowSelected"],
  ["sidebarMutedForeground", "sidebar"],
  ["updateForeground", "updateSurface"],
];

describe("zm skins", () => {
  it("reads at 4.5:1 in both appearances of every skin", () => {
    const skins = BUILT_IN_THEMES.filter((theme) => SKIN_IDS.includes(theme.id));
    expect(skins.map((theme) => theme.id)).toEqual(SKIN_IDS);
    for (const skin of skins) {
      expect(getThemeModes(skin)).toEqual(["light", "dark"]);
      for (const mode of ["light", "dark"] as const) {
        const colors = getThemeColorsForMode(skin, mode)!;
        for (const [foreground, background] of READABLE_PAIRS) {
          expect
            .soft(
              contrastRatio(colors[foreground], colors[background]),
              `${skin.id} ${mode} ${foreground} on ${background}`,
            )
            .toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it("unlocks Presbyterian only on the exact phrase and keeps it listed while in use", () => {
    for (const query of ["decently and in order", "  Decently   AND in\tOrder "]) {
      expect(isZmSkinUnlockPhrase(query)).toBe(true);
    }
    for (const query of ["decently and in", "decently and in order please", "decentlyandinorder"]) {
      expect(isZmSkinUnlockPhrase(query)).toBe(false);
    }
    expect(zmThemeListed(["system"])({ id: "presbyterian" })).toBe(false);
    expect(zmThemeListed(["system"])({ id: "commune" })).toBe(true);
    expect(zmThemeListed(["grove", "presbyterian"])({ id: "presbyterian" })).toBe(true);
  });
});
