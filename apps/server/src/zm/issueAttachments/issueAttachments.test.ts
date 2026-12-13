// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/process-env-in-effect -- a fake zm executable, found through $ZM_BIN.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { AssetSigner } from "../../assets/AssetSigner.ts";
import * as PayloadSigner from "../../auth/PayloadSigner.ts";
import * as IssueAttachments from "./issueAttachments.ts";
import type { ZmIssueAttachmentUrlsInput } from "@t3tools/zm-client/schema";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const PAGE = "<!doctype html><script>document.title = 'mockup'</script>";

const signerLayer = Layer.effect(
  AssetSigner,
  PayloadSigner.fromSecret(new Uint8Array(32).fill(7)),
).pipe(Layer.provide(NodeCrypto.layer));

const fixture = Effect.fn("issueAttachments.test.fixture")(function* () {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-issue-image-"));
  // The fake zm prints the file named by the attachment id: 01A is a PNG, 01H a page.
  NodeFS.writeFileSync(NodePath.join(dir, "01A"), PNG);
  NodeFS.writeFileSync(NodePath.join(dir, "01H"), PAGE);
  const bin = NodePath.join(dir, "zm");
  NodeFS.writeFileSync(bin, `#!/bin/sh\necho "$*" >> '${dir}/calls'\ncat '${dir}/'"$5"\n`, {
    mode: 0o755,
  });
  const previous = process.env.ZM_BIN;
  process.env.ZM_BIN = bin;
  const { handler, dispose } = HttpRouter.toWebHandler(
    IssueAttachments.layer.pipe(
      Layer.provideMerge(signerLayer),
      Layer.provideMerge(NodeServices.layer),
    ),
    { disableLogger: true },
  );
  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      await dispose();
      if (previous === undefined) delete process.env.ZM_BIN;
      else process.env.ZM_BIN = previous;
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }),
  );
  const get = (url: string) => Effect.promise(() => handler(new Request(`http://z3.test${url}`)));
  const calls = () =>
    NodeFS.existsSync(NodePath.join(dir, "calls"))
      ? NodeFS.readFileSync(NodePath.join(dir, "calls"), "utf8").trim().split("\n")
      : [];
  return { get, calls };
});

const sign = (attachments: ZmIssueAttachmentUrlsInput["attachments"]) =>
  IssueAttachments.signIssueAttachmentUrls({ id: "x-1", attachments }).pipe(
    Effect.provide(signerLayer),
  );

it.live("serves a signed image as nosniff bytes of its sniffed type, read through zm", () =>
  Effect.gen(function* () {
    const { get, calls } = yield* fixture();
    const links = yield* sign(["01A", { id: "01A", type: "image/webp" }]);
    assert.deepStrictEqual(
      links.map((link) => link.id),
      ["01A", "01A"],
    );
    for (const link of links) {
      const response = yield* get(link.url);
      assert.strictEqual(response.status, 200);
      assert.strictEqual(response.headers.get("content-type"), "image/png");
      assert.strictEqual(response.headers.get("x-content-type-options"), "nosniff");
      assert.strictEqual(
        response.headers.get("content-security-policy"),
        "default-src 'none'; sandbox",
      );
      assert.deepStrictEqual(
        [...new Uint8Array(yield* Effect.promise(() => response.arrayBuffer()))],
        [...PNG],
      );
    }
    assert.deepStrictEqual(calls(), [
      "issues attachments get x-1 01A --out -",
      "issues attachments get x-1 01A --out -",
    ]);
  }).pipe(Effect.scoped),
);

it.live("serves a signed page as UTF-8 HTML under a scripts-only sandbox with no network", () =>
  Effect.gen(function* () {
    const { get } = yield* fixture();
    const [link] = yield* sign([{ id: "01H", type: "text/html" }]);
    const response = yield* get(link!.url);
    assert.strictEqual(response.status, 200);
    assert.strictEqual(response.headers.get("content-type"), "text/html; charset=utf-8");
    assert.strictEqual(response.headers.get("x-content-type-options"), "nosniff");
    const csp = response.headers.get("content-security-policy") ?? "";
    assert.strictEqual(csp, IssueAttachments.HTML_CSP);
    assert.match(csp, /^sandbox allow-scripts;/);
    assert.notInclude(csp, "allow-same-origin");
    assert.include(csp, "default-src 'none'");
    assert.strictEqual(yield* Effect.promise(() => response.text()), PAGE);
  }).pipe(Effect.scoped),
);

it.live("refuses bytes that are not the signed type", () =>
  Effect.gen(function* () {
    const { get } = yield* fixture();
    const [image, page] = yield* sign([
      { id: "01H", type: "image/png" },
      { id: "01A", type: "text/html" },
    ]);
    assert.strictEqual((yield* get(image!.url)).status, 502);
    assert.strictEqual((yield* get(page!.url)).status, 502);
  }).pipe(Effect.scoped),
);

it.live("refuses a tampered, foreign or missing token without running zm", () =>
  Effect.gen(function* () {
    const { get, calls } = yield* fixture();
    const [link] = yield* sign([{ id: "01A", type: "image/png" }]);
    const [payload, signature] = link!.url
      .slice(`${IssueAttachments.ISSUE_ATTACHMENT_ROUTE_PREFIX}/`.length)
      .split(".");
    const forged = (claims: object) =>
      Buffer.from(
        JSON.stringify({
          kind: "zm-issue-attachment",
          attachment: "01A",
          expiresAt: 9e15,
          ...claims,
        }),
      ).toString("base64url");
    const claims = JSON.parse(Buffer.from(payload!, "base64url").toString("utf8"));
    const retyped = forged({ ...claims, type: "text/html" });
    for (const token of [
      `${forged({ item: "x-2" })}.${signature}`,
      `${retyped}.${signature}`,
      `${payload}.AAAA`,
      payload,
      "",
    ]) {
      const response = yield* get(`${IssueAttachments.ISSUE_ATTACHMENT_ROUTE_PREFIX}/${token}`);
      assert.strictEqual(response.status, 404, token);
    }
    assert.deepStrictEqual(calls(), []);
  }).pipe(Effect.scoped),
);

// it.effect signs on the TestClock (the epoch), so the link expired long before the route's clock.
it.effect("refuses an expired link", () =>
  Effect.gen(function* () {
    const [link] = yield* sign(["01A"]);
    const { get, calls } = yield* fixture();
    const response = yield* get(link!.url);
    assert.strictEqual(response.status, 404);
    assert.deepStrictEqual(calls(), []);
  }).pipe(Effect.scoped),
);
