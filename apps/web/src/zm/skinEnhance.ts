// A skin's play control. Off, the skin is its colors. On, it takes over the app: icons, motion,
// fonts, app icon, cursor, words, banners and parades (skinStage/).
import { ZM_SKIN_THEMES, THEME_TOKEN_NAMES, type ThemeTokens } from "@t3tools/shared/themePalettes";
import {
  Apple,
  BadgeDollarSign,
  Bird,
  BookHeart,
  Briefcase,
  CandlestickChart,
  Carrot,
  ChartCandlestick,
  Church,
  Coins,
  Factory,
  Feather,
  Flag,
  Flame,
  HandHeart,
  Handshake,
  Hourglass,
  Landmark,
  Leaf,
  Megaphone,
  Mountain,
  Package,
  PiggyBank,
  Scroll,
  Shell,
  Cross,
  Sprout,
  Store,
  Sun,
  Sunrise,
  Tent,
  Tractor,
  Waves,
  Wheat,
  Wind,
  type LucideIcon,
} from "lucide-react";

import { registerThemeIcons, setThemeIconGate, type IconOverrides } from "../icons";
import { applySkinTakeover } from "./skinStage/skinTakeover";

const STORAGE_KEY = "z3.enhanced-skins";

const TOKEN_VARIABLES: Readonly<Record<keyof ThemeTokens, string>> = {
  radius: "--radius",
  spacing: "--spacing",
  motionDuration: "--default-transition-duration",
  motionEasing: "--default-transition-timing-function",
  fontSans: "--app-theme-font-sans",
  fontMono: "--app-theme-font-mono",
};

interface SkinSwap {
  readonly home: LucideIcon;
  readonly folder: LucideIcon;
  readonly talk: LucideIcon;
  readonly people: LucideIcon;
  readonly agent: LucideIcon;
  readonly spark: LucideIcon;
  readonly work: LucideIcon;
  readonly branch: LucideIcon;
  readonly inbox: LucideIcon;
  readonly send: LucideIcon;
  readonly energy: LucideIcon;
  readonly star: LucideIcon;
  readonly mark: LucideIcon;
  readonly flow: LucideIcon;
  readonly store: LucideIcon;
  readonly mail: LucideIcon;
  readonly file: LucideIcon;
}

function skinIcons(swap: SkinSwap): IconOverrides {
  return {
    Home: swap.home,
    Folder: swap.folder,
    FolderClosed: swap.folder,
    FolderCode: swap.folder,
    FolderGit2: swap.folder,
    FolderOpen: swap.folder,
    Layers: swap.spark,
    MessageCircle: swap.talk,
    MessageSquare: swap.talk,
    MessagesSquare: swap.talk,
    User: swap.people,
    Users: swap.people,
    Bot: swap.agent,
    Terminal: swap.work,
    TerminalSquare: swap.work,
    GitBranch: swap.branch,
    Inbox: swap.inbox,
    Send: swap.send,
    Zap: swap.energy,
    Star: swap.star,
    Bookmark: swap.mark,
    Workflow: swap.flow,
    Archive: swap.store,
    Mail: swap.mail,
    File: swap.file,
    FileText: swap.file,
  };
}

interface SkinFlavor {
  readonly title: string;
  /** The first one is the card's tooltip; the banner deals the rest. */
  readonly sayings: ReadonlyArray<string>;
  readonly sprite: string;
  readonly tokens: ThemeTokens;
  readonly icons: IconOverrides;
}

const FLAVORS: Readonly<Record<string, SkinFlavor>> = {
  commune: {
    title: "PEOPLE'S COMMUNE",
    sayings: [
      "From each according to their commits.",
      "Workers of all repos, unite!",
      "Seize the means of compilation.",
      "You have nothing to lose but your merge conflicts.",
      "The five-year plan ships Thursday.",
      "Abolish private branches.",
      "Every agent a comrade. Every token held in common.",
      "The tests belong to the people.",
    ],
    sprite: "flag",
    tokens: {
      fontSans: '"Iowan Old Style", Palatino, Georgia, serif',
      fontMono: '"Courier New", Courier, monospace',
      motionDuration: "240ms",
      motionEasing: "cubic-bezier(0.22, 1, 0.36, 1)",
    },
    icons: skinIcons({
      home: Landmark,
      folder: Wheat,
      talk: Megaphone,
      people: HandHeart,
      agent: Tractor,
      spark: Sprout,
      work: Factory,
      branch: Sprout,
      inbox: Flag,
      send: Megaphone,
      energy: Factory,
      star: Flag,
      mark: Sprout,
      flow: Tractor,
      store: Factory,
      mail: Megaphone,
      file: Scroll,
    }),
  },
  coop: {
    title: "PEOPLE'S CO-OP",
    sayings: [
      "Member prices on every token.",
      "Bring your own bag. Bring your own subscription.",
      "Owned by everyone who prompts here.",
      "Fresh context, sold in bulk.",
      "This quarter's patronage dividend: one green build.",
      "Locally sourced, free-range commits.",
    ],
    sprite: "apple",
    tokens: {
      fontSans: '"Avenir Next", "Trebuchet MS", sans-serif',
      fontMono: '"SF Mono", ui-monospace, Menlo, monospace',
      motionDuration: "180ms",
      motionEasing: "cubic-bezier(0.34, 1.2, 0.64, 1)",
    },
    icons: skinIcons({
      home: Store,
      folder: Apple,
      talk: Handshake,
      people: Handshake,
      agent: Carrot,
      spark: Leaf,
      work: Store,
      branch: Leaf,
      inbox: Apple,
      send: Handshake,
      energy: Sprout,
      star: Apple,
      mark: Leaf,
      flow: Leaf,
      store: Package,
      mail: Handshake,
      file: Leaf,
    }),
  },
  chicago: {
    title: "The Chicago School",
    sayings: [
      "The market clears at merge.",
      "There is no such thing as a free token.",
      "Let the invisible hand resolve the conflict.",
      "Every pull request is a price signal.",
      "Incentives matter. So do tests.",
      "Rational agents. Efficient merges.",
      "Deregulate the main branch.",
      "Inflation is always and everywhere a context-window phenomenon.",
    ],
    sprite: "coin",
    tokens: {
      fontSans: 'Charter, "Iowan Old Style", Georgia, serif',
      fontMono: '"SF Mono", ui-monospace, Menlo, monospace',
      motionDuration: "80ms",
      motionEasing: "cubic-bezier(0.2, 0, 0, 1)",
    },
    icons: skinIcons({
      home: Landmark,
      folder: Briefcase,
      talk: Coins,
      people: Briefcase,
      agent: CandlestickChart,
      spark: BadgeDollarSign,
      work: ChartCandlestick,
      branch: ChartCandlestick,
      inbox: PiggyBank,
      send: Coins,
      energy: BadgeDollarSign,
      star: Coins,
      mark: PiggyBank,
      flow: ChartCandlestick,
      store: Landmark,
      mail: Coins,
      file: Scroll,
    }),
  },
  desert: {
    title: "DEEP DESERT",
    sayings: [
      "The dunes keep every rebase.",
      "The spice is privately held.",
      "Whoever mines the spice sets the price.",
      "Don't tread on my dunes.",
      "Stake your claim. Homestead the sand.",
      "The worms answer to no government.",
      "Taxation is sand theft.",
      "No permits past the ridge line.",
    ],
    sprite: "worm",
    tokens: {
      fontSans: 'Rockwell, "American Typewriter", Palatino, serif',
      fontMono: '"Courier New", Courier, monospace',
      motionDuration: "360ms",
      motionEasing: "cubic-bezier(0.4, 0, 0.6, 1)",
    },
    icons: skinIcons({
      home: Tent,
      folder: Shell,
      talk: Wind,
      people: Mountain,
      agent: Bird,
      spark: Sunrise,
      work: Hourglass,
      branch: Waves,
      inbox: Shell,
      send: Wind,
      energy: Flame,
      star: Sun,
      mark: Shell,
      flow: Waves,
      store: Mountain,
      mail: Wind,
      file: Scroll,
    }),
  },
  presbyterian: {
    title: "Presbyterian",
    sayings: [
      "Decently, and in order.",
      "Predestined to pass CI.",
      "The session will now convene.",
      "Elected to merge.",
      "Reformed, and always reforming.",
    ],
    sprite: "bell",
    tokens: {
      fontSans: '"Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif',
      fontMono: '"Courier New", Courier, monospace',
      motionDuration: "200ms",
      motionEasing: "linear",
    },
    icons: skinIcons({
      home: Church,
      folder: BookHeart,
      talk: Scroll,
      people: Church,
      agent: Feather,
      spark: Cross,
      work: BookHeart,
      branch: Scroll,
      inbox: BookHeart,
      send: Feather,
      energy: Cross,
      star: Feather,
      mark: BookHeart,
      flow: Scroll,
      store: Church,
      mail: Scroll,
      file: Scroll,
    }),
  },
};

const SKIN_IDS = new Set(ZM_SKIN_THEMES.map((theme) => theme.id));

export function isZmSkinTheme(themeId: string): boolean {
  return SKIN_IDS.has(themeId);
}

export interface SkinDrawerFlavor {
  readonly themeId: string;
  readonly title: string;
  readonly sayings: ReadonlyArray<string>;
  readonly sprite: string;
}

let snapshot: ReadonlySet<string> | null = null;
const listeners = new Set<() => void>();
let activeSkinId: string | null = null;

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readStored(): ReadonlySet<string> {
  const raw = storage()?.getItem(STORAGE_KEY);
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === "string" && SKIN_IDS.has(id)));
  } catch {
    return new Set();
  }
}

function enhancedSet(): ReadonlySet<string> {
  if (!snapshot) snapshot = readStored();
  return snapshot;
}

function emit(): void {
  for (const listener of listeners) listener();
}

export function forgetSkinEnhanceStorage(): void {
  snapshot = null;
}

export function subscribeSkinEnhanced(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function isSkinEnhanced(themeId: string): boolean {
  return enhancedSet().has(themeId);
}

export function skinDrawerFlavor(themeId: string | null): SkinDrawerFlavor | null {
  if (!themeId || !isSkinEnhanced(themeId)) return null;
  const flavor = FLAVORS[themeId];
  return flavor
    ? { themeId, title: flavor.title, sayings: flavor.sayings, sprite: flavor.sprite }
    : null;
}

/** The playing skin the app is painted with right now, or null. */
export function activeSkinThemeId(): string | null {
  return activeSkinId;
}

function noteAppliedTheme(themeId: string | null): string | null {
  const gated = skinIconThemeId(themeId);
  const next = gated !== null && isZmSkinTheme(gated) ? gated : null;
  if (next !== activeSkinId) {
    activeSkinId = next;
    applySkinTakeover(next);
    emit();
  }
  return gated;
}

export function skinIconThemeId(themeId: string | null): string | null {
  if (themeId !== null && isZmSkinTheme(themeId) && !isSkinEnhanced(themeId)) return null;
  return themeId;
}

function skinFlavorTokens(themeId: string): ThemeTokens | null {
  if (!isSkinEnhanced(themeId)) return null;
  return FLAVORS[themeId]?.tokens ?? null;
}

export function applySkinTokenExtras(
  root: { style: { setProperty(name: string, value: string): void } },
  palette: { readonly id: string; readonly tokens?: ThemeTokens } | null,
): void {
  if (!palette) return;
  const extras = skinFlavorTokens(palette.id);
  if (!extras) return;
  for (const name of THEME_TOKEN_NAMES) {
    const value = extras[name];
    if (!value || palette.tokens?.[name]) continue;
    root.style.setProperty(TOKEN_VARIABLES[name], value);
  }
}

function reapplyActiveTheme(): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const themeId = root?.dataset?.themeId;
  if (!themeId || themeId === "__preview") return;
  const appearance = root.classList?.contains("dark") ? "dark" : "light";
  void import("../themePalette").then(({ applyThemePalette }) => {
    applyThemePalette(themeId, appearance);
  });
}

export function toggleSkinEnhanced(themeId: string): void {
  if (!isZmSkinTheme(themeId)) return;
  const next = new Set(enhancedSet());
  if (next.has(themeId)) next.delete(themeId);
  else next.add(themeId);
  storage()?.setItem(STORAGE_KEY, JSON.stringify([...next].toSorted()));
  snapshot = next;
  emit();
  reapplyActiveTheme();
}

for (const [themeId, flavor] of Object.entries(FLAVORS)) {
  registerThemeIcons(themeId, flavor.icons);
}

setThemeIconGate(noteAppliedTheme);
