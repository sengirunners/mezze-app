import { describe, expect, it, vi } from "vite-plus/test";
import { renderToStaticMarkup } from "react-dom/server";
import { ZM_SKIN_THEMES } from "@t3tools/shared/themePalettes";

import { Home, applyThemeIcons } from "../icons";
import { applyThemePalette, GROVE_THEME } from "../themePalette";
import {
  activeSkinThemeId,
  forgetSkinEnhanceStorage,
  isSkinEnhanced,
  skinDrawerFlavor,
  skinIconThemeId,
  toggleSkinEnhanced,
} from "./skinEnhance";
import {
  SKIN_BUILDINGS,
  SKIN_MARCHERS,
  SKIN_SPRITES,
  SKIN_WORKERS,
  SPRITE_SIZE,
} from "./skinStage/skinSprites";

const STORAGE_KEY = "z3.enhanced-skins";

function installStorage() {
  const saved = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => {
      saved.set(key, value);
    },
    removeItem: (key: string) => {
      saved.delete(key);
    },
  };
  vi.stubGlobal("localStorage", localStorage);
  return saved;
}

describe("skin enhancement", () => {
  it("plays icon, motion, and font swaps, and stops them again", () => {
    const saved = installStorage();
    const properties = new Map<string, string>();
    vi.stubGlobal("document", {
      querySelectorAll: () => [],
      documentElement: {
        dataset: {},
        classList: { contains: () => false },
        style: {
          setProperty: (name: string, value: string) => properties.set(name, value),
          removeProperty: (name: string) => properties.delete(name),
        },
      },
    });
    forgetSkinEnhanceStorage();
    try {
      expect(isSkinEnhanced("commune")).toBe(false);
      expect(skinIconThemeId("commune")).toBeNull();
      expect(skinIconThemeId(GROVE_THEME.id)).toBe(GROVE_THEME.id);
      expect(skinDrawerFlavor("commune")).toBeNull();
      applyThemeIcons("commune");
      expect(renderToStaticMarkup(<Home />)).toContain("lucide-house");

      toggleSkinEnhanced("commune");
      expect(isSkinEnhanced("commune")).toBe(true);
      expect(saved.get(STORAGE_KEY)).toBe(JSON.stringify(["commune"]));
      expect(skinIconThemeId("commune")).toBe("commune");
      expect(skinDrawerFlavor("commune")).toMatchObject({
        themeId: "commune",
        title: "PEOPLE'S COMMUNE",
        sprite: "flag",
      });
      expect(skinDrawerFlavor("commune")?.sayings[0]).toBe("From each according to their commits.");
      applyThemeIcons("commune");
      expect(renderToStaticMarkup(<Home />)).toContain("lucide-landmark");
      expect(activeSkinThemeId()).toBe("commune");

      applyThemePalette("commune", "light");
      expect(properties.get("--app-theme-font-sans")).toContain("Iowan Old Style");
      expect(properties.get("--app-theme-font-mono")).toContain("Courier New");
      expect(properties.get("--default-transition-duration")).toBe("240ms");
      expect(properties.get("--default-transition-timing-function")).toBe(
        "cubic-bezier(0.22, 1, 0.36, 1)",
      );
      expect(properties.has("--radius")).toBe(false);

      applyThemePalette(GROVE_THEME.id, "dark");
      expect(activeSkinThemeId()).toBeNull();
      expect(properties.has("--app-theme-font-sans")).toBe(false);
      expect(properties.has("--default-transition-duration")).toBe(false);

      for (const theme of ZM_SKIN_THEMES) {
        if (!isSkinEnhanced(theme.id)) toggleSkinEnhanced(theme.id);
        const flavor = skinDrawerFlavor(theme.id);
        expect(flavor?.sayings.length).toBeGreaterThan(0);
        expect(SKIN_SPRITES[theme.id]).toBeDefined();
      }

      toggleSkinEnhanced("commune");
      expect(isSkinEnhanced("commune")).toBe(false);
      expect(skinDrawerFlavor("commune")).toBeNull();
      applyThemeIcons("commune");
      expect(renderToStaticMarkup(<Home />)).toContain("lucide-house");
      expect(activeSkinThemeId()).toBeNull();
      applyThemePalette("commune", "light");
      expect(properties.has("--app-theme-font-sans")).toBe(false);
    } finally {
      for (const theme of ZM_SKIN_THEMES) {
        if (isSkinEnhanced(theme.id)) toggleSkinEnhanced(theme.id);
      }
      saved.clear();
      forgetSkinEnhanceStorage();
      applyThemeIcons(null);
      vi.unstubAllGlobals();
    }
  });

  it("ignores a stored value that is not a skin id", () => {
    const saved = installStorage();
    saved.set(STORAGE_KEY, JSON.stringify(["grove", "commune", 4]));
    forgetSkinEnhanceStorage();
    try {
      expect(isSkinEnhanced("commune")).toBe(true);
      expect(isSkinEnhanced("grove")).toBe(false);
    } finally {
      saved.clear();
      forgetSkinEnhanceStorage();
      vi.unstubAllGlobals();
    }
  });

  it("draws every sprite frame as a full grid in its own palette", () => {
    for (const [themeId, sprite] of [
      ...Object.entries(SKIN_SPRITES),
      ...Object.entries(SKIN_MARCHERS),
      ...Object.entries(SKIN_WORKERS),
      ...Object.entries(SKIN_BUILDINGS),
    ]) {
      expect(sprite.frames.length, themeId).toBeGreaterThan(1);
      for (const frame of sprite.frames) {
        expect(frame).toHaveLength(SPRITE_SIZE);
        for (const row of frame) {
          expect(row).toHaveLength(SPRITE_SIZE);
          for (const key of row.replaceAll(".", ""))
            expect(sprite.palette[key], themeId).toBeDefined();
        }
      }
    }
  });
});
