// The Z3 email worker (zm-eakh.16.3): a Cloudflare Email Worker that posts each message Email
// Routing gives it to a Z3 automation's webhook URL, signed for the `email` preset
// (`x-z3-signature-256: sha256=<hex HMAC of the body>`). Deploy: packages/zm-client/email-worker.
// No dependencies: it reads the plain text part itself, which is all an agent's prompt needs.

/** The parts of Cloudflare's ForwardableEmailMessage this worker uses. */
export interface EmailMessage {
  readonly from: string;
  readonly to: string;
  readonly headers: { get(name: string): string | null };
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
  forward(rcptTo: string, headers?: unknown): Promise<unknown>;
}

export interface EmailWorkerEnv {
  /** The automation's webhook URL. */
  readonly Z3_HOOK_URL: string;
  /** The automation's signing secret (a Worker secret). */
  readonly Z3_HOOK_SECRET: string;
  /** Optional: also forward every message here, so nothing is lost if Z3 is down. */
  readonly FORWARD_TO?: string;
}

export interface EmailPost {
  /** Envelope sender, the address Email Routing checked. */
  readonly from: string;
  readonly to: string;
  /** The From header as written, display name included. */
  readonly fromHeader: string | null;
  readonly subject: string;
  readonly date: string | null;
  readonly messageId: string;
  readonly inReplyTo: string | null;
  /** The conversation's first message id: the `email` preset's session key. */
  readonly thread: string;
  readonly text: string;
  readonly truncated: boolean;
}

/** Keeps the post well under the webhook's body and prompt limits. */
export const MAX_TEXT_CHARS = 24_000;
const MAX_RAW_BYTES = 1024 * 1024;

const ids = (value: string | null): string[] =>
  [...(value ?? "").matchAll(/<([^<>\s]+)>/g)].map((match) => match[1]!);

const decodeBytes = (bytes: Uint8Array, charset: string | undefined): string => {
  try {
    return new TextDecoder(charset ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
};

const base64Bytes = (text: string): Uint8Array => {
  const core = text.replace(/[^A-Za-z0-9+/]/g, "");
  // Re-pad what line breaks and stray padding left; a lone trailing char holds no whole byte.
  const whole = core.length % 4 === 1 ? core.slice(0, -1) : core;
  const padded = whole + "=".repeat((4 - (whole.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
};

/** The raw message is held one char per byte, so a part decodes with its own charset. */
const binaryBytes = (text: string): Uint8Array =>
  Uint8Array.from(text, (char) => char.charCodeAt(0) & 0xff);

const bytesBinary = (bytes: Uint8Array): string => {
  let text = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return text;
};

const quotedPrintableBytes = (text: string, underscoreSpace: boolean): Uint8Array => {
  const source = text.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    const hex = source.slice(index + 1, index + 3);
    if (char === "=" && /^[0-9A-Fa-f]{2}$/.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      index += 2;
    } else if (char === "_" && underscoreSpace) bytes.push(0x20);
    else bytes.push(char.charCodeAt(0) & 0xff);
  }
  return Uint8Array.from(bytes);
};

/** RFC 2047 encoded words, as in `Subject: =?UTF-8?B?...?=`. */
export const decodeHeaderWords = (value: string): string =>
  value
    .replace(/\?=\s+=\?/g, "?==?")
    .replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_match, charset: string, kind, data: string) =>
      decodeBytes(
        kind.toUpperCase() === "B" ? base64Bytes(data) : quotedPrintableBytes(data, true),
        charset,
      ),
    );

interface Part {
  readonly headers: Map<string, string>;
  readonly body: string;
}

const splitPart = (raw: string): Part => {
  const match = /\r?\n\r?\n/.exec(raw);
  const head = match === null ? raw : raw.slice(0, match.index);
  const body = match === null ? "" : raw.slice(match.index + match[0].length);
  const headers = new Map<string, string>();
  for (const line of head.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon > 0)
      headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  return { headers, body };
};

const param = (header: string | undefined, name: string): string | undefined => {
  const match = new RegExp(`(?:^|;)\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]*))`, "i").exec(
    header ?? "",
  );
  return match?.[1] ?? match?.[2];
};

const decodePart = (part: Part): string => {
  const contentType = part.headers.get("content-type");
  const charset = param(contentType, "charset");
  const encoding = (part.headers.get("content-transfer-encoding") ?? "").toLowerCase();
  if (encoding === "base64") return decodeBytes(base64Bytes(part.body), charset);
  if (encoding === "quoted-printable")
    return decodeBytes(quotedPrintableBytes(part.body, false), charset);
  return decodeBytes(binaryBytes(part.body), charset);
};

const htmlText = (html: string): string =>
  html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n");

/** The message's readable text: its first text/plain part, else its first HTML part as text. */
export const messageText = (raw: string): string => {
  const found: { plain?: string; html?: string } = {};
  const walk = (part: Part, depth: number) => {
    const contentType = (part.headers.get("content-type") ?? "text/plain").toLowerCase();
    if (contentType.startsWith("multipart/") && depth < 8) {
      const boundary = param(part.headers.get("content-type"), "boundary");
      if (boundary === undefined) return;
      const pieces = part.body.split(`--${boundary}`);
      // Before the first boundary is the preamble; from the closing `--boundary--` on is the epilogue.
      for (const piece of pieces.slice(1)) {
        if (piece.startsWith("--")) break;
        walk(splitPart(piece.replace(/^\r?\n/, "")), depth + 1);
      }
      return;
    }
    if ((part.headers.get("content-disposition") ?? "").toLowerCase().startsWith("attachment"))
      return;
    if (contentType.startsWith("text/plain")) found.plain ??= decodePart(part);
    else if (contentType.startsWith("text/html")) found.html ??= htmlText(decodePart(part));
  };
  walk(splitPart(raw), 0);
  return (found.plain ?? found.html ?? "").replace(/\r\n/g, "\n").trim();
};

/** `raw` is the message as a byte string (one char per byte). */
export const emailPost = (
  message: Pick<EmailMessage, "from" | "to" | "headers">,
  raw: string,
): EmailPost => {
  const header = (name: string) => message.headers.get(name);
  const messageId = ids(header("message-id"))[0] ?? `${message.from}:${header("date") ?? ""}`;
  const inReplyTo = ids(header("in-reply-to"))[0] ?? null;
  const text = messageText(raw);
  return {
    from: message.from,
    to: message.to,
    fromHeader: header("from") === null ? null : decodeHeaderWords(header("from")!),
    subject: decodeHeaderWords(header("subject") ?? ""),
    date: header("date"),
    messageId,
    inReplyTo,
    thread: ids(header("references"))[0] ?? inReplyTo ?? messageId,
    text: text.slice(0, MAX_TEXT_CHARS),
    truncated: text.length > MAX_TEXT_CHARS,
  };
};

const sign = async (secret: string, body: string): Promise<string> => {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const tag = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body)));
  return `sha256=${Array.from(tag, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
};

const readRaw = async (stream: ReadableStream<Uint8Array>): Promise<string> => {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < MAX_RAW_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  await reader.cancel().catch(() => undefined);
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytesBinary(bytes.subarray(0, MAX_RAW_BYTES));
};

export const handleEmail = async (
  message: EmailMessage,
  env: EmailWorkerEnv,
  fetcher: typeof fetch = fetch,
): Promise<void> => {
  if (env.FORWARD_TO) await message.forward(env.FORWARD_TO);
  const body = JSON.stringify(emailPost(message, await readRaw(message.raw)));
  const response = await fetcher(env.Z3_HOOK_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-z3-signature-256": await sign(env.Z3_HOOK_SECRET, body),
    },
    body,
  });
  // Throwing marks the delivery failed in Cloudflare's logs; FORWARD_TO keeps a copy regardless.
  if (!response.ok) throw new Error(`Mezze answered ${response.status} for ${message.to}`);
};

/** @public Cloudflare runs the worker from its default export. */
export default {
  email: (message: EmailMessage, env: EmailWorkerEnv) => handleEmail(message, env),
};
