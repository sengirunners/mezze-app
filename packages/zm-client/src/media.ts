import { videoMimeType } from "@t3tools/shared/video";

export type MediaKind = "video" | "html";

/**
 * `src` is what plays or frames; `page` is the link as written, for "Open in browser". `open` is
 * `browser` when the link cannot be embedded: plain http (mixed content under https Z3) or a
 * worm share without its token.
 */
export type MediaLink = {
  readonly kind: MediaKind;
  readonly src: string;
  readonly page: string;
  readonly open: "inline" | "browser";
};

const HTML_FILE = /\.html?$/i;
const WORM_SHARE = /^\/s\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i;

/** A worm share link is `/s/<id>#<token>`; its playback URL is `/api/v1/shares/<id>/media?token=<token>`. */
export function mediaLink(url: string): MediaLink | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const secure = parsed.protocol === "https:";
  const { pathname } = parsed;
  if (videoMimeType({ name: pathname, mimeType: "" }) !== null) {
    return { kind: "video", src: url, page: url, open: secure ? "inline" : "browser" };
  }
  if (HTML_FILE.test(pathname)) {
    return { kind: "html", src: url, page: url, open: secure ? "inline" : "browser" };
  }
  const share = WORM_SHARE.exec(pathname);
  if (share) {
    const token = parsed.hash.slice(1);
    return token && secure
      ? {
          kind: "video",
          src: `${parsed.origin}/api/v1/shares/${share[1]}/media?token=${encodeURIComponent(token)}`,
          page: url,
          open: "inline",
        }
      : { kind: "video", src: url, page: url, open: "browser" };
  }
  return null;
}
