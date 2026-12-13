import * as Schema from "effect/Schema";

import {
  ZmAttachmentType,
  type BdComment,
  type BdIssueRecord,
  type ZmAsk,
  type ZmIssueAttachment,
  type ZmIssueAttachmentUrlsInput,
} from "./schema.ts";

export type ZmShownAttachment = ZmIssueAttachment & { readonly type: ZmAttachmentType };

const isShownType = Schema.is(ZmAttachmentType);
const OWNER_DECISION = /^OWNER DECISION\b/;

/** The most links one `zm.issueAttachmentUrls` call signs. */
const MAX_SIGNED = 10;

/** The attachments Z3 shows (images and HTML mockups): known types, not yet expired, at most 10. */
export function briefAttachments(
  holder: { readonly attachments?: ReadonlyArray<ZmIssueAttachment> | null | undefined },
  nowMillis: number,
): ReadonlyArray<ZmShownAttachment> {
  return (holder.attachments ?? [])
    .filter((attachment): attachment is ZmShownAttachment => {
      if (!isShownType(attachment.type)) return false;
      const expires = attachment.expires === undefined ? NaN : Date.parse(attachment.expires);
      return Number.isNaN(expires) || expires > nowMillis;
    })
    .slice(0, MAX_SIGNED);
}

/** What a client shows in its media viewer; links in bodies may add video. */
export interface ZmMediaItem {
  readonly kind: "image" | "html" | "video";
  readonly src: string;
  readonly name: string;
  /** Stable across re-signed links, so a client caches the bytes once. */
  readonly cacheKey?: string;
}

/**
 * Images sign as bare ids, which every Z3 server accepts; a page's type goes into its link so the
 * route serves it as HTML. They are separate requests, so a server that predates pages refuses
 * only the pages.
 */
export function attachmentUrlsInputs(
  id: string,
  attachments: ReadonlyArray<ZmShownAttachment>,
): {
  readonly images: ZmIssueAttachmentUrlsInput | null;
  readonly pages: ZmIssueAttachmentUrlsInput | null;
} {
  const shown = attachments.slice(0, MAX_SIGNED);
  const images = shown.flatMap((entry) => (entry.type === "text/html" ? [] : [entry.id]));
  const pages = shown.flatMap((entry) =>
    entry.type === "text/html" ? [{ id: entry.id, type: entry.type }] : [],
  );
  return {
    images: images.length > 0 ? { id, attachments: images } : null,
    pages: pages.length > 0 ? { id, attachments: pages } : null,
  };
}

/** Signed links as viewer items, in the attachments' order; `resolve` makes a link absolute. */
export function attachmentMedia(
  attachments: ReadonlyArray<ZmShownAttachment>,
  links: ReadonlyArray<{ readonly id: string; readonly url: string }>,
  resolve: (url: string) => string | null,
): ReadonlyArray<ZmMediaItem> {
  const resolved = attachments.flatMap((attachment) => {
    const link = links.find((entry) => entry.id === attachment.id);
    const src = link ? resolve(link.url) : null;
    const kind = attachment.type === "text/html" ? ("html" as const) : ("image" as const);
    const cacheKey = attachment.sha256 ? `zm-attachment:${attachment.sha256}` : undefined;
    return src === null ? [] : [{ kind, src, ...(cacheKey ? { cacheKey } : {}) }];
  });
  const total = { image: 0, html: 0 };
  for (const entry of resolved) total[entry.kind] += 1;
  const seen = { image: 0, html: 0 };
  return resolved.map((entry) => {
    seen[entry.kind] += 1;
    const label = entry.kind === "html" ? "Mockup" : "Image";
    return { ...entry, name: total[entry.kind] > 1 ? `${label} ${seen[entry.kind]}` : label };
  });
}

/**
 * Comments added to the ask's item after the ask, other than recorded answers. bd authors a
 * comment as the machine's zm identity, which an agent shares with its owner, so the author
 * cannot tell the asker apart; answers carry zm's OWNER DECISION prefix.
 */
export function askerNotes(
  ask: Pick<ZmAsk, "created">,
  comments: ReadonlyArray<BdComment>,
): ReadonlyArray<BdComment> {
  const asked = Date.parse(ask.created);
  if (Number.isNaN(asked)) return [];
  // bd stamps comments to the second; the ask carries milliseconds.
  const since = Math.floor(asked / 1000) * 1000;
  return comments.filter(
    (comment) => Date.parse(comment.created_at) >= since && !OWNER_DECISION.test(comment.text),
  );
}

/**
 * A Decisions card shows the brief strip when the item has attachments the card does not already
 * show, or a note since the ask.
 */
export function decisionBrief(
  ask: Pick<ZmAsk, "created" | "attachments">,
  detail: {
    readonly issue: Pick<BdIssueRecord, "attachments">;
    readonly comments: ReadonlyArray<BdComment>;
  },
  nowMillis: number,
): { readonly attachments: ReadonlyArray<ZmShownAttachment>; readonly notes: number } | null {
  const onCard = new Set((ask.attachments ?? []).map((attachment) => attachment.id));
  const attachments = briefAttachments(detail.issue, nowMillis).filter(
    (attachment) => !onCard.has(attachment.id),
  );
  const notes = askerNotes(ask, detail.comments).length;
  return attachments.length > 0 || notes > 0 ? { attachments, notes } : null;
}

/** The approval queue's marker separates exact outgoing copy from the approver's private context. */
const DRAFT_MARK =
  "<!-- draft text: what gets published or sent, exactly, is everything below this line -->";
export function draftCopy(
  source: string | undefined,
): { readonly target?: string; readonly body: string } | null {
  if (!source) return null;
  const at = source.indexOf(DRAFT_MARK);
  if (at < 0) return null;
  const body = source.slice(at + DRAFT_MARK.length).replace(/^\n/, "");
  if (!body.trim()) return null;
  const target = /^Target: (.+)$/m.exec(source.slice(0, at))?.[1];
  return { ...(target ? { target } : {}), body };
}

/** Keep the original destination text; only absolute web URLs become links. */
export function draftTargetUrl(target: string | undefined): string | null {
  if (!target) return null;
  try {
    const url = new URL(target);
    return url.protocol === "https:" || url.protocol === "http:" ? target : null;
  } catch {
    return null;
  }
}
