// A played skin's cursor and the faint emblem behind the chat, set as CSS variables on <html>.
import { SKIN_SPRITES } from "./skinSprites";

type Shape = ReadonlyArray<string>;

const ARROW = [
  "X...........",
  "XX..........",
  "XoX.........",
  "XooX........",
  "XoooX.......",
  "XooooX......",
  "XoooooX.....",
  "XooooooX....",
  "XoooooooX...",
  "XooooooooX..",
  "XoooooXXXXX.",
  "XooXooX.....",
  "XoX.XooX....",
  "XX..XooX....",
  "X....XooX...",
  ".....XooX...",
  "......XX....",
] as const;

const HAMMER = [
  "hhhhh.....",
  "hhhhhh....",
  "hhhhh.....",
  "..ww......",
  "...ww.....",
  "....ww....",
  ".....ww...",
  "......ww..",
  ".......ww.",
] as const;
const PICKAXE = [
  ".hhhhhhh..",
  "hh.....hh.",
  "h..ww...h.",
  "....ww....",
  ".....ww...",
  "......ww..",
  ".......ww.",
  "........ww",
] as const;
const APPLE = ["..l...", ".aal..", "aaaaa.", "aaaaaa", "aaaaaa", ".aaaa."] as const;
const QUILL = [
  "......ffff",
  ".....fffff",
  "....fffff.",
  "...ffff...",
  "..fff.....",
  ".ff.......",
  "k.........",
] as const;

/** Adds a dark outline so a cursor reads on light and dark canvases. */
function outlined(shape: Shape): Shape {
  const height = shape.length + 2;
  const width = Math.max(...shape.map((row) => row.length)) + 2;
  const at = (x: number, y: number) => shape[y - 1]?.[x - 1] ?? ".";
  return Array.from({ length: height }, (_, y) =>
    Array.from({ length: width }, (_, x) => {
      const own = at(x, y);
      if (own !== ".") return own;
      const touches = [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ].some(([dx, dy]) => at(x + dx!, y + dy!) !== ".");
      return touches ? "X" : ".";
    }).join(""),
  );
}

function pixelSvg(shape: Shape, palette: Readonly<Record<string, string>>, scale: number): string {
  const width = Math.max(...shape.map((row) => row.length));
  const rects = shape
    .flatMap((row, y) =>
      [...row].map((key, x) => {
        const fill = palette[key];
        return fill ? `<rect x="${x}" y="${y}" width="1" height="1" fill="${fill}"/>` : "";
      }),
    )
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(width * scale)}" height="${Math.round(shape.length * scale)}" viewBox="0 0 ${width} ${shape.length}" shape-rendering="crispEdges">${rects}</svg>`;
}

const url = (markup: string) =>
  `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}")`;

interface SkinChrome {
  readonly arrow: string;
  readonly pointer: readonly [
    shape: Shape,
    palette: Readonly<Record<string, string>>,
    x: number,
    y: number,
  ];
  readonly watermark: string;
}

const coinShape = (): Shape => SKIN_SPRITES.chicago!.frames[0]!;

const EMBLEM_SIZE = 400;
const emblem = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${EMBLEM_SIZE} ${EMBLEM_SIZE}" fill="none" stroke="currentColor" stroke-width="6" stroke-linejoin="round">${body}</svg>`;

function star(cx: number, cy: number, outer: number, inner: number): string {
  return Array.from({ length: 10 }, (_, i) => {
    const radius = i % 2 === 0 ? outer : inner;
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    return `${(cx + radius * Math.cos(angle)).toFixed(1)},${(cy + radius * Math.sin(angle)).toFixed(1)}`;
  }).join(" ");
}

const CHROME: Readonly<Record<string, SkinChrome>> = {
  commune: {
    arrow: "#e0301e",
    pointer: [HAMMER, { h: "#c0c4c8", w: "#8b5a2b" }, 1, 1],
    watermark: emblem(
      `<polygon points="${star(200, 190, 150, 60)}"/>` +
        Array.from({ length: 12 }, (_, i) => {
          const a = (i * Math.PI) / 6;
          return `<path d="M${(200 + 175 * Math.cos(a)).toFixed(1)} ${(190 + 175 * Math.sin(a)).toFixed(1)}L${(200 + 195 * Math.cos(a)).toFixed(1)} ${(190 + 195 * Math.sin(a)).toFixed(1)}"/>`;
        }).join(""),
    ),
  },
  coop: {
    arrow: "#2d6a4f",
    pointer: [APPLE, { a: "#e5383b", l: "#52b788" }, 2, 1],
    watermark: emblem(
      `<path d="M200 130c-30-30-125-25-125 60 0 75 60 140 100 140 12 0 18-6 25-6s13 6 25 6c40 0 100-65 100-140 0-85-95-90-125-60z"/><path d="M200 130c0-25 5-45 20-60M215 95c20-35 65-40 85-30-15 30-55 45-85 30z"/>`,
    ),
  },
  chicago: {
    arrow: "#d4a72c",
    pointer: [coinShape(), { g: "#f2c14e", G: "#b8860b", w: "#fff6cf", s: "#7a5200" }, 8, 8],
    watermark: emblem(
      `<path d="M60 320L150 230l60 50 130-150"/><path d="M290 130h50v50"/>` +
        [90, 150, 210, 270, 330]
          .map(
            (x, i) => `<rect x="${x - 12}" y="${300 - i * 40}" width="24" height="${50 + i * 8}"/>`,
          )
          .join(""),
    ),
  },
  desert: {
    arrow: "#e3a857",
    pointer: [PICKAXE, { h: "#9aa0a6", w: "#8b5a2b" }, 0, 2],
    watermark: emblem(
      `<circle cx="270" cy="120" r="60"/><path d="M20 300c70-40 150-40 220 0s110 20 140-10"/><path d="M40 350c60-25 120-25 180 0s100 15 160-10"/>`,
    ),
  },
  presbyterian: {
    arrow: "#7b4bb5",
    pointer: [QUILL, { f: "#f3ecff", k: "#222222" }, 0, 6],
    watermark: emblem(
      `<path d="M120 380V200c0-80 40-130 80-160 40 30 80 80 80 160v180z"/><path d="M200 120v170M150 180h100"/>`,
    ),
  },
};

export function skinEmblemUrl(themeId: string): string | null {
  const chrome = CHROME[themeId];
  return chrome ? url(chrome.watermark.replace("currentColor", chrome.arrow)) : null;
}

const ARROW_SCALE = 1.4;
const POINTER_SCALE = 2;

/** Null clears the cursor and emblem. */
export function applySkinChrome(themeId: string | null): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const chrome = themeId === null ? undefined : CHROME[themeId];
  if (!chrome || themeId === null) {
    delete root.dataset.z3SkinPlay;
    for (const name of ["--z3-skin-cursor", "--z3-skin-pointer", "--z3-skin-watermark"]) {
      root.style.removeProperty(name);
    }
    return;
  }
  root.dataset.z3SkinPlay = themeId;
  const arrow = pixelSvg(outlined(ARROW), { X: "#111111", o: chrome.arrow }, ARROW_SCALE);
  const [shape, palette, x, y] = chrome.pointer;
  const pointer = pixelSvg(outlined(shape), { X: "#111111", ...palette }, POINTER_SCALE);
  root.style.setProperty("--z3-skin-cursor", `${url(arrow)} 1 1`);
  root.style.setProperty(
    "--z3-skin-pointer",
    `${url(pointer)} ${Math.round((x + 1) * POINTER_SCALE)} ${Math.round((y + 1) * POINTER_SCALE)}`,
  );
  const emblem = chrome.watermark.replace("currentColor", chrome.arrow);
  root.style.setProperty(
    "--z3-skin-watermark",
    url(emblem.replace('stroke-width="6"', 'stroke-width="6" stroke-opacity=".08"')),
  );
}
