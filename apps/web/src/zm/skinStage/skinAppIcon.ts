// A playing skin's app icon, the page favicon everywhere and the dock icon on desktop: the zmux "Z" in the skin's own style (zmux Resources/Marks).

// Loaded only when its skin plays: the five marks are ~640KB together.
const ICONS: Readonly<Record<string, () => Promise<{ default: string }>>> = {
  commune: () => import("./marks/commune.svg?raw"),
  coop: () => import("./marks/coop.svg?raw"),
  chicago: () => import("./marks/chicago.svg?raw"),
  desert: () => import("./marks/desert.svg?raw"),
  presbyterian: () => import("./marks/presbyterian.svg?raw"),
};

async function skinAppIconSvg(themeId: string): Promise<string | null> {
  const load = Object.hasOwn(ICONS, themeId) ? ICONS[themeId] : undefined;
  if (!load) return null;
  try {
    return (await load()).default || null;
  } catch {
    return null;
  }
}

const svgDataUrl = (markup: string) =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;

/** `window.z3SkinIcon`, exposed by `apps/desktop/src/zm/skinIcon/preload.ts`. */
interface SkinIconBridge {
  readonly set: (png: string | null) => Promise<void>;
}

const desktopBridge = (): SkinIconBridge | null =>
  typeof window === "undefined"
    ? null
    : ((window as unknown as { z3SkinIcon?: SkinIconBridge }).z3SkinIcon ?? null);

// The stock icon links keep their elements and only borrow the skin's href, so the unread
// badge (threadNotifications.ts), which detaches and re-attaches the first icon link, carries
// the skin with it. Restoring goes through this list, not the DOM, so a link the badge holds
// detached still gets its own href back.
const borrowed = new Map<HTMLLinkElement, { href: string; type: string }>();

function swapFavicon(markup: string | null): void {
  if (typeof document === "undefined") return;
  if (markup === null) {
    for (const [link, original] of borrowed) {
      link.href = original.href;
      link.type = original.type;
    }
    borrowed.clear();
    return;
  }
  const links = document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]');
  for (const link of links) {
    if (!borrowed.has(link)) borrowed.set(link, { href: link.href, type: link.type });
  }
  for (const link of borrowed.keys()) {
    link.type = "image/svg+xml";
    link.href = svgDataUrl(markup);
  }
}

function rasterize(markup: string, size: number): Promise<string | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.addEventListener("load", () => {
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext("2d");
      if (!context) return resolve(null);
      context.drawImage(image, 0, 0, size, size);
      try {
        resolve(canvas.toDataURL("image/png"));
      } catch {
        resolve(null);
      }
    });
    image.addEventListener("error", () => resolve(null));
    image.src = svgDataUrl(markup);
  });
}

let generation = 0;

/** Resolves once the favicon is swapped; the dock icon follows on desktop. */
export async function applySkinAppIcon(themeId: string | null): Promise<void> {
  const current = ++generation;
  const markup = themeId === null ? null : await skinAppIconSvg(themeId);
  // Another skin (or none) was asked for while this one loaded.
  if (current !== generation) return;
  swapFavicon(markup);
  const bridge = desktopBridge();
  if (!bridge) return;
  if (markup === null) {
    void bridge.set(null);
    return;
  }
  const png = await rasterize(markup, 512);
  if (current === generation && png) void bridge.set(png);
}
