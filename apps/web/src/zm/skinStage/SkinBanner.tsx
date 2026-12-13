import { useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";

import { activeSkinThemeId, subscribeSkinEnhanced } from "../skinEnhance";
import { skinScript } from "./skinScript";

import {
  SKIN_BUILDINGS,
  SKIN_MARCHERS,
  SKIN_SPRITES,
  SKIN_WORKERS,
  SPRITE_SIZE,
  type Sprite,
} from "./skinSprites";
import "./skinStage.css";
import "./skinMaterials.css";

// Plays this many cycles, then rests on the first frame: no animation runs while nobody looks.
const SPRITE_LOOPS = 3;

interface BannerStyle {
  /** Static SVG markup, painted as the banner's background. */
  readonly scene: string;
  readonly title: CSSProperties;
  readonly saying: CSSProperties;
}

const W = 320;
const H = 72;

const scene = (body: string) =>
  `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMinYMid slice">${body}</svg>`,
  )}")`;

function fanRays(cx: number, cy: number, count: number, fill: string): string {
  const step = Math.PI / count;
  return Array.from({ length: count }, (_, i) => {
    const a = -Math.PI + i * 2 * step;
    const point = (angle: number) =>
      `${(cx + 600 * Math.cos(angle)).toFixed(1)},${(cy + 600 * Math.sin(angle)).toFixed(1)}`;
    return `<polygon points="${cx},${cy} ${point(a)} ${point(a + step)}" fill="${fill}"/>`;
  }).join("");
}

const CANDLES = [
  [196, 40, 54, "#c62828"],
  [208, 34, 50, "#2e7d32"],
  [220, 38, 47, "#c62828"],
  [232, 28, 44, "#2e7d32"],
  [244, 22, 40, "#2e7d32"],
  [256, 26, 34, "#c62828"],
  [268, 14, 30, "#2e7d32"],
  [280, 18, 26, "#c62828"],
  [292, 8, 22, "#2e7d32"],
  [304, 6, 16, "#2e7d32"],
] as const;

const candles = CANDLES.map(
  ([x, top, bottom, fill]) =>
    `<g fill="${fill}"><rect x="${x - 0.5}" y="${top - 3}" width="1" height="${bottom - top + 6}"/><rect x="${x - 3}" y="${top}" width="6" height="${bottom - top}"/></g>`,
).join("");

const awning = Array.from(
  { length: 16 },
  (_, i) =>
    `<path d="M${i * 20} 0h20v8a10 10 0 0 1-20 0z" fill="${i % 2 === 0 ? "#2d6a4f" : "#f4ecd8"}"/>`,
).join("");

const windowPanes = Array.from(
  { length: 11 },
  (_, i) => `<path d="M${i * 32} 0v${H}M${i * 32} 36l16-18 16 18-16 18z"/>`,
).join("");

const BANNERS: Readonly<Record<string, BannerStyle>> = {
  commune: {
    scene: scene(
      `<rect width="${W}" height="${H}" fill="#b3141c"/>${fanRays(34, 76, 14, "#d3301f")}` +
        `<rect y="${H - 6}" width="${W}" height="6" fill="#ffd23f"/><rect y="${H - 9}" width="${W}" height="2" fill="#ffd23f"/>`,
    ),
    title: {
      fontFamily: 'Impact, "Haettenschweiler", "Arial Narrow Bold", sans-serif',
      letterSpacing: "0.08em",
      color: "#ffd23f",
      textShadow: "2px 2px 0 #6e0b0f",
    },
    saying: { fontFamily: '"Courier New", Courier, monospace', fontWeight: 700, color: "#fff3d6" },
  },
  coop: {
    scene: scene(`<rect width="${W}" height="${H}" fill="#ead5ae"/>${awning}`),
    title: {
      fontFamily: '"Avenir Next", "Trebuchet MS", sans-serif',
      fontWeight: 800,
      letterSpacing: "0.06em",
      color: "#1b4332",
    },
    saying: { fontFamily: '"Avenir Next", "Trebuchet MS", sans-serif', color: "#3b2f1e" },
  },
  chicago: {
    scene: scene(
      `<rect width="${W}" height="${H}" fill="#f4ecd8"/><g opacity=".28">${candles}</g>` +
        `<g fill="#1b1b1b"><rect y="3" width="${W}" height="1.2"/><rect y="5.5" width="${W}" height=".5"/><rect y="${H - 13}" width="${W}" height=".5"/></g>` +
        `<rect y="${H - 12}" width="${W}" height="12" fill="#1b1b1b"/>` +
        `<text x="6" y="${H - 3.5}" fill="#f2c14e" font-family="Menlo, ui-monospace, monospace" font-size="7" letter-spacing=".6">Mezze ▲4.20 · MERGE ▲0.69 · TOKENS ▼1.11 · TESTS ▲99.9 · REGULATION ▼0.00</text>`,
    ),
    title: {
      fontFamily: 'Didot, "Bodoni 72", "Bodoni MT", Georgia, serif',
      fontWeight: 700,
      fontStyle: "italic",
      color: "#1b1b1b",
    },
    saying: { fontFamily: "Charter, Georgia, serif", fontStyle: "italic", color: "#3a3226" },
  },
  desert: {
    scene: scene(
      `<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd27f"/><stop offset="1" stop-color="#ef8a3a"/></linearGradient></defs>` +
        `<rect width="${W}" height="${H}" fill="url(#sky)"/><circle cx="290" cy="18" r="12" fill="#fff1b8"/>` +
        `<path d="M262 60l8-26 8 26M265 50h10M267 42h6M270 34v-5" stroke="#5a3317" stroke-opacity=".55" stroke-width="1.6" fill="none"/>` +
        `<path d="M0 56c40-12 90-12 140 0s110 8 180-6v${H}H0z" fill="#c4823a"/>` +
        `<path d="M0 64c60-8 120-8 170 0s100 4 150-4v${H}H0z" fill="#e3a857"/>`,
    ),
    title: {
      fontFamily: 'Rockwell, "American Typewriter", "Courier New", serif',
      fontWeight: 700,
      letterSpacing: "0.1em",
      color: "#3b1e08",
    },
    saying: { fontFamily: '"American Typewriter", "Courier New", serif', color: "#3b1e08" },
  },
  presbyterian: {
    scene: scene(
      `<rect width="${W}" height="${H}" fill="#2e1747"/><g stroke="#e1b12c" stroke-opacity=".35" stroke-width="1.2" fill="none">${windowPanes}</g>`,
    ),
    title: {
      fontFamily: '"Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif',
      fontVariant: "small-caps",
      letterSpacing: "0.08em",
      color: "#f3d98a",
    },
    saying: { fontFamily: "Palatino, Georgia, serif", fontStyle: "italic", color: "#e9dcff" },
  },
};

export function skinBannerStyle(themeId: string): BannerStyle | null {
  return BANNERS[themeId] ?? null;
}

function frameRuns(rows: ReadonlyArray<string>, palette: Sprite["palette"], offset: number) {
  const rects: Array<{ x: number; y: number; width: number; fill: string }> = [];
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const key = row[x]!;
      let end = x + 1;
      while (end < row.length && row[end] === key) end += 1;
      const fill = palette[key];
      if (fill) rects.push({ x: offset + x, y, width: end - x, fill });
      x = end;
    }
  });
  return rects;
}

const CASTS = {
  hero: SKIN_SPRITES,
  marcher: SKIN_MARCHERS,
  worker: SKIN_WORKERS,
  building: SKIN_BUILDINGS,
} as const;

export function SkinSprite({
  themeId,
  size,
  cast = "hero",
  loops = SPRITE_LOOPS,
}: {
  themeId: string;
  size: number;
  cast?: keyof typeof CASTS;
  /** "infinite" only while the thing it stands for is working. */
  loops?: number | "infinite";
}) {
  const sprite = CASTS[cast][themeId];
  if (!sprite) return null;
  const count = sprite.frames.length;
  const style = {
    width: size,
    height: size,
    "--z3-sprite-frames": count,
    "--z3-sprite-ms": `${sprite.cycleMs}ms`,
    "--z3-sprite-loops": loops,
  } as CSSProperties;
  return (
    <span aria-hidden data-z3-skin="sprite" style={style}>
      <svg
        viewBox={`0 0 ${SPRITE_SIZE * count} ${SPRITE_SIZE}`}
        shapeRendering="crispEdges"
        style={{ width: size * count, height: size }}
      >
        {sprite.frames.flatMap((rows, frame) =>
          frameRuns(rows, sprite.palette, frame * SPRITE_SIZE).map((run) => (
            <rect
              key={`${frame}-${run.x}-${run.y}`}
              x={run.x}
              y={run.y}
              width={run.width}
              height={1}
              fill={run.fill}
            />
          )),
        )}
      </svg>
    </span>
  );
}

const MARCHERS = 3;

export function SkinBanner({
  themeId,
  title,
  sayings,
}: {
  themeId: string;
  title: string;
  sayings: ReadonlyArray<string>;
}) {
  const style = BANNERS[themeId];
  const [index, setIndex] = useState(() => Math.floor(Math.random() * sayings.length));
  const [replay, setReplay] = useState(0);
  if (!style) return null;
  const saying = sayings[index % sayings.length] ?? "";
  const next = () => {
    setIndex((current) => (current + 1) % sayings.length);
    setReplay((current) => current + 1);
  };
  return (
    <button
      aria-label={`${title}: ${saying} Next slogan`}
      data-z3-skin="banner"
      data-skin-banner={themeId}
      type="button"
      onClick={next}
      onPointerEnter={() => setReplay((current) => current + 1)}
    >
      <span aria-hidden data-z3-skin="scene" style={{ backgroundImage: style.scene }} />
      <span data-z3-skin="sprite-slot">
        <SkinSprite key={replay} size={56} themeId={themeId} />
      </span>
      <span data-z3-skin="text">
        <span data-z3-skin="title" style={style.title}>
          {title}
        </span>
        <span data-z3-skin="saying" style={style.saying}>
          {saying}
        </span>
      </span>
      <span aria-hidden data-z3-skin="march" key={`march-${replay}`}>
        {Array.from({ length: MARCHERS }, (_, i) => (
          <SkinSprite cast="marcher" key={i} loops={4} size={24} themeId={themeId} />
        ))}
      </span>
    </button>
  );
}

/** A right panel's header in the playing skin's words, or nothing. */
export function SkinPanelBanner({ panel }: { panel: string }) {
  const themeId = useSyncExternalStore(subscribeSkinEnhanced, activeSkinThemeId, () => null);
  const copy = skinScript(themeId)?.panels[panel];
  const style = themeId === null ? undefined : BANNERS[themeId];
  if (themeId === null || !copy || !style) return null;
  return (
    <div data-z3-skin="panel" data-skin-panel={panel}>
      <span aria-hidden data-z3-skin="scene" style={{ backgroundImage: style.scene }} />
      <span data-z3-skin="sprite-slot">
        <SkinSprite cast="marcher" size={36} themeId={themeId} />
      </span>
      <span data-z3-skin="text">
        <span data-z3-skin="title" style={style.title}>
          {copy.title}
        </span>
        <span data-z3-skin="saying" style={style.saying}>
          {copy.saying}
        </span>
      </span>
    </div>
  );
}

/** Puts the playing skin's header above a panel. The wrappers are always there (display:
 * contents with no skin), so starting or stopping a skin never remounts the panel. */
export function SkinPanelFrame({ panel, children }: { panel: string; children: ReactNode }) {
  const themeId = useSyncExternalStore(subscribeSkinEnhanced, activeSkinThemeId, () => null);
  const framed = skinScript(themeId)?.panels[panel] !== undefined;
  return (
    <div className={framed ? "flex h-full min-h-0 flex-col" : "contents"}>
      {framed ? <SkinPanelBanner panel={panel} /> : null}
      <div className={framed ? "flex min-h-0 flex-1 flex-col" : "contents"}>{children}</div>
    </div>
  );
}

export function useSkinThemeId(): string | null {
  return useSyncExternalStore(subscribeSkinEnhanced, activeSkinThemeId, () => null);
}

/** The playing skin's worker, looping while a lane works; `fallback` with no skin playing.
 * Takes a `size` box but never draws under 16px, where pixels would drop out. */
export function SkinWorkSprite({ size, fallback }: { size: number; fallback?: ReactNode }) {
  const themeId = useSkinThemeId();
  if (themeId === null || !SKIN_WORKERS[themeId]) return fallback ?? null;
  const drawn = Math.max(size, SPRITE_SIZE);
  return (
    <span aria-hidden data-z3-skin="work" style={{ margin: (size - drawn) / 2 }}>
      <SkinSprite cast="worker" loops="infinite" size={drawn} themeId={themeId} />
    </span>
  );
}
