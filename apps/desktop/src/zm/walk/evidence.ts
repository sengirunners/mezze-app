// Turns the walk tab's CDP messages into worm's actions.jsonl events (src/timeline.mjs reads them).

export interface WalkEvent {
  readonly t: number;
  readonly ev: string;
  readonly [key: string]: unknown;
}

export type PageCommand =
  | { readonly cmd: "note" }
  | { readonly cmd: "chapter" }
  | {
      readonly cmd: "pin";
      readonly el: Record<string, unknown>;
      readonly box: { x: number; y: number; w: number; h: number };
      readonly vw: number;
      readonly url: string;
    };

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const REQUEST_SECRET = /pass|token|secret|otp|code|key|auth|cookie|session/i;
// A response's "code" is its error code, which the agent needs.
const RESPONSE_SECRET = /pass|token|secret|otp|key|auth|cookie|session/i;
const BODY_LIMIT = 2000;
const TEXT_LIMIT = 4000;
const URL_LIMIT = 400;

export function redactBody(body: unknown, secret: RegExp): string | undefined {
  if (typeof body !== "string" || body === "") return undefined;
  let text: string;
  try {
    const walk = (value: unknown, key?: string): unknown => {
      if (key !== undefined && secret.test(key)) return "[redacted]";
      if (Array.isArray(value)) return value.map((item) => walk(item));
      if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, k)]));
      }
      return typeof value === "string" ? value.replace(EMAIL, "[email]") : value;
    };
    text = JSON.stringify(walk(JSON.parse(body)));
  } catch {
    text = body
      .replace(EMAIL, "[email]")
      .replace(new RegExp(`((?:${secret.source})[\\w-]*=)[^&\\s]*`, "gi"), "$1[redacted]");
  }
  return text.length > BODY_LIMIT ? `${text.slice(0, BODY_LIMIT)}…` : text;
}

const isRead = (method: string) => method === "GET" || method === "HEAD" || method === "OPTIONS";
const recordable = (url: string) => /^https?:/i.test(url);

interface PendingRequest {
  readonly method: string;
  readonly url: string;
  readonly startedAt: number;
  readonly postData: string | undefined;
  status?: number;
  respondedAt?: number;
  textual?: boolean;
}

export interface FinishedRequest {
  readonly request: PendingRequest;
  /** Fetch the response body before writing: a failure worth explaining. */
  readonly wantsBody: boolean;
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

const remoteText = (arg: unknown): string => {
  const o = obj(arg);
  if (o.value !== undefined) return typeof o.value === "string" ? o.value : JSON.stringify(o.value);
  return str(o.unserializableValue) || str(o.description) || str(o.type);
};

export function makeEvidence(startMs: number, now: () => number = Date.now) {
  const requests = new Map<string, PendingRequest>();
  let mainFrameId: string | null = null;

  const requestEvent = (
    request: PendingRequest,
    at: number,
    responseBody?: string,
    failure?: string,
  ): WalkEvent | null => {
    const status = request.status ?? 0;
    const read = isRead(request.method);
    const failed = status >= 400 || (status === 0 && failure !== undefined);
    if (read && !failed) return null;
    if (status === 0 && failure !== undefined && read && /ABORTED|canceled/i.test(failure)) {
      return null;
    }
    const bodies = failed
      ? {
          ...(read ? {} : { reqBody: redactBody(request.postData, REQUEST_SECRET) }),
          ...(responseBody !== undefined
            ? { resBody: redactBody(responseBody, RESPONSE_SECRET) }
            : {}),
        }
      : {};
    const ms =
      request.respondedAt !== undefined ? Math.round(request.respondedAt - request.startedAt) : 0;
    return {
      t: request.respondedAt ?? at,
      ev: read ? "http" : "write",
      status,
      method: request.method,
      url: request.url.slice(0, URL_LIMIT),
      ...(ms > 0 && !read ? { ms } : {}),
      ...(failure !== undefined && status === 0 ? { failure: failure.slice(0, 200) } : {}),
      ...bodies,
    };
  };

  return {
    setMainFrame(id: string) {
      mainFrameId = id;
    },

    /** Events to write now. Network completions go through `finished`/`failed`. */
    handle(method: string, params: Record<string, unknown>): WalkEvent[] {
      const at = now();
      switch (method) {
        case "Runtime.consoleAPICalled": {
          const type = str(params.type);
          const level = type === "error" || type === "assert" ? "error" : type;
          if (level !== "error" && level !== "warning") return [];
          // Enabling Runtime replays messages logged before the walk.
          if ((num(params.timestamp) ?? at) < startMs) return [];
          const args = Array.isArray(params.args) ? params.args : [];
          const text = args.map(remoteText).join(" ").slice(0, TEXT_LIMIT);
          return text ? [{ t: at, ev: "console", level, text }] : [];
        }
        case "Runtime.exceptionThrown": {
          if ((num(params.timestamp) ?? at) < startMs) return [];
          const details = obj(params.exceptionDetails);
          const text = (str(obj(details.exception).description) || str(details.text)).slice(
            0,
            TEXT_LIMIT,
          );
          return text ? [{ t: at, ev: "pageerror", text }] : [];
        }
        case "Page.frameNavigated": {
          const frame = obj(params.frame);
          if (frame.parentId !== undefined) return [];
          mainFrameId = str(frame.id) || mainFrameId;
          const url = str(frame.url);
          return recordable(url) ? [{ t: at, ev: "nav", url: url.slice(0, URL_LIMIT) }] : [];
        }
        case "Page.navigatedWithinDocument": {
          if (mainFrameId !== null && str(params.frameId) !== mainFrameId) return [];
          const url = str(params.url);
          return recordable(url) ? [{ t: at, ev: "nav", url: url.slice(0, URL_LIMIT) }] : [];
        }
        case "Network.requestWillBeSent": {
          const request = obj(params.request);
          const url = str(request.url);
          if (!recordable(url)) return [];
          const id = str(params.requestId);
          // A redirect reuses the id; the last hop is the request.
          requests.set(id, {
            method: str(request.method) || "GET",
            url,
            startedAt: at,
            postData: typeof request.postData === "string" ? request.postData : undefined,
          });
          return [];
        }
        case "Network.responseReceived": {
          const pending = requests.get(str(params.requestId));
          if (!pending) return [];
          const response = obj(params.response);
          pending.status = num(response.status) ?? 0;
          pending.respondedAt = at;
          pending.textual = /json|text|xml|javascript|html/i.test(str(response.mimeType));
          return [];
        }
        default:
          return [];
      }
    },

    finished(requestId: string): FinishedRequest | null {
      const request = requests.get(requestId);
      if (!request) return null;
      requests.delete(requestId);
      const status = request.status ?? 0;
      if (isRead(request.method) && status < 400) return null;
      return { request, wantsBody: status >= 400 && request.textual === true };
    },

    finishedEvent(finished: FinishedRequest, responseBody?: string): WalkEvent | null {
      return requestEvent(finished.request, now(), responseBody);
    },

    failed(requestId: string, errorText: string): WalkEvent | null {
      const request = requests.get(requestId);
      if (!request) return null;
      requests.delete(requestId);
      return request.status !== undefined
        ? requestEvent(request, now())
        : requestEvent(request, now(), undefined, errorText || "failed");
    },
  };
}

const PAGE_EVENTS = new Set(["click", "rightclick", "change", "dragstart", "drop", "env"]);

/** A message from the page script: an event to log, a command, or nothing. */
export function pageMessage(
  payload: string,
  at: number,
): { event: WalkEvent } | { command: PageCommand } | null {
  if (payload.length > 20_000) return null;
  let message: Record<string, unknown>;
  try {
    message = obj(JSON.parse(payload));
  } catch {
    return null;
  }
  if (message.cmd === "note" || message.cmd === "chapter") return { command: { cmd: message.cmd } };
  if (message.cmd === "pin") {
    const box = obj(message.box);
    const n = (v: unknown) => Math.max(0, Math.round(num(v) ?? 0));
    return {
      command: {
        cmd: "pin",
        el: obj(message.el),
        box: { x: n(box.x), y: n(box.y), w: n(box.w), h: n(box.h) },
        vw: Math.max(1, n(message.vw)),
        url: str(message.url).slice(0, URL_LIMIT),
      },
    };
  }
  const ev = str(message.ev);
  if (!PAGE_EVENTS.has(ev)) return null;
  const { t: _ignored, ...rest } = message;
  return { event: { ...rest, t: at, ev } };
}
