// zmux's personality skins as Z3 built-in themes: presentation only, an accent and a light tint.
// Type-only imports: themePalettes imports this file, so a runtime import back would be a cycle.
import type { TerminalAnsiColors, ThemeColors, ThemeDefinition } from "../themePalettes.ts";

type Lch = readonly [l: number, c: number, h: number];

interface Skin {
  readonly id: string;
  readonly label: string;
  /** Text and icon accent, 4.5:1 on the canvas (zmux's Skin.accent light/dark). */
  readonly accent: { readonly light: Lch; readonly dark: Lch };
  /** zmux's larger decorative color; here the primary action button. */
  readonly decorative: Lch;
}

const SKINS = [
  {
    id: "commune",
    label: "People's Commune",
    accent: { light: [0.54522, 0.18247, 28.639], dark: [0.682891, 0.189041, 26.308] },
    decorative: [0.742108, 0.15331, 74.934],
  },
  {
    id: "coop",
    label: "People's Co-op",
    accent: { light: [0.519633, 0.146558, 41.641], dark: [0.643314, 0.16812, 34.8] },
    decorative: [0.665224, 0.103705, 188.421],
  },
  {
    id: "chicago",
    label: "Chicago School",
    accent: { light: [0.441487, 0.090229, 90.376], dark: [0.662822, 0.133884, 88.111] },
    decorative: [0.803402, 0.14928, 89.312],
  },
  {
    id: "desert",
    label: "Deep Desert",
    accent: { light: [0.506977, 0.115205, 63.444], dark: [0.671725, 0.15084, 57.445] },
    decorative: [0.690993, 0.161804, 50.912],
  },
  {
    id: "presbyterian",
    label: "Presbyterian",
    accent: { light: [0.456927, 0.124817, 306.398], dark: [0.659296, 0.130528, 306.99] },
    decorative: [0.628349, 0.130298, 311.17],
  },
] as const satisfies ReadonlyArray<Skin>;

export const ZM_SKIN_THEME_IDS = ["commune", "coop", "chicago", "desert", "presbyterian"] as const;

const HIDDEN_THEME_ID = "presbyterian";
const UNLOCK_PHRASE = "decently and in order";

/** Typing the phrase in the command palette offers the hidden skin. */
export function isZmSkinUnlockPhrase(query: string): boolean {
  return query.toLowerCase().trim().split(/\s+/).join(" ") === UNLOCK_PHRASE;
}

/** Picker filter: the hidden skin is listed only while some appearance uses it. */
export function zmThemeListed(
  activeThemeIds: ReadonlyArray<string | null | undefined>,
): (theme: { readonly id: string | null }) => boolean {
  return (theme) => theme.id !== HIDDEN_THEME_ID || activeThemeIds.includes(HIDDEN_THEME_ID);
}

const round = (value: number, digits: number) => Number(value.toFixed(digits));
const oklch = (l: number, c: number, h: number) =>
  `oklch(${round(l, 6)} ${round(c, 6)} ${round(h, 3)})`;
const lch = ([l, c, h]: Lch) => oklch(l, c, h);

// Roles that read the same in every skin, from the stock themed palettes.
const STATUS = {
  light: {
    error: "oklch(0.637823 0.237287 25.436)",
    errorForeground: "oklch(0.509494 0.208583 28.513)",
    errorSurface: "oklch(0.941043 0.019582 4.235)",
    warning: "oklch(0.772406 0.172798 65.367)",
    warningForeground: "oklch(0.549154 0.156188 45.359)",
    warningSurface: "oklch(0.957054 0.016197 69.932)",
    searchMatchBackground: "oklch(0.915 0.11 85)",
    searchMatchForeground: "oklch(0.216164 0.028283 77.423)",
    searchMatchActiveBackground: "oklch(0.774202 0.151946 74.331)",
    searchMatchActiveForeground: "oklch(0.216164 0.028283 77.423)",
  },
  dark: {
    error: "oklch(0.655108 0.221148 23.473)",
    errorForeground: "oklch(0.702184 0.189226 22.228)",
    errorSurface: "oklch(0.291658 0.054707 352.238)",
    warning: "oklch(0.772406 0.172798 65.367)",
    warningForeground: "oklch(0.829017 0.171221 81.038)",
    warningSurface: "oklch(0.318952 0.033845 51.646)",
    searchMatchBackground: "oklch(0.55 0.1 85)",
    searchMatchForeground: "oklch(0.970151 0 0)",
    searchMatchActiveBackground: "oklch(0.774202 0.151946 74.331)",
    searchMatchActiveForeground: "oklch(0.216164 0.028283 77.423)",
  },
} as const;

function lightColors(skin: Skin, ansi: TerminalAnsiColors): ThemeColors {
  const h = skin.accent.light[2];
  const n = (l: number, c: number) => oklch(l, c, h);
  const accent = lch(skin.accent.light);
  const text = n(0.222, 0.026);
  const muted = n(0.515, 0.02);
  const canvas = n(0.977, 0.005);
  const action = skin.decorative;
  return {
    canvas,
    chrome: canvas,
    toolbar: canvas,
    toolbarForeground: text,
    toolbarBorder: n(0.915, 0.016),
    toolbarControl: n(0.943, 0.011),
    toolbarControlForeground: text,
    toolbarControlHover: n(0.915, 0.016),
    surface: canvas,
    surfaceRaised: n(0.955, 0.006),
    surfaceOverlay: n(0.94, 0.007),
    text,
    textMuted: muted,
    border: n(0.87, 0.014),
    input: n(0.835, 0.018),
    focus: accent,
    accent,
    accentForeground: n(0.99, 0.006),
    secondary: n(0.943, 0.011),
    secondaryForeground: text,
    muted: n(0.952, 0.009),
    mutedForeground: muted,
    placeholder: muted,
    secondaryLabel: muted,
    iconMuted: muted,
    ...STATUS.light,
    update: accent,
    updateForeground: oklch(skin.accent.light[0] - 0.08, skin.accent.light[1] * 0.8, h),
    updateSurface: n(0.91, 0.022),
    accentSurface: n(0.918, 0.02),
    accentSurfaceForeground: text,
    messageSurface: n(0.902, 0.024),
    messageForeground: text,
    messageAction: lch(action),
    messageActionForeground: oklch(0.2, 0.03, action[2]),
    messageActionHover: oklch(action[0] - 0.05, action[1], action[2]),
    codeBackground: n(0.962, 0.005),
    codeForeground: text,
    sidebar: n(0.945, 0.011),
    sidebarForeground: text,
    sidebarMutedForeground: n(0.5, 0.02),
    sidebarControlSurface: n(0.895, 0.012),
    sidebarRowHover: n(0.9, 0.022),
    sidebarRowActive: n(0.87, 0.03),
    sidebarRowSelected: n(0.855, 0.034),
    sidebarBorder: n(0.868, 0.012),
    terminalBackground: canvas,
    terminalForeground: text,
    terminalCursor: accent,
    terminalSelection: n(0.902, 0.024),
    terminalScrollbar: n(0.83, 0.008),
    terminalScrollbarHover: n(0.76, 0.01),
    ...ansi,
  };
}

function darkColors(skin: Skin, ansi: TerminalAnsiColors): ThemeColors {
  const h = skin.accent.dark[2];
  const n = (l: number, c: number) => oklch(l, c, h);
  const accent = lch(skin.accent.dark);
  const text = n(0.975, 0.006);
  const muted = n(0.7, 0.014);
  const ink = n(0.2, 0.03);
  const canvas = n(0.225, 0.014);
  const action = skin.decorative;
  return {
    canvas,
    chrome: canvas,
    toolbar: canvas,
    toolbarForeground: text,
    toolbarBorder: n(0.36, 0.03),
    toolbarControl: n(0.31, 0.024),
    toolbarControlForeground: text,
    toolbarControlHover: n(0.35, 0.03),
    surface: canvas,
    surfaceRaised: n(0.3, 0.014),
    surfaceOverlay: n(0.345, 0.014),
    text,
    textMuted: muted,
    border: n(0.38, 0.026),
    input: n(0.44, 0.03),
    focus: accent,
    accent,
    accentForeground: ink,
    secondary: n(0.31, 0.024),
    secondaryForeground: text,
    muted: n(0.28, 0.02),
    mutedForeground: muted,
    placeholder: muted,
    secondaryLabel: muted,
    iconMuted: muted,
    ...STATUS.dark,
    update: accent,
    updateForeground: oklch(skin.accent.dark[0] + 0.1, skin.accent.dark[1] * 0.7, h),
    updateSurface: n(0.35, 0.04),
    accentSurface: n(0.35, 0.034),
    accentSurfaceForeground: text,
    messageSurface: n(0.37, 0.04),
    messageForeground: text,
    messageAction: lch(action),
    messageActionForeground: oklch(0.2, 0.03, action[2]),
    messageActionHover: oklch(action[0] + 0.04, action[1], action[2]),
    codeBackground: n(0.27, 0.014),
    codeForeground: text,
    sidebar: n(0.255, 0.018),
    sidebarForeground: text,
    sidebarMutedForeground: muted,
    sidebarControlSurface: n(0.36, 0.02),
    sidebarRowHover: n(0.305, 0.026),
    sidebarRowActive: n(0.335, 0.032),
    sidebarRowSelected: n(0.35, 0.036),
    sidebarBorder: n(0.4, 0.02),
    terminalBackground: canvas,
    terminalForeground: text,
    terminalCursor: accent,
    terminalSelection: n(0.37, 0.04),
    terminalScrollbar: n(0.52, 0.014),
    terminalScrollbarHover: n(0.62, 0.012),
    ...ansi,
  };
}

/** Takes the stock ANSI palettes as arguments, which this file cannot import at runtime. */
export function zmSkinThemes(
  lightAnsi: TerminalAnsiColors,
  darkAnsi: TerminalAnsiColors,
): ReadonlyArray<ThemeDefinition> {
  return SKINS.map((skin) => ({
    id: skin.id,
    label: skin.label,
    appearance: "light",
    colors: lightColors(skin, lightAnsi),
    variants: { dark: darkColors(skin, darkAnsi) },
  }));
}
