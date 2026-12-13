// oxlint-disable effecttsgo/node-builtin-import -- a fake zm executable that prints image bytes.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { looksLikeHtml, readIssueAttachment, sniffImageType } from "./attachments.ts";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const fakeZm = (script: string) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-attach-"));
  NodeFS.writeFileSync(NodePath.join(dir, "image.png"), PNG);
  NodeFS.writeFileSync(NodePath.join(dir, "page.html"), "<html><script>1</script></html>");
  const bin = NodePath.join(dir, "zm");
  NodeFS.writeFileSync(bin, `#!/bin/sh\ncd '${dir}'\n${script}\n`, { mode: 0o755 });
  return bin;
};

describe("sniffImageType", () => {
  it("names PNG, JPEG and WebP from their bytes and nothing else", () => {
    assert.strictEqual(sniffImageType(PNG), "image/png");
    assert.strictEqual(sniffImageType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
    assert.strictEqual(
      sniffImageType(new TextEncoder().encode("RIFF\u0000\u0000\u0000\u0000WEBPVP8 ")),
      "image/webp",
    );
    assert.strictEqual(sniffImageType(new TextEncoder().encode("<svg></svg>")), null);
    assert.strictEqual(sniffImageType(new Uint8Array()), null);
  });
});

describe("looksLikeHtml", () => {
  it("takes UTF-8 text that opens with a tag, and refuses images, binary and plain text", () => {
    const text = (value: string) => new TextEncoder().encode(value);
    assert.isTrue(looksLikeHtml(text("<!doctype html><p>é</p>")));
    assert.isTrue(looksLikeHtml(text("\uFEFF\n  <div>mockup</div>")));
    assert.isFalse(looksLikeHtml(PNG));
    assert.isFalse(looksLikeHtml(text("<p>\u0000</p>")));
    assert.isFalse(looksLikeHtml(Uint8Array.from([0x3c, 0xff, 0xfe])));
    assert.isFalse(looksLikeHtml(text("just words")));
    assert.isFalse(looksLikeHtml(new Uint8Array()));
  });
});

describe("readIssueAttachment", () => {
  it.live(
    "returns zm's bytes with the type they sniff as, asking for the item and attachment",
    () =>
      Effect.gen(function* () {
        const bin = fakeZm(
          `[ "$*" = "issues attachments get x-1 01A --out -" ] || exit 9\ncat image.png`,
        );
        const image = yield* readIssueAttachment("x-1", "01A", "image", bin);
        assert.deepStrictEqual([...image.bytes], [...PNG]);
        assert.strictEqual(image.type, "image/png");
        const page = yield* readIssueAttachment("x-1", "01A", "html", fakeZm("cat page.html"));
        assert.strictEqual(new TextDecoder().decode(page.bytes), "<html><script>1</script></html>");
        assert.strictEqual(page.type, "text/html");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("refuses bytes that are not an image, and a failed zm", () =>
    Effect.gen(function* () {
      const page = yield* Effect.flip(
        readIssueAttachment("x-1", "01A", "image", fakeZm("cat page.html")),
      );
      assert.strictEqual(page.reason, "unexpected_output");
      const image = yield* Effect.flip(
        readIssueAttachment("x-1", "01A", "html", fakeZm("cat image.png")),
      );
      assert.strictEqual(image.reason, "unexpected_output");
      const missing = yield* Effect.flip(
        readIssueAttachment("x-1", "01A", "image", fakeZm(`echo 'not_found' >&2; exit 3`)),
      );
      assert.strictEqual(missing.reason, "command_failed");
      assert.include(missing.message, "not_found");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
