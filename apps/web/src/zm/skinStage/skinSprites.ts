// Pixel sprites for the skin banners: 16x16 frames, one palette letter per pixel, "." is clear.

export const SPRITE_SIZE = 16;

export interface Sprite {
  readonly palette: Readonly<Record<string, string>>;
  readonly frames: ReadonlyArray<ReadonlyArray<string>>;
  /** One pass through every frame. */
  readonly cycleMs: number;
}

type Grid = string[][];

const blank = (): Grid =>
  Array.from({ length: SPRITE_SIZE }, () => Array<string>(SPRITE_SIZE).fill("."));

function put(grid: Grid, x: number, y: number, color: string): void {
  const row = grid[Math.round(y)];
  const col = Math.round(x);
  if (row && col >= 0 && col < SPRITE_SIZE) row[col] = color;
}

const rows = (grid: Grid): ReadonlyArray<string> => grid.map((row) => row.join(""));

function stamp(grid: Grid, x: number, y: number, art: ReadonlyArray<string>): void {
  art.forEach((line, dy) => {
    [...line].forEach((color, dx) => {
      if (color !== ".") put(grid, x + dx, y + dy, color);
    });
  });
}

const FLAG_WAVE = [0, 0, 1, 1] as const;

function flagFrame(frame: number): ReadonlyArray<string> {
  const grid = blank();
  put(grid, 3, 0, "k");
  for (let y = 1; y < SPRITE_SIZE; y += 1) put(grid, 3, y, "p");
  const lift = (col: number) => (col < 2 ? 0 : FLAG_WAVE[(col - frame + 8) % 4]!);
  for (let col = 0; col < 11; col += 1) {
    const dy = lift(col);
    const fold = col < 10 && lift(col + 1) > dy;
    for (let row = 0; row < 7; row += 1) put(grid, 4 + col, 2 + row + dy, fold ? "d" : "r");
  }
  const star = [
    [2, 1],
    [1, 2],
    [2, 2],
    [3, 2],
    [2, 3],
    [1, 4],
    [3, 4],
  ] as const;
  for (const [col, row] of star) put(grid, 4 + col, 2 + row + lift(col), "y");
  return rows(grid);
}

const COIN_RADII = [6.4, 3.6, 1, 3.6] as const;
const DOLLAR = ["..s..", ".sss.", "s.s..", ".sss.", "..s.s", ".sss.", "..s.."] as const;

function coinFrame(frame: number): ReadonlyArray<string> {
  const grid = blank();
  const rx = COIN_RADII[frame]!;
  for (let y = 0; y < SPRITE_SIZE; y += 1) {
    for (let x = 0; x < SPRITE_SIZE; x += 1) {
      const d = ((x - 7.5) / rx) ** 2 + ((y - 7.5) / 6.8) ** 2;
      if (d <= 1) put(grid, x, y, rx < 2 || d > 0.62 ? "G" : "g");
    }
  }
  if (frame === 0) {
    stamp(grid, 6, 4, DOLLAR);
    put(grid, 4, 4, "w");
    put(grid, 5, 3, "w");
  }
  return rows(grid);
}

// The arc a worm swims: angle 0 surfaces at the right, PI dives at the left.
const WORM_SPANS = [
  { from: 0, to: 0.5, head: true, spray: [13, 15] },
  { from: 0, to: Math.PI * 0.55, head: true, spray: [14] },
  { from: 0.3, to: Math.PI * 0.9, head: true, spray: [] },
  { from: Math.PI * 0.6, to: Math.PI, head: false, spray: [1, 3] },
] as const;
const WORM_HEAD = [".ttt.", "tmmmt", "tmMmt", "tmmmt", ".ttt."] as const;

function wormFrame(frame: number): ReadonlyArray<string> {
  const grid = blank();
  stamp(grid, 12, 0, [".u.", "uuu", ".u."]);
  const span = WORM_SPANS[frame]!;
  const at = (angle: number) => [7.5 + 5.5 * Math.cos(angle), 13.5 - 8 * Math.sin(angle)] as const;
  let segment = 0;
  for (let angle = span.from; angle <= span.to; angle += 0.07, segment += 1) {
    const [x, y] = at(angle);
    const color = segment % 5 === 4 ? "W" : "w";
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1)
        if (dx * dx + dy * dy < 2) put(grid, x + dx, y + dy, color);
    }
  }
  if (span.head) {
    const [x, y] = at(span.to);
    stamp(grid, Math.round(x) - 2, Math.round(y) - 2, WORM_HEAD);
  }
  for (const x of span.spray) {
    put(grid, x, 10, "o");
    put(grid, x - 1, 8, "o");
  }
  for (let x = 0; x < SPRITE_SIZE; x += 1) {
    const top = 13 + Math.round(Math.sin(x / 2.4) * 0.8);
    put(grid, x, top, "s");
    for (let y = top + 1; y < SPRITE_SIZE; y += 1) put(grid, x, y, "S");
  }
  return rows(grid);
}

const APPLE_DROP = [1, 4, 7, 4] as const;
const APPLE = [".l..", ".al.", "aaha", "aaaa", ".aa."] as const;
const APPLE_SQUASHED = [".l...", ".aal.", "aaaha", ".aaa."] as const;

function appleFrame(frame: number): ReadonlyArray<string> {
  const grid = blank();
  if (frame === 2) stamp(grid, 6, 6, APPLE_SQUASHED);
  else stamp(grid, 6, APPLE_DROP[frame]!, APPLE);
  for (let y = 10; y < SPRITE_SIZE; y += 1) {
    for (let x = 2; x < 14; x += 1) {
      const edge = x === 2 || x === 13 || y === 10;
      put(grid, x, y, edge || y % 2 === 1 ? "B" : "b");
    }
  }
  return rows(grid);
}

const BELL_TILT = [-2, 0, 2, 0] as const;
const BELL_WIDTHS = [2, 4, 4, 6, 6, 6, 8, 10] as const;

function bellFrame(frame: number): ReadonlyArray<string> {
  const grid = blank();
  for (let x = 2; x < 14; x += 1) put(grid, x, 1, "p");
  put(grid, 7, 2, "p");
  put(grid, 8, 2, "p");
  const tilt = BELL_TILT[frame]!;
  BELL_WIDTHS.forEach((width, row) => {
    const shift = Math.round((tilt * (row + 1)) / BELL_WIDTHS.length);
    const left = 8 - width / 2 + shift;
    for (let i = 0; i < width; i += 1) put(grid, left + i, 3 + row, i === 0 ? "d" : "g");
  });
  put(grid, 8 + Math.round(tilt * 1.4), 11, "d");
  put(grid, 8 + Math.round(tilt * 1.4), 12, "d");
  if (tilt !== 0) {
    const side = tilt > 0 ? 14 : 1;
    put(grid, side, 6, "y");
    put(grid, side, 9, "y");
  }
  return rows(grid);
}

const frames = (draw: (frame: number) => ReadonlyArray<string>) => [0, 1, 2, 3].map(draw);

export const SKIN_SPRITES: Readonly<Record<string, Sprite>> = {
  commune: {
    palette: { k: "#ffd23f", p: "#6b4a2b", r: "#e0301e", d: "#a3170d", y: "#ffd23f" },
    frames: frames(flagFrame),
    cycleMs: 560,
  },
  coop: {
    palette: { a: "#e5383b", h: "#ffb3b3", l: "#52b788", b: "#b5651d", B: "#7a4013" },
    frames: frames(appleFrame),
    cycleMs: 640,
  },
  chicago: {
    palette: { g: "#f2c14e", G: "#b8860b", w: "#fff6cf", s: "#7a5200" },
    frames: frames(coinFrame),
    cycleMs: 480,
  },
  desert: {
    palette: {
      u: "#fff1b8",
      w: "#8a6248",
      W: "#5a3c2a",
      m: "#2b1a12",
      M: "#120a06",
      t: "#f4e6c8",
      o: "#ff7a1a",
      s: "#c4823a",
      S: "#e3a857",
    },
    frames: frames(wormFrame),
    cycleMs: 1100,
  },
  presbyterian: {
    palette: { p: "#5b3a29", g: "#e1b12c", d: "#9a7410", y: "#fff1b8" },
    frames: frames(bellFrame),
    cycleMs: 900,
  },
};

const LEGS_STRIDE = ["..ppp..", ".pp.pp.", ".p...p.", "p.....p", "p.....p", "b.....b"] as const;
const LEGS_TOGETHER = ["..ppp..", "..ppp..", "..p.p..", "..p.p..", "..p.p..", "..b.b.."] as const;

function workerFrame(frame: number): ReadonlyArray<string> {
  const grid = blank();
  const up = frame % 2 === 0 ? 0 : 1;
  stamp(grid, 5, 1, ["ccccc", "cccccc"]);
  stamp(grid, 6, 3, ["kkk", "kke", "kkk"]);
  stamp(grid, 5, 6, ["rrrrr", "rrrrr", "rrrrr", "rrrrr"]);
  stamp(grid, 4, 10, frame % 2 === 0 ? LEGS_STRIDE : LEGS_TOGETHER);
  stamp(grid, 10, 5 + up, ["k", "k"]);
  put(grid, 11, 4 + up, "k");
  stamp(grid, 11, up, ["hhh", "hhh", ".w.", ".w."]);
  put(grid, 4, 7, "k");
  return rows(grid);
}

const BULL_BODY = [
  "...........w..w.",
  "...........wBBw.",
  ".t.BBBBBBBBBBBeB",
  "t..BBBBBBBBBBBBn",
  "...BBBBBBBBBBBBn",
  "...BBBBBBBBBBB..",
  "...DBBBBBBBBBD..",
] as const;
const BULL_GALLOP = [
  "...DD.....DD....",
  "..D..D...D..D...",
  "..D...D..D...D..",
  ".DD...DD.DD...DD",
] as const;
const BULL_TUCK = [
  "....DD....DD....",
  "....DD....DD....",
  "....DD....DD....",
  "....DD....DD....",
] as const;

function bullFrame(frame: number): ReadonlyArray<string> {
  const grid = blank();
  const lift = frame === 1 ? 1 : 0;
  stamp(grid, 0, 3 - lift, BULL_BODY);
  stamp(grid, 0, 10 - lift, frame % 2 === 0 ? BULL_GALLOP : BULL_TUCK);
  if (frame === 0) stamp(grid, 0, 13, ["u.", ".u"]);
  if (frame === 2) stamp(grid, 0, 12, [".u", "u."]);
  return rows(grid);
}

function harvesterFrame(frame: number): ReadonlyArray<string> {
  const grid = blank();
  put(grid, 3 + (frame % 2), 2 - (frame % 2), "u");
  put(grid, 4, 3, "u");
  stamp(grid, 3, 4, ["mm"]);
  stamp(grid, 2, 5, [
    "mmmmmmmmm",
    "mmgggmmmmm",
    "mmgggmmmmmaa",
    "mmmmmmmmmmmmaa",
    "mmmmmmmmmmmm.aa",
  ]);
  put(grid, 1, 8, "m");
  put(grid, 1, 9, "m");
  for (let x = 0; x < 13; x += 1) {
    for (let y = 10; y < 13; y += 1) put(grid, x, y, (x + y + frame) % 2 === 0 ? "T" : "t");
  }
  put(grid, 15, 10, "a");
  if (frame % 2 === 0) stamp(grid, 13, 11, ["o.o", ".o."]);
  for (let x = 0; x < SPRITE_SIZE; x += 1) {
    put(grid, x, 13, "s");
    put(grid, x, 14, "S");
    put(grid, x, 15, "S");
  }
  return rows(grid);
}

const CART = [
  "h...............",
  ".h..a.al.a......",
  "..haaaaaaaa.....",
  "..HHHHHHHHHH....",
  "..H.H.H.H.HH....",
  "...HHHHHHHH.....",
  "....H.....H.....",
  "....HHHHHHH.....",
] as const;

function cartFrame(frame: number): ReadonlyArray<string> {
  const grid = blank();
  const bounce = frame % 2;
  stamp(grid, 0, 4 - bounce, CART);
  const wheel = frame % 2 === 0 ? ["o", "o"] : ["O", "o"];
  stamp(grid, 4, 12 - bounce, wheel);
  stamp(grid, 10, 12 - bounce, wheel);
  return rows(grid);
}

const NOTE = [".nn", ".n.", "nn."] as const;

function choirFrame(frame: number): ReadonlyArray<string> {
  const grid = blank();
  const sway = frame === 1 ? 1 : frame === 3 ? -1 : 0;
  stamp(grid, 6 + sway, 2, ["kkk", "kke", frame % 2 === 0 ? "kmk" : "kkk"]);
  stamp(grid, 5 + sway, 5, [".www."]);
  stamp(grid, 4, 6, [
    ".rrrrr.",
    ".rrrrrg",
    "rrrrrrg",
    "rrrrrrr",
    "rrrrrrr",
    "rrrrrrr",
    "rrrrrrr",
    "rrrrrrr",
    ".rrrrr.",
  ]);
  stamp(grid, 11, 1 + frame, NOTE);
  return rows(grid);
}

/** A second character per skin: marches in the poster, parades on a finished turn. */
export const SKIN_MARCHERS: Readonly<Record<string, Sprite>> = {
  commune: {
    palette: {
      c: "#5c5c5c",
      k: "#f1c27d",
      e: "#222222",
      r: "#d62828",
      p: "#2b3a67",
      b: "#1a1a1a",
      h: "#9aa0a6",
      w: "#8b5a2b",
    },
    frames: frames(workerFrame),
    cycleMs: 520,
  },
  coop: {
    palette: { h: "#555555", a: "#e5383b", l: "#52b788", H: "#9aa0a6", o: "#333333", O: "#777777" },
    frames: frames(cartFrame),
    cycleMs: 420,
  },
  chicago: {
    palette: {
      w: "#f4e6c8",
      B: "#6b3e26",
      D: "#3e2415",
      e: "#111111",
      n: "#c98b6b",
      t: "#3e2415",
      u: "#c9b79c",
    },
    frames: frames(bullFrame),
    cycleMs: 440,
  },
  desert: {
    palette: {
      u: "#a89f91",
      m: "#8d6e63",
      g: "#ffd27f",
      a: "#5d4037",
      T: "#3e2723",
      t: "#6d4c41",
      o: "#ff7a1a",
      s: "#c4823a",
      S: "#e3a857",
    },
    frames: frames(harvesterFrame),
    cycleMs: 480,
  },
  presbyterian: {
    palette: {
      k: "#f1c27d",
      e: "#222222",
      m: "#7a2e2e",
      w: "#ffffff",
      r: "#4b2a7b",
      g: "#e1b12c",
      n: "#f3d98a",
    },
    frames: frames(choirFrame),
    cycleMs: 900,
  },
};

// Swing a hammer about a hand off the right edge; "strike" is the frame it lands.
const HAMMER_ANGLES = [1.3, 0.7, 0, 0.35] as const;

function forgeFrame(frame: number): ReadonlyArray<string> {
  const grid = blank();
  stamp(grid, 1, 11, ["aaaaaaaaaaa", "..aaaaaaaa", "....aaaa", "...aaaaaa", "..aaaaaaaa"]);
  stamp(grid, 6, 10, ["oooo"]);
  const theta = Math.PI + HAMMER_ANGLES[frame]!;
  const [dx, dy] = [Math.cos(theta), Math.sin(theta)];
  const [px, py] = [14, 8];
  for (let t = 0; t <= 5; t += 0.5) put(grid, px + dx * t, py + dy * t, "w");
  for (let along = 5; along <= 6.5; along += 0.5) {
    for (let side = -1.5; side <= 1.5; side += 0.5) {
      put(grid, px + dx * along - dy * side, py + dy * along + dx * side, "h");
    }
  }
  if (frame === 2) stamp(grid, 2, 6, ["y...y", ".y.y.", "....."]);
  if (frame === 3) stamp(grid, 1, 4, ["y.....y", "..y.y..", "y......"]);
  return rows(grid);
}

const DROPS = [8, 10, 12, 9] as const;

function gardenFrame(frame: number): ReadonlyArray<string> {
  const grid = blank();
  stamp(grid, 0, 2, [".c....", "c.c...", "cccccc..", "ccccc.c.", "ccccc..c", "ccccc..."]);
  put(grid, 9, DROPS[frame]!, "d");
  put(grid, 10, DROPS[(frame + 2) % 4]!, "d");
  const height = frame + 1;
  for (let y = 0; y < height; y += 1) put(grid, 12, 12 - y, "l");
  stamp(grid, 11, 12 - height, ["L.L"]);
  for (let y = 13; y < SPRITE_SIZE; y += 1) {
    for (let x = 0; x < SPRITE_SIZE; x += 1) put(grid, x, y, (x * 3 + y) % 5 === 0 ? "B" : "b");
  }
  return rows(grid);
}

const TICKS = [4, 7, 5, 10, 8, 12, 9, 13] as const;

function tradeFrame(frame: number): ReadonlyArray<string> {
  const grid = blank();
  for (let bar = 0; bar < 4; bar += 1) {
    const value = TICKS[frame + bar]!;
    const prior = TICKS[(frame + bar + 7) % 8]!;
    const color = value >= prior ? "g" : "r";
    const x = 1 + bar * 4;
    const top = 14 - value;
    const bottom = Math.min(14, top + 3 + (bar % 2));
    for (let y = top; y <= bottom; y += 1) {
      put(grid, x, y, color);
      put(grid, x + 1, y, color);
    }
    put(grid, x, top - 1, color);
  }
  for (let x = 0; x < SPRITE_SIZE; x += 1) put(grid, x, 15, "k");
  return rows(grid);
}

// The thumper's cap height per frame; 5 is the thump.
const THUMP = [5, 3, 1, 3] as const;

function thumperFrame(frame: number): ReadonlyArray<string> {
  const grid = blank();
  const cap = THUMP[frame]!;
  stamp(grid, 5, cap, ["hhhhhh"]);
  for (let y = cap + 1; y < 8; y += 1) stamp(grid, 7, y, ["pp"]);
  stamp(grid, 6, 8, ["mmmm", "mmmm", "mMMm", "mmmm", "mmmm"]);
  if (frame === 0) stamp(grid, 2, 11, ["o..........o", ".o........o."]);
  if (frame === 1) stamp(grid, 0, 10, ["o..............o", ".o............o."]);
  for (let x = 0; x < SPRITE_SIZE; x += 1) {
    put(grid, x, 13, "s");
    put(grid, x, 14, "S");
    put(grid, x, 15, "S");
  }
  return rows(grid);
}

function scribeFrame(frame: number): ReadonlyArray<string> {
  const grid = blank();
  for (let y = 4; y <= 13; y += 1) {
    for (let x = 1; x <= 14; x += 1) put(grid, x, y, x === 1 || x === 14 ? "Q" : "q");
  }
  stamp(grid, 3, 6, ["ii.iii.iiii"]);
  const written = 2 + frame * 3;
  for (let x = 0; x < written; x += 1) if (x % 4 !== 3) put(grid, 3 + x, 9, "i");
  const tip = 3 + written;
  put(grid, tip, 9, "F");
  stamp(grid, tip, 3, ["....ff", "...ff.", "..ff..", ".Ff...", "F....."]);
  return rows(grid);
}

/** Loops beside a lane while its agent works: in the sidebar, the transcript and Compute. */
export const SKIN_WORKERS: Readonly<Record<string, Sprite>> = {
  commune: {
    palette: { a: "#3a3a3a", o: "#ff7a1a", w: "#8b5a2b", h: "#9aa0a6", y: "#ffd23f" },
    frames: frames(forgeFrame),
    cycleMs: 560,
  },
  coop: {
    palette: { c: "#2d6a4f", d: "#7ec8e3", l: "#52b788", L: "#95d5b2", b: "#7a4013", B: "#4a260b" },
    frames: frames(gardenFrame),
    cycleMs: 900,
  },
  chicago: {
    palette: { g: "#2e7d32", r: "#c62828", k: "#1b1b1b" },
    frames: frames(tradeFrame),
    cycleMs: 1000,
  },
  desert: {
    palette: {
      h: "#5d4037",
      p: "#a89f91",
      m: "#8d6e63",
      M: "#ff7a1a",
      o: "#ff7a1a",
      s: "#c4823a",
      S: "#e3a857",
    },
    frames: frames(thumperFrame),
    cycleMs: 640,
  },
  presbyterian: {
    palette: { q: "#f3e6c4", Q: "#c9a96e", i: "#2e1747", f: "#7a4fb0", F: "#2e1747" },
    frames: frames(scribeFrame),
    cycleMs: 1000,
  },
};

const SMOKE = [
  [],
  [[11, 2]],
  [
    [12, 1],
    [11, 3],
  ],
  [
    [13, 0],
    [12, 2],
  ],
] as const;

function factoryFrame(frame: number): ReadonlyArray<string> {
  const grid = blank();
  stamp(grid, 11, 4, ["cc", "cc", "cc", "cc"]);
  stamp(grid, 0, 7, ["r...r...r.......", "rr..rr..rr......"]);
  for (let y = 8; y < SPRITE_SIZE; y += 1) {
    for (let x = 0; x < SPRITE_SIZE; x += 1) if (y > 8 || x % 4 < 2) put(grid, x, y, "r");
  }
  for (const x of [2, 6, 10]) stamp(grid, x, 11, frame === 0 ? ["dd", "dd"] : ["yy", "yy"]);
  for (const [x, y] of SMOKE[frame]!) stamp(grid, x, y, ["gg", "gg"]);
  return rows(grid);
}

function windmillFrame(frame: number): ReadonlyArray<string> {
  const grid = blank();
  stamp(grid, 5, 7, [
    ".aaaa.",
    ".aaaa.",
    "aaaaaa",
    "aaddaa",
    "aaddaa",
    "aaddaa",
    "aaddaa",
    "aaddaa",
  ]);
  for (let x = 0; x < SPRITE_SIZE; x += 1) put(grid, x, 15, "l");
  const [cx, cy] = [7.5, 5];
  for (let blade = 0; blade < 4; blade += 1) {
    const angle = (blade * Math.PI) / 2 + (frame * Math.PI) / 8;
    for (let t = 1; t <= 5.5; t += 0.5) {
      put(grid, cx + Math.cos(angle) * t, cy + Math.sin(angle) * t, t > 2.5 ? "s" : "w");
    }
  }
  put(grid, cx, cy, "w");
  return rows(grid);
}

function exchangeFrame(frame: number): ReadonlyArray<string> {
  const grid = blank();
  stamp(grid, 0, 1, [
    ".......kk.......",
    ".....kkkkkk.....",
    "...kkkkkkkkkk...",
    ".kkkkkkkkkkkkkk.",
  ]);
  stamp(grid, 0, 5, ["kkkkkkkkkkkkkkkk"]);
  for (let x = 1; x < 15; x += 1) {
    const lit = frame !== 0 && (x + frame) % 3 === 0;
    put(grid, x, 6, lit ? (x % 2 === 0 ? "g" : "r") : "t");
  }
  for (let y = 7; y < 14; y += 1) for (const x of [1, 2, 5, 6, 9, 10, 13, 14]) put(grid, x, y, "c");
  stamp(grid, 0, 14, ["kkkkkkkkkkkkkkkk", "kkkkkkkkkkkkkkkk"]);
  return rows(grid);
}

const KIRK_BELL = [0, -1, 0, 1] as const;

function kirkFrame(frame: number): ReadonlyArray<string> {
  const grid = blank();
  stamp(grid, 6, 0, ["..x.", ".xxx", "..x.", ".ss.", "ssss", "s..s", "s..s", "ssss"]);
  const swing = KIRK_BELL[frame]!;
  stamp(grid, 7 + swing, 5, ["gg", "gg"]);
  for (let y = 8; y < SPRITE_SIZE; y += 1) {
    for (let x = 1; x < 15; x += 1) put(grid, x, y, "s");
  }
  stamp(grid, 1, 8, ["...ss....ss...."]);
  stamp(grid, 7, 12, ["dd", "dd", "dd", "dd"]);
  stamp(grid, 3, 10, ["w", "w"]);
  stamp(grid, 11, 10, ["w", "w"]);
  if (swing !== 0) stamp(grid, swing > 0 ? 12 : 2, 3, ["y", ".", "y"]);
  return rows(grid);
}

/** Stands for a machine in Compute: still while it idles, working while it runs sessions. */
export const SKIN_BUILDINGS: Readonly<Record<string, Sprite>> = {
  commune: {
    palette: { c: "#6e0b0f", r: "#b3141c", d: "#5c0a0e", y: "#ffd23f", g: "#9aa0a6" },
    frames: frames(factoryFrame),
    cycleMs: 800,
  },
  coop: {
    palette: { a: "#b5651d", d: "#7a4013", l: "#52b788", w: "#5b3a29", s: "#f4ecd8" },
    frames: frames(windmillFrame),
    cycleMs: 600,
  },
  chicago: {
    palette: { k: "#3a3226", c: "#c9b79c", t: "#1b1b1b", g: "#4caf50", r: "#e53935" },
    frames: frames(exchangeFrame),
    cycleMs: 720,
  },
  desert: SKIN_MARCHERS.desert!,
  presbyterian: {
    palette: { x: "#e1b12c", s: "#8e8a9c", g: "#e1b12c", d: "#2e1747", w: "#c9b3ff", y: "#fff1b8" },
    frames: frames(kirkFrame),
    cycleMs: 900,
  },
};
