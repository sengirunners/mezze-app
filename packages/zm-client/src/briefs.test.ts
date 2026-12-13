import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  askerNotes,
  attachmentMedia,
  attachmentUrlsInputs,
  briefAttachments,
  decisionBrief,
  draftCopy,
  draftTargetUrl,
} from "./briefs.ts";
import { BdIssueRecord, ZmAsk } from "./schema.ts";
import { issueTexts } from "./today.ts";

const decodeRecord = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(BdIssueRecord)));
const NOW = Date.parse("2026-11-07T12:00:00Z");
const image = <T extends string = "image/png">(id: string, type?: T, expires?: string) => ({
  id,
  type: (type ?? "image/png") as T,
  ...(expires ? { expires } : {}),
});

describe("BdIssueRecord attachments", () => {
  it("reads attachments (with, without, null) and long texts, ignoring unknown fields", () => {
    const [withImages, without, nulled] = decodeRecord(
      JSON.stringify([
        {
          id: "x-1",
          title: "T",
          status: "open",
          attachments: [
            {
              id: "01A",
              type: "image/png",
              size: 1024,
              sha256: "ab",
              created: "2026-11-07T00:00:00Z",
              created_by: "ivo",
              expires: "2026-11-21T00:00:00Z",
              future_field: true,
            },
            { id: "01B", type: "image/webp" },
          ],
        },
        {
          id: "x-2",
          title: "T",
          status: "open",
          notes: "PR #12 open",
          design: "  ",
          acceptance_criteria: "Shows on the phone",
        },
        { id: "x-3", title: "T", status: "open", attachments: null },
      ]),
    );
    expect(withImages?.attachments?.map((entry) => entry.id)).toEqual(["01A", "01B"]);
    expect(without?.attachments).toBeUndefined();
    expect(nulled?.attachments).toBeNull();
    expect(issueTexts(without ?? {})).toEqual([
      { label: "Notes", text: "PR #12 open" },
      { label: "Acceptance criteria", text: "Shows on the phone" },
    ]);
    expect(issueTexts(withImages ?? {})).toEqual([]);
  });
});

describe("ZmAsk attachments", () => {
  it("reads an ask with, without, and with null attachments", () => {
    const decode = Schema.decodeUnknownSync(Schema.Array(ZmAsk));
    const base = { status: "open", created: "2026-11-07T10:00:00Z" };
    const [shown, without, nulled] = decode([
      { ...base, id: "a", attachments: [{ id: "01H", type: "text/html", size: 9 }] },
      { ...base, id: "b" },
      { ...base, id: "c", attachments: null },
    ]);
    expect(shown?.attachments).toEqual([{ id: "01H", type: "text/html", size: 9 }]);
    expect(without?.attachments).toBeUndefined();
    expect(nulled?.attachments).toBeNull();
  });
});

describe("briefAttachments", () => {
  it("keeps known image and HTML types that have not expired, as many as one call signs", () => {
    const issue = {
      attachments: [
        image("png"),
        image("jpeg", "image/jpeg", "2026-11-08T00:00:00Z"),
        image("webp", "image/webp", "not a date"),
        image("page", "text/html"),
        image("svg", "image/svg+xml"),
        image("gone", "image/png", "2026-11-07T11:59:59Z"),
      ],
    };
    expect(briefAttachments(issue, NOW).map((entry) => entry.id)).toEqual([
      "png",
      "jpeg",
      "webp",
      "page",
    ]);
    expect(briefAttachments({}, NOW)).toEqual([]);
    expect(briefAttachments({ attachments: null }, NOW)).toEqual([]);
    const many = Array.from({ length: 12 }, (_, index) => image(`i${index}`));
    expect(briefAttachments({ attachments: many }, NOW)).toHaveLength(10);
  });
});

describe("attachmentMedia", () => {
  it("signs a page's type and names viewer items in order, skipping unsigned links", () => {
    const shown = [
      { ...image("a"), sha256: "aa" },
      image("m", "text/html"),
      image("b", "image/webp"),
      image("unsigned"),
    ];
    expect(attachmentUrlsInputs("x-1", shown)).toEqual({
      images: { id: "x-1", attachments: ["a", "b", "unsigned"] },
      pages: { id: "x-1", attachments: [{ id: "m", type: "text/html" }] },
    });
    expect(attachmentUrlsInputs("x-1", [image("a")]).pages).toBeNull();
    const links = [
      { id: "b", url: "/b" },
      { id: "m", url: "/m" },
      { id: "a", url: "/a" },
      { id: "bad", url: "bad" },
    ];
    const resolve = (url: string) => (url.startsWith("/") ? `https://z3.test${url}` : null);
    expect(attachmentMedia(shown, links, resolve)).toEqual([
      { kind: "image", src: "https://z3.test/a", name: "Image 1", cacheKey: "zm-attachment:aa" },
      { kind: "html", src: "https://z3.test/m", name: "Mockup" },
      { kind: "image", src: "https://z3.test/b", name: "Image 2" },
    ]);
  });
});

describe("decisionBrief", () => {
  const ask = { created: "2026-11-07T10:00:00.500Z" };
  const comment = (created_at: string, text = "Memo: see the chart.") => ({
    id: created_at,
    text,
    author: "ivo-account",
    created_at,
  });

  it("counts notes from the ask's second on, but not recorded answers", () => {
    expect(
      askerNotes(ask, [
        comment("2026-11-07T09:59:59Z"),
        comment("2026-11-07T10:00:00Z"),
        comment("2026-11-07T11:00:00Z", "OWNER DECISION 01X (A): merge"),
        comment("2026-11-07T11:30:00Z"),
      ]).map((entry) => entry.created_at),
    ).toEqual(["2026-11-07T10:00:00Z", "2026-11-07T11:30:00Z"]);
  });

  it("shows for attachments the card lacks or notes, and not for neither", () => {
    expect(decisionBrief(ask, { issue: {}, comments: [] }, NOW)).toBeNull();
    expect(
      decisionBrief(ask, { issue: {}, comments: [comment("2026-11-07T09:00:00Z")] }, NOW),
    ).toBeNull();
    expect(decisionBrief(ask, { issue: { attachments: [image("a")] }, comments: [] }, NOW)).toEqual(
      { attachments: [image("a")], notes: 0 },
    );
    expect(
      decisionBrief(ask, { issue: {}, comments: [comment("2026-11-07T10:30:00Z")] }, NOW),
    ).toEqual({ attachments: [], notes: 1 });
    const onCard = { ...ask, attachments: [image("a"), image("m", "text/html")] };
    const issue = { attachments: [image("a"), image("m", "text/html"), image("b")] };
    expect(decisionBrief(onCard, { issue, comments: [] }, NOW)).toEqual({
      attachments: [image("b")],
      notes: 0,
    });
    expect(
      decisionBrief(
        onCard,
        { issue: { attachments: issue.attachments.slice(0, 2) }, comments: [] },
        NOW,
      ),
    ).toBeNull();
  });
});

describe("draftCopy", () => {
  it("separates exact outgoing copy and target from private context and refuses incomplete drafts", () => {
    const body = "Hello\n\n  exact spacing https://sengi.run/\n";
    const source =
      "Target: https://news.ycombinator.com/item?id=42\nSource: listening\n\nInternal cleanup notes\n\n<!-- draft text: what gets published or sent, exactly, is everything below this line -->\n" +
      body;
    expect(draftCopy(source)).toEqual({ target: "https://news.ycombinator.com/item?id=42", body });
    const target = "https://example.com/Thread?ref=UPPER#Reply";
    expect(draftTargetUrl(target)).toBe(target);
    expect(draftTargetUrl("http://example.com/thread")).toBe("http://example.com/thread");
    for (const value of [
      undefined,
      "trial users",
      "/relative",
      "https://",
      "javascript:alert(1)",
      "mailto:a@example.com",
    ])
      expect(draftTargetUrl(value)).toBeNull();
    expect(draftCopy("missing marker")).toBeNull();
    expect(draftCopy(source.slice(0, source.indexOf("<!--")))).toBeNull();
    expect(
      draftCopy(
        "<!-- draft text: what gets published or sent, exactly, is everything below this line -->\n",
      ),
    ).toBeNull();
  });
});
