/**
 * Work item images (zm-kqss) and HTML mockups for web and mobile. zm keeps the bytes at the
 * project's authority; `zm.issueAttachmentUrls` signs a short-lived URL per attachment with T3's
 * asset key, and this route reads the bytes through the zm CLI. Like `/api/assets`, the URL is the
 * credential, so an `<img>` or frame on any client and connection mode loads it without a session.
 */
import { readIssueAttachment } from "@t3tools/zm-client/attachments";
import {
  ZmAttachmentType,
  ZmError,
  type ZmIssueAttachmentUrlsInput,
} from "@t3tools/zm-client/schema";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { AssetSigner } from "../../assets/AssetSigner.ts";
import { base64UrlDecodeUtf8, base64UrlEncode } from "../../auth/utils.ts";
import { requestUrl } from "../../requestUrl.ts";

export const ISSUE_ATTACHMENT_ROUTE_PREFIX = "/api/zm/issue-attachments";
const URL_TTL_MS = 60 * 60 * 1000;

const Claims = Schema.Struct({
  kind: Schema.Literal("zm-issue-attachment"),
  item: Schema.String,
  attachment: Schema.String,
  /** Absent on links signed before HTML: an image. */
  type: Schema.optionalKey(ZmAttachmentType),
  expiresAt: Schema.Number,
});
const encodeClaims = Schema.encodeSync(Schema.fromJsonString(Claims));
const decodeClaims = Schema.decodeUnknownOption(Schema.fromJsonString(Claims));

export const signIssueAttachmentUrls = Effect.fn("zm.issueAttachments.sign")(function* (
  input: ZmIssueAttachmentUrlsInput,
) {
  const signer = yield* AssetSigner;
  const expiresAt = (yield* Clock.currentTimeMillis) + URL_TTL_MS;
  return yield* Effect.forEach(input.attachments, (entry) => {
    const { id, type } = typeof entry === "string" ? { id: entry, type: undefined } : entry;
    const payload = base64UrlEncode(
      encodeClaims({
        kind: "zm-issue-attachment",
        item: input.id,
        attachment: id,
        ...(type ? { type } : {}),
        expiresAt,
      }),
    );
    return signer.sign(payload).pipe(
      Effect.map((signature) => ({
        id,
        url: `${ISSUE_ATTACHMENT_ROUTE_PREFIX}/${payload}.${signature}`,
      })),
    );
  }).pipe(
    Effect.mapError(
      () =>
        // oxlint-disable-next-line t3code/require-error-cause -- ZmError goes to clients, and the cause would quote zm's raw output.
        new ZmError({
          reason: "command_failed",
          message: "Mezze could not sign attachment links.",
        }),
    ),
  );
});

const verify = Effect.fn("zm.issueAttachments.verify")(function* (token: string) {
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return Option.none();
  const signer = yield* AssetSigner;
  const valid = yield* signer.verify(payload, signature).pipe(Effect.orElseSucceed(() => false));
  if (!valid) return Option.none();
  const claims = Option.flatMap(Option.liftThrowable(base64UrlDecodeUtf8)(payload), decodeClaims);
  const now = yield* Clock.currentTimeMillis;
  return Option.filter(claims, (entry) => entry.expiresAt > now);
});

const NO_STORE = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };

const IMAGE_CSP = "default-src 'none'; sandbox";
// The URL is on Z3's origin: `sandbox` without allow-same-origin gives the page an opaque origin,
// framed or opened in a tab, and default-src 'none' keeps it off the network.
export const HTML_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data:";

export const layer = HttpRouter.add(
  "GET",
  `${ISSUE_ATTACHMENT_ROUTE_PREFIX}/*`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = requestUrl(request);
    if (Option.isNone(url)) return HttpServerResponse.empty({ status: 400, headers: NO_STORE });
    const token = url.value.pathname.slice(`${ISSUE_ATTACHMENT_ROUTE_PREFIX}/`.length);
    const claims = yield* verify(token);
    if (Option.isNone(claims)) return HttpServerResponse.empty({ status: 404, headers: NO_STORE });
    const html = claims.value.type === "text/html";
    return yield* readIssueAttachment(
      claims.value.item,
      claims.value.attachment,
      html ? "html" : "image",
    ).pipe(
      Effect.map((attachment) =>
        HttpServerResponse.uint8Array(attachment.bytes, {
          contentType: html ? "text/html; charset=utf-8" : attachment.type,
          headers: {
            "cache-control": "private, max-age=3600",
            "x-content-type-options": "nosniff",
            "content-security-policy": html ? HTML_CSP : IMAGE_CSP,
            "content-disposition": "inline",
            ...(html ? { "referrer-policy": "no-referrer" } : {}),
          },
        }),
      ),
      Effect.tapError((error) =>
        Effect.logWarning("Could not read a work item attachment from zm.", {
          item: claims.value.item,
          reason: error.reason,
          message: error.message,
        }),
      ),
      Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 502, headers: NO_STORE })),
    );
  }),
);
