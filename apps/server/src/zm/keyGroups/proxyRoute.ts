/**
 * `/api/zm/key-groups/<group>/<rest>` forwards to `https://api.anthropic.com/<rest>` with the
 * group's next usable provider key. The route sits outside T3 session auth: only the group's
 * client key opens it, and only loopback callers may use it.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Digest is effectful; a synchronous hash keeps the comparison inline.
import * as NodeCrypto from "node:crypto";

import * as Mac from "effect/crypto/Mac";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import {
  HttpClient,
  HttpClientRequest,
  HttpMethod,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { requestUrl } from "../../requestUrl.ts";
import * as KeyGroups from "./KeyGroups.ts";
import { isCreditExhausted, isKeyFault } from "./pool.ts";

const KEY_GROUPS_ROUTE_PREFIX = "/api/zm/key-groups";
const UPSTREAM_ORIGIN = "https://api.anthropic.com";
const MAX_BODY_BYTES = 32 * 1024 * 1024;
const MAX_ERROR_BODY_BYTES = 64 * 1024;

const DROPPED_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "keep-alive",
  "upgrade",
  "te",
  "trailer",
  "transfer-encoding",
  "proxy-authorization",
  "proxy-connection",
  "cookie",
  "content-length",
  "accept-encoding",
  "x-forwarded-proto",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-api-key",
  "authorization",
]);

const DROPPED_RESPONSE_HEADERS = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-encoding",
  "content-length",
  "set-cookie",
]);

const errorResponse = (
  status: number,
  type: string,
  message: string,
  headers?: Record<string, string>,
) =>
  HttpServerResponse.jsonUnsafe({ type: "error", error: { type, message } }, { status, headers });

// Tailscale Serve, T3 Connect's tunnel and `--share` reach the server through a local proxy, so a
// remote caller's socket is loopback. These headers (and a non-loopback Host) betray the proxy.
const FORWARDING_HEADER =
  /^(x-forwarded-.+|forwarded|x-real-ip|x-original-forwarded-for|true-client-ip|via|cf-.+|tailscale-.+)$/;
const LOOPBACK_HOST = /^(localhost|127(\.\d{1,3}){3}|\[::1\])(:\d+)?$/i;

const isLoopback = (request: HttpServerRequest.HttpServerRequest) => {
  const address = (request.source as { readonly socket?: { readonly remoteAddress?: string } })
    .socket?.remoteAddress;
  const hostHeader = request.headers.host;
  return (
    address !== undefined &&
    (address === "::1" || /^(::ffff:)?127\./.test(address)) &&
    !Object.keys(request.headers).some((name) => FORWARDING_HEADER.test(name)) &&
    (hostHeader === undefined || LOOPBACK_HOST.test(hostHeader))
  );
};

const digest = (value: string) => NodeCrypto.createHash("sha256").update(value).digest();

const presentedKey = (request: HttpServerRequest.HttpServerRequest) => {
  const header = request.headers["x-api-key"];
  if (header) return header;
  const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.authorization ?? "");
  return bearer?.[1];
};

const readBody = Effect.fn("ZmKeyGroupsProxy.readBody")(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const seen = yield* Ref.make(0);
  const chunks = yield* request.stream.pipe(
    Stream.mapEffect((chunk) =>
      Ref.updateAndGet(seen, (size) => size + chunk.byteLength).pipe(
        Effect.flatMap((size) =>
          size > MAX_BODY_BYTES ? Effect.fail("too-large" as const) : Effect.succeed(chunk),
        ),
      ),
    ),
    Stream.runCollect,
  );
  return Buffer.concat(Array.from(chunks));
});

const forwardHeaders = (request: HttpServerRequest.HttpServerRequest, providerKey: string) => {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (DROPPED_REQUEST_HEADERS.has(name) || value === undefined) continue;
    headers[name] = value;
  }
  headers["x-api-key"] = providerKey;
  return headers;
};

const handle = Effect.fn("ZmKeyGroupsProxy.handle")(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (!isLoopback(request)) {
    return errorResponse(403, "permission_error", "The key group proxy only serves this machine.");
  }
  const url = requestUrl(request);
  const method = request.method;
  if (Option.isNone(url) || !HttpMethod.isHttpMethod(method)) {
    return errorResponse(400, "invalid_request_error", "Bad request.");
  }
  const tail = url.value.pathname.slice(KEY_GROUPS_ROUTE_PREFIX.length + 1);
  const slash = tail.indexOf("/");
  const group = slash < 0 ? tail : tail.slice(0, slash);
  const rest = slash < 0 ? "" : tail.slice(slash + 1);
  if (!KeyGroups.isGroupName(group)) {
    return errorResponse(401, "authentication_error", "Invalid key group client key.");
  }
  const groups = yield* KeyGroups.KeyGroups;

  const presented = presentedKey(request);
  const expected = yield* groups.clientKey(group);
  if (presented === undefined || !Mac.timingSafeEqual(digest(presented), digest(expected))) {
    return errorResponse(401, "authentication_error", "Invalid key group client key.");
  }

  const hasBody = method !== "GET" && method !== "HEAD";
  const body = hasBody ? yield* readBody(request) : undefined;
  const upstreamUrl = `${UPSTREAM_ORIGIN}/${rest}${url.value.search}`;
  const httpClient = HttpClient.withScope(yield* HttpClient.HttpClient);

  while (true) {
    const acquired = yield* groups.acquire(group);
    if (acquired._tag === "Unavailable") {
      return acquired.status === 429
        ? errorResponse(429, "rate_limit_error", "Every key in the group is cooling down.", {
            "retry-after": String(acquired.retryAfterSeconds ?? 60),
          })
        : errorResponse(503, "api_error", "No key in the group is available.");
    }
    const upstreamRequest = HttpClientRequest.make(method)(upstreamUrl).pipe(
      HttpClientRequest.setHeaders(forwardHeaders(request, Redacted.value(acquired.value))),
      body === undefined
        ? (self) => self
        : HttpClientRequest.bodyUint8Array(body, request.headers["content-type"]),
    );
    const response = yield* httpClient.execute(upstreamRequest);
    const report = (errorBody?: string) =>
      groups.report({
        group,
        keyId: acquired.keyId,
        status: response.status,
        retryAfter: response.headers["retry-after"],
        errorBody,
      });

    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(response.headers)) {
      if (!DROPPED_RESPONSE_HEADERS.has(name) && value !== undefined) headers[name] = value;
    }
    headers["cache-control"] = "no-store, no-transform";
    const contentType = headers["content-type"];
    const options = { status: response.status, headers, ...(contentType ? { contentType } : {}) };

    // A 400 is the key's problem only when the account is out of credit, which its body says.
    if (response.status === 400) {
      const text = yield* response.text;
      yield* report(text.slice(0, MAX_ERROR_BODY_BYTES));
      if (!isCreditExhausted(400, text)) return HttpServerResponse.text(text, options);
      continue;
    }
    yield* report();
    if (isKeyFault(response.status, false)) continue;
    return HttpServerResponse.stream(response.stream, options);
  }
});

const handler = handle().pipe(
  Effect.catch((error) =>
    Effect.succeed(
      error === "too-large"
        ? errorResponse(413, "request_too_large", "Request body is over 32 MB.")
        : typeof error === "object" && "_tag" in error && error._tag === "KeyGroupNotFoundError"
          ? errorResponse(401, "authentication_error", "Invalid key group client key.")
          : errorResponse(502, "api_error", "The key group proxy could not reach the provider."),
    ),
  ),
);

export const layer = HttpRouter.add("*", `${KEY_GROUPS_ROUTE_PREFIX}/*`, handler);
