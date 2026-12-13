import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { itemKeyOf, PRIVATE_LINK_MARKER, sharedBlocks, sharedLink, sharedText } from "./deskUrl.ts";

const TOKEN = "a".repeat(64);
const SHARE = `https://worm.example.com/s/0b9f2c1e-1a2b-4c3d-8e4f-5a6b7c8d9e0f`;

describe("sharedLink (zm-7amz.5.16)", () => {
  it.each([
    ["a public page", "https://github.com/acme/app/pull/12", "https://github.com/acme/app/pull/12"],
    [
      "a query secret, dropped",
      "https://example.com/report?token=SECRET&x=1",
      "https://example.com/report",
    ],
    [
      "a fragment, dropped",
      "https://example.com/report#access=SECRET",
      "https://example.com/report",
    ],
    ["a trailing-dot host, undotted", "https://Example.com./a", "https://example.com/a"],
    [
      "a punycode public host",
      "https://xn--bcher-kva.example/a",
      "https://xn--bcher-kva.example/a",
    ],
    ["the default port", "https://example.com:443/a", "https://example.com/a"],
    // A Worm share link opens nothing without the token in its fragment.
    ["a Worm share link, token kept", `${SHARE}#${TOKEN}`, `${SHARE}#${TOKEN}`],
    ["a Worm share link's query, dropped", `${SHARE}?x=1#${TOKEN}`, `${SHARE}#${TOKEN}`],
  ])("keeps %s", (_name, input, kept) => {
    assert.equal(sharedLink(input), kept);
  });

  it.each([
    ["a tailnet host", "https://dev-05.tail1234.ts.net/logs"],
    ["a tailnet host, trailing dot", "https://dev-05.tail1234.ts.net./logs"],
    ["a short tailnet name", "https://dev-05/logs"],
    ["an IPv4 literal", "https://203.0.113.9/logs"],
    ["a private IPv4 literal", "https://10.0.0.5/logs"],
    ["a link-local literal", "https://169.254.169.254/latest/meta-data"],
    ["an IPv4 literal in hex", "https://0x7f.0.0.1/"],
    ["an IPv4 literal as one number", "https://2130706433/"],
    ["an IPv6 literal", "https://[fd7a:115c:a1e0::1]/logs"],
    ["localhost", "https://localhost/run"],
    ["localhost, trailing dot", "https://LOCALHOST./run"],
    ["a .local host", "https://mac.local/run"],
    ["a .local host, full-width dot", "https://mac。local/run"],
    ["an .internal host", "https://svc.internal/run"],
    ["a wildcard DNS name for a private address", "https://10.0.0.5.nip.io/run"],
    ["plain http", "http://example.com/a"],
    // oxlint-disable-next-line typescript/no-unnecessary-template-expression -- split so the public scan does not read it as a real login.
    ["a login", `https://bot:${"pw"}@example.com/a`],
    ["a username alone", "https://token@example.com/a"],
    ["a port", "https://example.com:8443/a"],
    ["a non-http scheme", "file:///home/user/report.html"],
    ["not a url", "not a url"],
    ["too long", `https://example.com/${"a".repeat(2100)}`],
    ["too long once percent-encoded", `https://example.com/${"é".repeat(1000)}`],
    ["a tailnet host with many trailing dots", "https://dev-05.tail1.ts.net../logs"],
    ["localhost with many trailing dots", "https://localhost.../run"],
    ["a loopback wildcard name", "https://app.lvh.me/run"],
    ["a cluster name", "https://kubernetes.default.svc/run"],
    ["a local.gd name", "https://app.local.gd/run"],
    ["a localhost.direct name", "https://app.localhost.direct/run"],
    ["a 1u.ms name", "https://10-0-0-5.1u.ms/run"],
    ["an mshome.net name", "https://pc.mshome.net/run"],
    ["an in-addr.arpa name", "https://5.0.0.10.in-addr.arpa/run"],
    ["an ip6.arpa name", "https://1.0.0.0.ip6.arpa/run"],
  ])("drops %s", (_name, input) => {
    assert.isNull(sharedLink(input));
  });

  it("keeps a fragment only on a Worm share path with a token-shaped value", () => {
    assert.equal(sharedLink(`${SHARE}#secret`), SHARE);
    assert.equal(
      sharedLink(`https://example.com/s/0b9f2c1e-1a2b-4c3d-8e4f-5a6b7c8d9e0f/x#${TOKEN}`),
      "https://example.com/s/0b9f2c1e-1a2b-4c3d-8e4f-5a6b7c8d9e0f/x",
    );
  });
});

describe("sharedBlocks (zm-7amz.5.16)", () => {
  const keyOf = (original: string) => itemKeyOf(original);
  const item = (url: string) => ({
    title: "t",
    url,
    at: "2026-11-18T00:00:00Z",
    kind: "link",
  });

  it("cleans item links, leaves out the ones that fail and names them", () => {
    const result = sharedBlocks({
      feed: {
        type: "items",
        items: [
          item("https://example.com/a?token=SECRET"),
          item("https://dev-05.tail1.ts.net/b"),
          item("https://example.com/c"),
        ],
      },
      only: { type: "items", items: [item("http://example.com/x")] },
      note: { type: "text", markdown: "[a](https://dev-05.tail1.ts.net/)" },
      gone: null,
    });
    assert.deepEqual(result.refused, ["/feed/items/1/url", "/only/items/0/url"]);
    assert.deepEqual(result.blocks, {
      feed: {
        type: "items",
        items: [
          { ...item("https://example.com/a"), key: keyOf("https://example.com/a?token=SECRET") },
          item("https://example.com/c"),
        ],
      },
      note: { type: "text", markdown: `[a](https://${PRIVATE_LINK_MARKER}/)` },
      gone: null,
    });
  });

  it("gives items that differ only by a dropped query their own keys, and keeps a given one", () => {
    const feed = (...items: ReadonlyArray<Record<string, unknown>>) => ({
      feed: { type: "items", items },
    });
    const stripped = sharedBlocks(
      feed(
        item("https://www.youtube.com/watch?v=1"),
        item("https://www.youtube.com/watch?v=2"),
        item("https://www.youtube.com/watch#t=3"),
        { ...item("https://www.youtube.com/watch?v=4"), key: "mine" },
        item("https://example.com/plain"),
      ),
    );
    const keys = (
      stripped.blocks["feed"] as { items: ReadonlyArray<{ url: string; key?: string }> }
    ).items.map((entry) => entry.key);
    assert.equal(new Set(keys.slice(0, 3)).size, 3);
    assert.deepEqual(keys.slice(3), ["mine", undefined]);
    assert.deepEqual(sharedBlocks(stripped.blocks).blocks, stripped.blocks);
  });

  it("keeps a URL in text whole when its host is public, query and fragment included", () => {
    const markdown =
      "read https://www.youtube.com/watch?v=1#t=3, **https://example.com/x?a=b**. Ok [a](https://example.com/p?x=1)";
    const result = sharedBlocks({
      n: { type: "text", markdown },
      t: { type: "table", columns: ["a"], rows: [["https://example.com/y?token=SECRET#frag"]] },
      s: { type: "text", markdown: `${SHARE}?k=v#${TOKEN} end` },
    });
    assert.deepEqual(result.refused, []);
    assert.deepEqual(result.blocks, {
      n: { type: "text", markdown },
      t: { type: "table", columns: ["a"], rows: [["https://example.com/y?token=SECRET#frag"]] },
      s: { type: "text", markdown: `${SHARE}?k=v#${TOKEN} end` },
    });
  });

  it("replaces a private host in text and refuses nothing, in every text field", () => {
    const base = { type: "text", markdown: "ok" };
    const private1 = "https://dev-05.tail1.ts.net/logs";
    const cut = `https://${PRIVATE_LINK_MARKER}/logs`;
    const result = sharedBlocks({
      title: { ...base, title: `see ${private1}` },
      alert: { ...base, alert: { level: "warn", text: `down: ${private1}.` } },
      table: { type: "table", columns: ["a"], rows: [["fine"], [`(${private1})`]] },
      note: { ...base, markdown: `read [${private1}](https://example.com/x) now` },
      bare: { ...base, markdown: `<${private1}>` },
      feed: { type: "items", items: [{ ...item("https://example.com/a"), title: private1 }] },
      loud: { ...base, markdown: `**${private1}**` },
      spaced: { ...base, markdown: `[a](b ${private1}) x` },
      split: { ...base, markdown: "see https://**10.0.0.5**/x and https://a**.10.0.0.5**/y" },
      code: { ...base, markdown: `\`\`\`\n${private1}\n\`\`\`\n\`[a](${private1})\`` },
      kept: {
        ...base,
        markdown: "**bold** and https://example.com/page?q=1 and [a](https://example.com/x)",
      },
    });
    assert.deepEqual(result.refused, []);
    const shown = JSON.stringify(result.blocks);
    for (const host of ["tail1", "ts.net", "10.0.0.5", "dev-05"]) {
      assert.isFalse(shown.includes(host), host);
    }
    assert.deepEqual(result.blocks["title"], { ...base, title: `see ${cut}` });
    assert.deepEqual(result.blocks["alert"], {
      ...base,
      alert: { level: "warn", text: `down: ${cut}.` },
    });
    assert.deepEqual((result.blocks["table"] as { rows: unknown }).rows, [["fine"], [`(${cut})`]]);
    assert.deepEqual(result.blocks["feed"], {
      type: "items",
      items: [{ ...item("https://example.com/a"), title: cut }],
    });
    // A private host a plain cut catches keeps the line's formatting.
    assert.equal((result.blocks["loud"] as { markdown: string }).markdown, `**${cut}**`);
    assert.equal(
      (result.blocks["kept"] as { markdown: string }).markdown,
      "**bold** and https://example.com/page?q=1 and [a](https://example.com/x)",
    );
  });

  it("leaves no private host in markdown, whatever the renderer makes of it", () => {
    const host = "10.0.0.5";
    for (const markdown of [
      `\`\`\`https://${host}`,
      `\`\`\`\`\n\`\`\`\n[a](https://${host})\n\`\`\`\n\`\`\`\``,
      `\`\`\`\n\`\`\`x\n[a](https://${host})\n\`\`\``,
      `> ~~~\n> [a](https://${host})\n> ~~~`,
      `- ~~~\n  [a](https://${host})\n  ~~~`,
      `x\r~~~\r[a](https://${host})\r~~~`,
      `\`x\n[a](https://${host})\ny\``,
      `| h | i |\n|---|---|\n| [b](https://${host}|x) | y |`,
      `www.example.com/[a](https://${host})`,
      `https\\://${host}`,
      `https&amp;#58;//${host}`,
      `http&amp;#115;://${host}`,
      `https:&amp;#47;&amp;#47;${host}/x`,
      `[a](https://${host} "see https://${host}")`,
      `see https://**${host}**/x`,
      `see https://pc.tail1.ts.<b></b>net now`,
      `<https://${host}/x>`,
      `see http://<!-- x -->${host}`,
      `see http://<span class=a>${host}</span>`,
      `see https://<span title='x'>localhost</span>:3000`,
      `see http://<?x?>${host}`,
      `see http://dev-05.tail1<!---->.ts.net/x`,
      `see [http://dev-05.tail1](https://example.com).ts.net`,
      `see [http://dev-05.tail1][r].ts.net\n\n[r]: https://example.com`,
      `www.mac.local/x`,
      `www.dev-05.tail1.ts.net`,
      `me@mac.local and <me@dev-05.tail1.ts.net>`,
      `http:&NewLine;//${host}`,
      `https://dev-05.tail1<a title=">">.ts.net`,
      `https://dev-05.tail1<!-- > -->.ts.net`,
      `https://dev-05.tail1<?x > ?>.ts.net`,
      `a@dev-05.tail1<!-- > -->.ts.net`,
      `x](https://dev-05.tail1<!---->.ts.net)`,
      `[x](https://dev-05.tail1<!---->.ts.net is here)`,
      `[x][https://dev-05.tail1\\.ts.net]`,
      `some words\n[a]: https://${host}/`,
    ]) {
      const out = (
        sharedBlocks({ n: { type: "text", markdown } }).blocks["n"] as { markdown: string }
      ).markdown;
      for (const name of [host, "tail1", "mac.local", "localhost"]) {
        assert.isFalse(out.includes(name), `${markdown} -> ${out}`);
      }
    }
  });

  it("keeps the formatting of a line whose private host a plain cut catches", () => {
    const markdown =
      "Run `vp run dev` and open http://localhost:5173 or [docs](https://example.com/~me)";
    const out = (
      sharedBlocks({ n: { type: "text", markdown } }).blocks["n"] as { markdown: string }
    ).markdown;
    assert.equal(
      out,
      `Run \`vp run dev\` and open http://${PRIVATE_LINK_MARKER} or [docs](https://example.com/~me)`,
    );
  });

  it("keeps ordinary characters on a line that also holds a private link", () => {
    const out = (
      sharedBlocks({
        n: { type: "text", markdown: "Run `2*3` at C:\\Users, ~/code and http://mac.local" },
      }).blocks["n"] as { markdown: string }
    ).markdown;
    assert.include(out, "C:\\Users");
    assert.include(out, `http://${PRIVATE_LINK_MARKER}`);
    assert.equal(
      (sharedBlocks({ n: { type: "text", markdown: out } }).blocks["n"] as { markdown: string })
        .markdown,
      out,
    );
  });

  it("still refuses a bad item link beside text that was cut", () => {
    const result = sharedBlocks({
      feed: {
        type: "items",
        items: [
          { ...item("https://dev-05.tail1.ts.net/a"), title: "https://dev-05.tail1.ts.net/b" },
          { ...item("https://example.com/ok"), title: "https://10.0.0.1/x" },
        ],
      },
    });
    assert.deepEqual(result.refused, ["/feed/items/0/url"]);
    assert.deepEqual(result.blocks["feed"], {
      type: "items",
      items: [{ ...item("https://example.com/ok"), title: `https://${PRIVATE_LINK_MARKER}/x` }],
    });
  });
});

const pl = PRIVATE_LINK_MARKER;

// The cases of zm's TestSharedText (internal/orchapi/desktext_test.go); keep the two alike.
describe("sharedText (zm-7amz.5.23)", () => {
  it.each<readonly [string, string]>([
    // Left alone: no URL, a public host, a path, a query on a public host, prose.
    ["", ""],
    ["no link here", "no link here"],
    ["see https://github.com/acme/app/pull/12 now", "see https://github.com/acme/app/pull/12 now"],
    ["https://example.com/report?token=x#y", "https://example.com/report?token=x#y"],
    ["(https://example.com/a), then more", "(https://example.com/a), then more"],
    ["https://example.com.", "https://example.com."],
    ["https://example.com's page", "https://example.com's page"],
    ["https://example.com: done", "https://example.com: done"],
    ["http://example.com:8080/x", "http://example.com:8080/x"],
    ["http:// alone", "http:// alone"],
    ["https:/// alone", "https:/// alone"],
    ["the http protocol", "the http protocol"],
    // A private host is replaced; the rest of the URL and the prose stay.
    [
      "logs at https://dev-05.tail1234.ts.net/logs/run1 today",
      `logs at https://${pl}/logs/run1 today`,
    ],
    ["https://10.0.0.5/logs", `https://${pl}/logs`],
    ["https://10.0.0.5:8443/logs", `https://${pl}/logs`],
    ["http://localhost:3000/x", `http://${pl}/x`],
    ["http://localhost", `http://${pl}`],
    ["HTTPS://LOCALHOST./run", `HTTPS://${pl}./run`],
    ["https://dev-05/logs", `https://${pl}/logs`],
    ["https://mac.local", `https://${pl}`],
    ["(https://mac.local/run).", `(https://${pl}/run).`],
    ["https://mac.local, then", `https://${pl}, then`],
    ["https://mac.local.", `https://${pl}.`],
    ["https://[fd7a:115c:a1e0::1]/logs", `https://${pl}/logs`],
    ["https://[::1]:8080/", `https://${pl}/`],
    ["https://0x7f.0.0.1/ and https://2130706433/", `https://${pl}/ and https://${pl}/`],
    ["https://169.254.169.254/latest/meta-data", `https://${pl}/latest/meta-data`],
    ["https://10.0.0.5.nip.io/run", `https://${pl}/run`],
    ["https://app.local.gd/run and https://x.1u.ms/", `https://${pl}/run and https://${pl}/`],
    ["https://bot:pw@example.com/a", `https://${pl}/a`],
    ["https://token@example.com/a.", `https://${pl}/a.`],
    // oxlint-disable-next-line typescript/no-unnecessary-template-expression -- split so the public scan does not read it as a real login.
    [`https://bot:p(${"w"})@10.0.0.1/a`, `https://${pl}/a`],
    ["https:\\\\10.0.0.5\\logs", `https:\\\\${pl}\\logs`],
    ["https:////10.0.0.5/logs", `https:////${pl}/logs`],
    ["https://mac。local/run", `https://${pl}/run`],
    ["https://exa%6dple.com/", `https://${pl}/`],
    ["https://bücher.example/a", `https://${pl}/a`],
    ["https://10.0.0.5​.5/a", `https://${pl}/a`],
    // Glued, nested and repeated URLs: each start is judged on its own.
    ["https://example.com,https://10.0.0.5/x", `https://example.com,https://${pl}/x`],
    ["https://example.com/https://10.0.0.5/x", `https://example.com/https://${pl}/x`],
    ["xhttps://10.0.0.5/x", `xhttps://${pl}/x`],
    ["https://a@https://10.0.0.5/x", `https://${pl}https://${pl}/x`],
    [
      "https://10.0.0.5/a https://mac.local/b https://example.com/c",
      `https://${pl}/a https://${pl}/b https://example.com/c`,
    ],
    ["a\nhttps://10.0.0.5/x\nb", `a\nhttps://${pl}/x\nb`],
    // Other schemes, invisible characters and dot look-alikes.
    ["ssh://dev-05.tail1234.ts.net/x and wss://10.0.0.5/s", `ssh://${pl}/x and wss://${pl}/s`],
    ["ht­tps://10.0.0.5/logs", `ht­tps://${pl}/logs`],
    ["h️ttps://10.0.0.5/logs", `h️ttps://${pl}/logs`],
    ["https⁡://10.0.0.5/logs", `https⁡://${pl}/logs`],
    ["http​s://mac.local/x", `http​s://${pl}/x`],
    ["https://dev-05․tail1234.ts.net/x", `https://${pl}/x`],
    ["https://dev-05﹒tail1234.ts.net/x", `https://${pl}/x`],
    // Invisible characters inside a host go with it; those elsewhere stay.
    ["https://10.0.0.​5/x \u{1F468}‍\u{1F469}", `https://${pl}/x \u{1F468}‍\u{1F469}`],
    ["❤️ https://dev-05.tail1234­.ts.net/x می‌خ", `❤️ https://${pl}/x می‌خ`],
    // Brackets in front of a host do not hide it.
    ["https://[private]10.0.0.1/x", `https://${pl}/x`],
    ["https://[]10.0.0.5", `https://${pl}`],
    // oxlint-disable-next-line typescript/no-unnecessary-template-expression -- split so the public scan does not read it as a real tailnet address.
    [`https://[x]foo.ts.${"net"}`, `https://${pl}`],
    // One-slash and no-slash http(s) with a dotted host.
    ["https:/10.0.0.1/x and https:10.0.0.1", `https:/${pl}/x and https:${pl}`],
    [
      "https:example.com and https:header and the https: tag",
      "https:example.com and https:header and the https: tag",
    ],
    // CJK text right against a public URL is not part of its host.
    ["見てhttps://github.comです", "見てhttps://github.comです"],
    ["https://github.com。です", "https://github.com。です"],
    ["見てhttps://10.0.0.5/xです", `見てhttps://${pl}/xです`],
    ["https://dev-05。例え.local/x", `https://${pl}/x`],
    // Emoji and other text with invisible characters are kept when no host is cut.
    [
      "love ❤️ and \u{1F468}‍\u{1F469} https://example.com/a",
      "love ❤️ and \u{1F468}‍\u{1F469} https://example.com/a",
    ],
    // A scheme glued right after a private host ends that host; the next URL is judged on its own.
    ["https://10.0.0.5https://x.com", `https://${pl}https://x.com`],
    ["https://box.corphttps://x.com", `https://${pl}https://x.com`],
    ["https://10.0.0.5:8443http://x.com/a", `https://${pl}http://x.com/a`],
    ["https://10.0.0.5https://10.0.0.6", `https://${pl}https://${pl}`],
    ["https://example.comhttps://x.com", "https://example.comhttps://x.com"],
    // What a browser folds (UTS 46) is folded before the host is judged, and the whole run is cut.
    ["https://grafana.example.ⓒⓞⓡⓟ/", `https://${pl}/`],
    ["https://grafana.example.ⒸⓄⓇⓅ/", `https://${pl}/`],
    ["https://grafana.example.\u{1F132}\u{1F13E}\u{1F141}\u{1F13F}/", `https://${pl}/`],
    ["https://build－server.tail1234.ts.net/", `https://${pl}/`],
    ["https://build﹣server.tail1234.ts.net/x", `https://${pl}/x`],
    ["https://a™.lan/x", `https://${pl}/x`],
    ["https://box.㏉.corp/x", `https://${pl}/x`],
    ["https://grafana.example.㏉/x", "https://grafana.example.㏉/x"], // folds to .gy: public, stays
    ["https://１０.0.0.5/x", `https://${pl}/x`],
    [
      "https://ⓓev-05.tail1234.ts.net/x and https://macⓛⓞⓒⓐⓛ.corp/y",
      `https://${pl}/x and https://${pl}/y`,
    ],
    ["https://example.ⓒⓞⓜ/a", "https://example.ⓒⓞⓜ/a"], // folds to example.com: public, stays
    // Fillers and combining marks where the scheme meets its colon and slashes count as nothing.
    ["https:ㅤ//10.0.0.5/x", `https:ㅤ//${pl}/x`],
    ["https:⠀//10.0.0.5/x", `https:⠀//${pl}/x`],
    ["https:̶//10.0.0.5/x", `https:̶//${pl}/x`],
    ["https:/̶/10.0.0.5/x", `https:/̶/${pl}/x`],
    ["https̶://10.0.0.5/x", `https̶://${pl}/x`],
    ["https:​ㅤ̶//mac.local", `https:​ㅤ̶//${pl}`],
    ["https:ㅤ//example.com/x", "https:ㅤ//example.com/x"],
    ["https:̶//example.com/x and ̶https:", "https:̶//example.com/x and ̶https:"],
    // An underscore is not a reason to cut.
    ["_https://example.com_", "_https://example.com_"],
    [
      "_https://example.com_ and _https://example.com/a_",
      "_https://example.com_ and _https://example.com/a_",
    ],
    ["https://my_host.example.com/", "https://my_host.example.com/"],
    ["_https://10.0.0.5_", `_https://${pl}_`],
    ["https://my_host.corp/", `https://${pl}/`],
    ["https://my_host/", `https://${pl}/`],
    ["https://10.0.0.5_x/", `https://${pl}/`],
    ["https://10.0.0.5_:8080/x", `https://${pl}/x`],
    ["https://10.0.0.5_https://x.com", `https://${pl}https://x.com`],
    ["https://_dmarc.example.com/", "https://_dmarc.example.com/"],
    ["https://dev-05＿box.tail1234.ts.net/x", `https://${pl}/x`],
    [
      "https://10.0.0.5tcp://x.com and https://10.0.0.5file://y.com",
      `https://${pl}tcp://x.com and https://${pl}file://y.com`,
    ],
    ["https://10.0.0.5https:", `https://${pl}https:`],
    ["https://10.0.0.5https: then", `https://${pl}https: then`],
    [
      "https://example.ws:/x and https://example.git:/y",
      "https://example.ws:/x and https://example.git:/y",
    ],
    // A port is read apart from the host, even when the host or the port is not ASCII.
    [
      "http://\uff41.com:99999/x and http://example.com:\u00b2",
      "http://\uff41.com:99999/x and http://example.com:\u00b2",
    ],
    // Already cut: left as it is; more host after the marker goes too.
    [`https://${pl}.10.0.0.5/x`, `https://${pl}/x`],
    [`https://${pl}@10.0.0.5/x`, `https://${pl}/x`],
    [`https://${pl}'s page`, `https://${pl}'s page`],
    [`https://user@${pl}`, `https://${pl}`],
    [`https://${pl}x${pl}`, `https://${pl}`],
    [`https://${pl}/logs`, `https://${pl}/logs`],
  ])("shows %j as %j", (input, want) => {
    const got = sharedText(input);
    assert.equal(got, want);
    assert.equal(sharedText(got), got, "idempotent");
  });

  it("never leaves a private host, whatever surrounds the URL", () => {
    const hosts = [
      "10.0.0.5",
      "dev-05.tail1234.ts.net",
      "localhost",
      "mac.local",
      "192.168.1.1",
      "svc.internal",
    ];
    const wraps = [
      "%s",
      "(%s)",
      "<%s>",
      '"%s"',
      "see %s.",
      "a,%s",
      "[x](%s)",
      "`%s`",
      "**%s**",
      "x|%s|y",
      "%s;",
      "'%s'",
      "“%s”",
    ];
    for (const host of hosts) {
      for (const wrap of wraps) {
        const input = wrap.replace("%s", `https://${host}/logs/1`);
        assert.isFalse(sharedText(input).includes(host), input);
      }
    }
  });
});

describe("itemKeyOf matches zm's ItemKey (zm-7amz.5.23)", () => {
  it.each([
    ["https://www.youtube.com/watch?v=1", "109b3158bee727"],
    ["https://www.youtube.com/watch?v=2", "fe7a6bf645376"],
    ["", "bdcb81aee8d83"],
    ["https://example.com/a#x", "1a913764e1c156"],
    ["https://bücher.example/é😀?q=1", "142551316a213d"],
  ])("%j", (input, want) => {
    assert.equal(itemKeyOf(input), want);
  });
});

// What this copy knowingly accepts where zm's Go parser refuses. zm refuses these at publish and in
// its snapshot, so none reaches a render; the browser's URL parser folds them instead of failing.
const FOLDED_HERE = new Set([
  "https://example.com:/a",
  "https:example.com/a",
  "https://evil.com\\@good.com/",
  "https://exa%6dple.com/",
  "https://a..b.com/",
  "https://-a.com/",
  "https://bücher.example/",
  "https://example.com/a\nb",
]);

// The rows of Go's `keeps := [][2]string{{in, out}, …}` and `drops := []string{…}` that are plain
// string literals; a row built with `+` or `strings.Repeat` is skipped (the cases above cover it).
const goString = (literal: string): string | undefined => {
  try {
    const value: unknown = JSON.parse(literal);
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
};

const readGoLinkCases = (source: string) => {
  const literal = String.raw`"(?:[^"\\\n]|\\.)*"`;
  const keeps: Array<readonly [string, string]> = [];
  for (const row of source.matchAll(
    new RegExp(String.raw`^\s*\{(${literal}), (${literal})\},\s*$`, "gm"),
  )) {
    const input = goString(row[1] ?? "");
    const output = goString(row[2] ?? "");
    if (input !== undefined && output !== undefined) keeps.push([input, output]);
  }
  const dropsBlock = /drops := \[\]string\{([\s\S]*?)\n\t\}/.exec(source)?.[1] ?? "";
  const drops: string[] = [];
  for (const line of dropsBlock.split("\n")) {
    for (const match of line.matchAll(new RegExp(literal, "g"))) {
      const before = line.slice(0, match.index);
      const after = line.slice(match.index + match[0].length);
      if (/(?:\+|Repeat\()\s*$/.test(before) || /^\s*\+/.test(after)) continue;
      const value = goString(match[0]);
      if (value !== undefined) drops.push(value);
    }
  }
  return { keeps, drops };
};

describe("zm's SharedLink cases (zm-7amz.5.20)", () => {
  it("reads the plain literals of the Go test", () => {
    const sample = [
      "\tkeeps := [][2]string{",
      '\t\t{"https://Example.com./a", "https://example.com/a"},',
      '\t\t{share + "#" + token, share + "#" + token},',
      "\t}",
      "\tdrops := []string{",
      '\t\t"http://example.com/a", "https://a" + strings.Repeat("a", 3), "x\\ny", "",',
      "\t}",
    ].join("\n");
    assert.deepEqual(readGoLinkCases(sample), {
      keeps: [["https://Example.com./a", "https://example.com/a"]],
      drops: ["http://example.com/a", "x\ny", ""],
    });
  });

  // Run with ZM_DESKLINK_TEST=<zm source>/internal/orchapi/desklink_test.go. Unset, the
  // sample above is all that runs: Z3's CI has no zm checkout.
  const goFile = process.env.ZM_DESKLINK_TEST;
  it.effect.runIf(goFile !== undefined)("agrees with every plain case in zm's Go test", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cases = readGoLinkCases(yield* fs.readFileString(goFile ?? ""));
      assert.isAbove(cases.keeps.length, 5);
      assert.isAbove(cases.drops.length, 20);
      for (const [input, kept] of cases.keeps) assert.equal(sharedLink(input), kept, input);
      for (const input of cases.drops) {
        if (!FOLDED_HERE.has(input)) assert.isNull(sharedLink(input), JSON.stringify(input));
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
