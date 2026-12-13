/**
 * The check every link on a shared desk goes through (zm-7amz.5.16), at render time, and the same
 * check on a bare URL in shown text. zm's `orchapi.SharedLink` and `orchapi.SharedText` (zm source,
 * internal/orchapi/desklink.go, desktext.go) are the authority; change both together.
 * `deskUrl.test.ts` carries zm's cases and runs desklink_test.go when ZM_DESKLINK_TEST names it.
 */

const encoder = new TextEncoder();

/** Longest link a desk takes (the same bytes as `DESK_LIMITS.url`). */
const MAX_BYTES = 2048;

/** Names that only resolve on a private network or loop back; a dot-less name is one too. */
const PRIVATE_SUFFIXES = [
  "localhost",
  "local",
  "localdomain",
  "internal",
  "lan",
  "home",
  "home.arpa",
  "corp",
  "intranet",
  "private",
  "ts.net",
  // Public DNS names that answer with the IP written in them, so a private address in disguise.
  "nip.io",
  "sslip.io",
  "xip.io",
  "localtest.me",
  "lvh.me",
  "vcap.me",
  "traefik.me",
  "lacolhost.com",
  "xip.name",
  // Cluster and container names.
  "svc",
  "cluster",
  "consul",
  "docker",
  "beta.tailscale.net",
  "local.gd",
  "localhost.direct",
  "1u.ms",
  "mshome.net",
  "in-addr.arpa",
  "ip6.arpa",
] as const;

/**
 * A Worm share link keeps its read token in the fragment (`/s/<id>#<token>`, a 64-character hex
 * token the server hashes; the fragment never reaches a server). Without it the link opens
 * nothing, and the owners get the same link by report, so it is the one fragment that stays.
 * Matched by shape, not host: the server may be a team's own.
 */
const SHARE_PATH = /^\/s\/[0-9a-f-]{36}$/;
const SHARE_TOKEN = /^#[0-9a-f]{64}$/;

const isDenied = (host: string) =>
  !host.includes(".") ||
  PRIVATE_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));

/**
 * The link a shared desk may show, or null. https only, no login, no port, no IP literal and no
 * private or tailnet name; the query and the fragment are dropped (a Worm share link keeps its
 * token fragment). A trailing dot on the host is removed before the host is judged.
 */
export const sharedLink = (value: string | null | undefined): string | null => {
  if (value == null || encoder.encode(value).length > MAX_BYTES) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" || parsed.port !== "") return null;
    if (parsed.username !== "" || parsed.password !== "") return null;
    // The URL parser has already folded 0x7f.1, 2130706433, a full-width dot and a bracketed
    // address into one dotted or bracketed form, and lower-cased and punycoded the name.
    const host = parsed.hostname.replace(/\.+$/, "");
    if (host === "" || host.startsWith("[") || /^[\d.]+$/.test(host) || isDenied(host)) return null;
    // A name whose last label is a number is an address the parser could not fold; refuse it.
    if (/\.\d+$/.test(host)) return null;
    const keepToken = SHARE_PATH.test(parsed.pathname) && SHARE_TOKEN.test(parsed.hash);
    parsed.hostname = host;
    parsed.search = "";
    if (!keepToken) parsed.hash = "";
    const link = parsed.toString();
    // Percent-encoding can make a link longer than it came in.
    return encoder.encode(link).length > MAX_BYTES ? null : link;
  } catch {
    return null;
  }
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Stands where a private host was in shown text. */
export const PRIVATE_LINK_MARKER = "[private link]";

const IPV4_LABEL = /^([0-9]+|0x[0-9a-f]*)$/;
const HOST_SHAPE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/** A lower-case host, trailing dots removed, a shared desk may name: plain ASCII, not an IP. */
const publicHost = (host: string) => {
  if (!HOST_SHAPE.test(host) || isDenied(host)) return false;
  const labels = host.split(".");
  if (labels.some((label) => label.startsWith("-") || label.endsWith("-"))) return false;
  return !IPV4_LABEL.test(labels[labels.length - 1] ?? "");
};

const isInvisible = (code: number) => {
  if (code < 0x80)
    return (code < 0x20 && code !== 9 && code !== 10 && code !== 13) || code === 0x7f;
  return (
    /^[\p{Cf}\p{Variation_Selector}]$/u.test(String.fromCodePoint(code)) ||
    // The grapheme joiner and the filler characters (not Cf, yet they show nothing).
    code === 0x34f ||
    code === 0x115f ||
    code === 0x1160 ||
    code === 0x17b4 ||
    code === 0x17b5 ||
    code === 0x2800 ||
    code === 0x3164 ||
    code === 0xffa0 ||
    (code >= 0x80 && code <= 0x9f)
  );
};

/** Not dropped everywhere (a decomposed letter in a host must stay unjudgeable); skipped only where a scheme meets its colon and slashes. */
const isCombining = (code: number) => /^\p{M}$/u.test(String.fromCodePoint(code));

/** `text` without the characters that show nothing; `at` maps each unit of it back to `text`. */
const withoutInvisible = (text: string) => {
  const at: Array<number> = [];
  let kept = "";
  for (let index = 0; index < text.length;) {
    const code = text.codePointAt(index) ?? 0;
    const size = code > 0xffff ? 2 : 1;
    if (!isInvisible(code)) {
      kept += text.slice(index, index + size);
      for (let unit = 0; unit < size; unit++) at.push(index + unit);
    }
    index += size;
  }
  return { kept, at };
};

const DOTS = "。．｡․﹒";
const trimDots = (text: string) => text.replace(/[.:。．｡․﹒_]+$/, "");

/** What a browser makes of `host` (UTS 46, as the runtime's URL parser does it), or null if it refuses it. */
const browserHost = (host: string) => {
  try {
    return new URL(`https://${host}/`).hostname;
  } catch {
    return null;
  }
};

const foldCache = new Map<number, boolean>();
/** A non-ASCII character a browser folds into plain host characters (a circled letter, a full-width hyphen, a trademark sign). */
const foldsToHost = (code: number) => {
  if (code < 0x80) return false;
  const known = foldCache.get(code);
  if (known !== undefined) return known;
  const folded = browserHost(String.fromCodePoint(code));
  const result = folded !== null && /^[a-z0-9._-]+$/.test(folded) && !folded.startsWith("xn--");
  foldCache.set(code, result);
  return result;
};

const WORD_AFTER_HOST = /^[\p{White_Space}\p{Cc}\p{P}\p{S}]$/u;
/** Ends the stretch a URL's authority could occupy. */
const authorityStop = (code: number) => {
  const char = String.fromCodePoint(code);
  if ('/\\?#<>"`'.includes(char)) return true;
  if (code < 0x80) return code <= 0x20 || code === 0x7f;
  if (DOTS.includes(char)) return false;
  if (foldsToHost(code)) return false;
  return WORD_AFTER_HOST.test(char);
};

const hostRune = (code: number) =>
  code >= 0x80 || /^[a-zA-Z0-9.\-_:%]$/.test(String.fromCharCode(code));

const isCjk = (code: number) =>
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]$/u.test(
    String.fromCodePoint(code),
  );

/**
 * Whether the host run (or login and host) of a bare URL in text is one a desk may not name. The
 * run is folded as a browser folds it first; one that is not plain ASCII even then cannot be judged.
 */
const textHostDenied = (run: string) => {
  if (run === "" || /[@[\]%]/.test(run)) return true;
  let host = run;
  const colon = run.lastIndexOf(":");
  if (colon !== -1) {
    // The port is split off before folding (the URL parser rejects an odd one); its digits fold too.
    if (!/^:\d*$/.test(run.slice(colon).normalize("NFKC"))) return true;
    host = run.slice(0, colon);
  }
  if (/[^\x00-\x7f]/.test(host)) {
    const folded = browserHost(host);
    if (folded === null || folded.split(".").some((label) => label.startsWith("xn--"))) return true;
    host = folded;
  }
  host = host.toLowerCase().replace(/\.+$/, "");
  if (!host.includes("_")) return !publicHost(host);
  // An underscore is a host character to a browser, no reason to cut. A label is judged as
  // written (underscore read as a letter) and cut at its underscore (10.0.0.5_x reads as 10.0.0.5).
  const cut = host
    .split(".")
    .map((label) => {
      const at = label.indexOf("_");
      return at === -1 ? label : at === 0 ? "a" : label.slice(0, at);
    })
    .join(".");
  return !publicHost(host.replaceAll("_", "a")) || !publicHost(cut);
};

/**
 * Where the host (or login and host) of a URL starting at `from` ends: for a login, the whole
 * authority less the sentence's own marks; else the host run (a port, an IPv6 literal, a marker
 * already put there).
 */
const hostEnd = (text: string, from: number) => {
  let end = from;
  while (end < text.length) {
    if (text.startsWith(PRIVATE_LINK_MARKER, end)) {
      end += PRIVATE_LINK_MARKER.length;
      continue;
    }
    const code = text.codePointAt(end) ?? 0;
    if (authorityStop(code)) break;
    end += code > 0xffff ? 2 : 1;
  }
  const authority = text.slice(from, end);
  if (authority.includes("@")) {
    if (authority.endsWith(PRIVATE_LINK_MARKER)) return end;
    return from + authority.replace(/[.,;:!?)\]}'*_~]+$/, "").length;
  }
  let at = from;
  while (at < end) {
    if (text.startsWith(PRIVATE_LINK_MARKER, at)) {
      at += PRIVATE_LINK_MARKER.length;
      continue;
    }
    const code = text.codePointAt(at) ?? 0;
    if (code === 0x5b && at === from) {
      const close = text.slice(at, end).indexOf("]");
      if (close < 0) break;
      at += close + 1;
      continue;
    }
    if (!hostRune(code)) break;
    // A public host followed by CJK text with no space: the text is not part of the host.
    if (isCjk(code) && at > from && !textHostDenied(trimDots(text.slice(from, at)))) break;
    at += code > 0xffff ? 2 : 1;
  }
  return from + trimDots(text.slice(from, at)).length;
};

const isSchemeChar = (char: string | undefined) =>
  char !== undefined && /^[a-zA-Z0-9+\-.]$/.test(char);
const isHttp = (before: string) => /https?$/i.test(before);

/** Schemes that can follow a host with nothing between (https://10.0.0.5https://x.com). */
const GLUED_SCHEMES = [
  "https",
  "http",
  "wss",
  "ws",
  "ftps",
  "ftp",
  "sftp",
  "ssh",
  "git",
  "tcp",
  "udp",
  "file",
  "ldaps",
  "ldap",
  "smb",
  "vnc",
  "rdp",
  "redis",
  "mysql",
  "postgres",
  "postgresql",
  "mongodb",
  "amqp",
  "mqtt",
  "nats",
  "telnet",
  "rtsp",
  "irc",
] as const;

/**
 * `to`, moved back over a scheme glued to the host before it when `://` follows, or the text ends
 * or breaks after the colon: the run 10.0.0.5https: is the host 10.0.0.5 and the start of the next
 * URL, which is judged on its own. A scheme after a dot is host (example.ws:/x), not a scheme.
 */
const beforeGluedScheme = (text: string, from: number, to: number) => {
  if (text[to] !== ":") return to;
  const rest = text.slice(to + 1);
  if (rest !== "" && !rest.startsWith("//") && !rest.startsWith("\\\\") && !/^\s/u.test(rest))
    return to;
  let best = to;
  for (const scheme of GLUED_SCHEMES) {
    const at = to - scheme.length;
    if (
      at > from &&
      text[at - 1] !== "." &&
      text.slice(at, to).toLowerCase() === scheme &&
      at < best
    )
      best = at;
  }
  return best;
};

/** The [from, to) ranges of `text` whose hosts a shared desk may not name. */
const hostCuts = (text: string) => {
  const cuts: Array<readonly [number, number]> = [];
  let done = 0;
  for (let index = 1; index + 1 < text.length; index++) {
    if (text[index] !== ":") continue;
    // Combining marks between the scheme and its colon, and among the slashes, count as nothing.
    let schemeEnd = index;
    while (schemeEnd > 0) {
      const code = text.codePointAt(schemeEnd - 1) ?? 0;
      const size = code >= 0xdc00 && code <= 0xdfff && schemeEnd >= 2 ? 2 : 1;
      const point = size === 2 ? (text.codePointAt(schemeEnd - 2) ?? 0) : code;
      if (!isCombining(point)) break;
      schemeEnd -= size;
    }
    if (schemeEnd === 0 || !isSchemeChar(text[schemeEnd - 1])) continue;
    let next = index + 1;
    let slashes = 0;
    while (next < text.length) {
      if (text[next] === "/" || text[next] === "\\") {
        next++;
        slashes++;
        continue;
      }
      const code = text.codePointAt(next) ?? 0;
      if (!isCombining(code)) break;
      next += code > 0xffff ? 2 : 1;
    }
    if (next >= text.length) continue;
    // http(s):host and http(s):/host only count with a dotted host (browsers take those too).
    if (slashes < 2 && !isHttp(text.slice(0, schemeEnd))) continue;
    const to = beforeGluedScheme(text, next, hostEnd(text, next));
    if (slashes < 2 && !text.slice(next, to).includes(".")) continue;
    const run = text.slice(next, to);
    if (next < done || to <= next || run === PRIVATE_LINK_MARKER || !textHostDenied(run)) continue;
    cuts.push([next, to]);
    done = to;
  }
  return cuts;
};

/**
 * `text` with the host of every bare URL a shared desk may not name replaced by
 * `[private link]`: a private, tailnet, loopback or IP-literal host, a name that is not plain
 * ASCII, a login. The scheme, path, query and the prose around it stay; a public URL is left whole.
 * zm's `orchapi.SharedText`; idempotent.
 */
export const sharedText = (text: string) => {
  const { kept, at } = withoutInvisible(text);
  const cuts = hostCuts(kept);
  if (cuts.length === 0) return text;
  let out = "";
  let done = 0;
  for (const [from, to] of cuts) {
    const start = at[from] ?? from;
    const stop = (at[to - 1] ?? to - 1) + 1;
    out += text.slice(done, start) + PRIVATE_LINK_MARKER;
    done = stop;
  }
  return out + text.slice(done);
};

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  colon: ":",
  sol: "/",
  bsol: "\\",
  period: ".",
  NewLine: "",
  Tab: "",
  quot: '"',
  apos: "'",
  commat: "@",
  lsqb: "[",
  rsqb: "]",
  lpar: "(",
  rpar: ")",
};
const decodeEntities = (text: string) => {
  let current = text;
  // A renderer may decode once more than the source shows (`&amp;#58;`), so go until stable.
  for (let round = 0; round < 4; round++) {
    const next = current.replace(
      /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|(\w+));/g,
      (whole, dec?: string, hex?: string, name?: string) => {
        const code = dec !== undefined ? Number(dec) : hex !== undefined ? parseInt(hex, 16) : -1;
        if (code >= 0) return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
        return ENTITIES[name ?? ""] ?? whole;
      },
    );
    if (next === current) break;
    current = next;
  }
  return current;
};

/**
 * What a reader may see of a line once marks, escapes, HTML, entities and link syntax are gone.
 * `hard` also removes whole HTML comments, instructions and quoted attributes, and any `](…)`,
 * even where a renderer would keep it as text; `html` keeps link syntax. A reading that
 * over-removes only finds more.
 */
const HTML_RUN = /<(?![a-zA-Z][a-zA-Z0-9+.-]*:[^\s<>]*>)[/!?a-zA-Z][^<>]*>/g;
const HARD_HTML_RUN =
  /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<(?![a-zA-Z][a-zA-Z0-9+.-]*:[^\s<>]*>)[/!a-zA-Z](?:"[^"]*"|'[^']*'|[^>"'])*>/g;
const LINK_SYNTAX = /\]\([^)\n]*\)|\]\[[^\]\n]*\]/g;
const HARD_LINK_SYNTAX = /\]\([^\n]*?\)|\]\[[^\n]*?\]/g;
type Reading = "soft" | "hard" | "html";
const READINGS: ReadonlyArray<Reading> = ["soft", "hard", "html"];
const readAs = (line: string, how: Reading) =>
  line
    .split(PRIVATE_LINK_MARKER)
    .map((part) => {
      const plain = decodeEntities(part)
        .replace(how === "soft" ? /\\([!-/:-@[-`{-~])/g : /\\(.)/g, "$1")
        .replace(/[*`~]/g, "")
        .replace(how === "soft" ? HTML_RUN : HARD_HTML_RUN, "");
      if (how === "html") return plain;
      return plain
        .replace(how === "hard" ? HARD_LINK_SYNTAX : LINK_SYNTAX, "")
        .replace(/[[\]]/g, "");
    })
    .join(PRIVATE_LINK_MARKER);

/** A renderer's own autolinks need no scheme: `www.host` and `name@host` are shown as links. */
const WWW_HOST = /\bwww\.[a-z0-9-]+(?:\.[a-z0-9-]+)*/gi;
const EMAIL = /[a-z0-9._%+-]{1,64}@([a-z0-9-]+(?:\.[a-z0-9-]+)*)/gi;
const sharedMarkdownText = (text: string) =>
  sharedText(text)
    .replace(WWW_HOST, (found) =>
      textHostDenied(found.toLowerCase()) ? PRIVATE_LINK_MARKER : found,
    )
    .replace(EMAIL, (found, host: string) =>
      textHostDenied(host.toLowerCase()) ? PRIVATE_LINK_MARKER : found,
    );

/** One line with its private hosts cut in place; if one is still found as a reader may see it, the line becomes those words. */
const shownMarkdownLine = (line: string) => {
  let current = sharedMarkdownText(line);
  for (let round = 0; round < 3; round++) {
    let changed = false;
    for (const how of READINGS) {
      const words = readAs(current, how);
      const cut = sharedMarkdownText(words);
      if (cut !== words) {
        current = cut;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return current;
};

/**
 * Markdown with every private bare URL's host replaced, a line at a time (zm's `shownMarkdown`).
 * It is not parsed, so no renderer quirk hides a URL. A line whose private URL a plain cut
 * catches keeps its formatting; one that only shows once marks, HTML or link syntax are gone loses it.
 */
const shownMarkdown = (markdown: string) =>
  markdown
    .split(/(\r\n|\r|\n)/)
    .map((line, index) => (index % 2 === 1 ? line : shownMarkdownLine(line)))
    .join("");

/** A short stable id for a link as its publisher wrote it, taken before the query is dropped. */
export const itemKeyOf = (original: string) => {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < original.length; index++) {
    const code = original.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
};

const dropsQuery = (original: string, link: string) => {
  try {
    const { search, hash } = new URL(original);
    return search !== "" || (hash !== "" && !link.includes("#"));
  } catch {
    return false;
  }
};

const cleanTexts = (value: unknown, path: string): unknown => {
  if (typeof value === "string") {
    return path.endsWith("/markdown") ? shownMarkdown(value) : sharedText(value);
  }
  if (Array.isArray(value)) {
    return value.map((entry, index) => cleanTexts(entry, `${path}/${index}`));
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([name, entry]) => [
        name,
        // A `url` is a link, judged as one below.
        name === "url" ? entry : cleanTexts(entry, `${path}/${name}`),
      ]),
    );
  }
  return value;
};

/**
 * A feed patch with every item link checked and the host of every private bare URL in its text
 * replaced by `[private link]` (text is never refused). A failing item link is left out and named
 * in `refused`. An item whose link loses a query gets a `key` from the link as written.
 */
export const sharedBlocks = (blocks: Readonly<Record<string, unknown>>) => {
  const refused: Array<string> = [];
  const out: Record<string, unknown> = {};
  for (const [key, source] of Object.entries(blocks)) {
    const block = cleanTexts(source, `/${key}`);
    if (!isRecord(block) || block["type"] !== "items" || !Array.isArray(block["items"])) {
      out[key] = block;
      continue;
    }
    const items = (block["items"] as ReadonlyArray<unknown>).flatMap((item, index) => {
      if (!isRecord(item)) return [item];
      const original = typeof item["url"] === "string" ? item["url"] : null;
      const link = original === null ? null : sharedLink(original);
      if (original === null || link === null) {
        refused.push(`/${key}/items/${index}/url`);
        return [];
      }
      const own = item["key"] == null && dropsQuery(original, link);
      return [{ ...item, url: link, ...(own ? { key: itemKeyOf(original) } : {}) }];
    });
    if (items.length > 0) out[key] = { ...block, items };
  }
  return { blocks: out, refused };
};
