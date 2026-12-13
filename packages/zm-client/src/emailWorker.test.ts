// oxlint-disable effecttsgo/node-builtin-import -- checks the worker's WebCrypto HMAC against Node's.
import * as NodeCrypto from "node:crypto";
import { describe, expect, it } from "vite-plus/test";

import {
  decodeHeaderWords,
  type EmailMessage,
  emailPost,
  handleEmail,
  MAX_TEXT_CHARS,
  messageText,
} from "./emailWorker.ts";

/** A byte string, as the worker reads the raw message: one char per byte. */
const bytes = (text: string) => String.fromCharCode(...new TextEncoder().encode(text));

const message = (headers: Record<string, string>, raw: string): EmailMessage => {
  const lower = new Map(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    from: "ops@example.com",
    to: "z3@example.com",
    headers: { get: (name) => lower.get(name.toLowerCase()) ?? null },
    raw: new Response(Uint8Array.from(raw, (char) => char.charCodeAt(0))).body!,
    rawSize: raw.length,
    forward: async () => undefined,
  };
};

const MULTIPART = [
  "From: Ops <ops@example.com>",
  "Subject: =?UTF-8?B?RGVwbG95IGZhaWxlZCDinJc=?=",
  'Content-Type: multipart/mixed; boundary="outer"',
  "",
  "preamble",
  "--outer",
  'Content-Type: multipart/alternative; boundary="inner"',
  "",
  "--inner",
  "Content-Type: text/html; charset=utf-8",
  "",
  "<p>HTML copy</p>",
  "--inner",
  "Content-Type: text/plain; charset=utf-8",
  "Content-Transfer-Encoding: quoted-printable",
  "",
  "The deploy of caf=C3=A9 failed at step 3, see the =",
  "log.",
  "--inner--",
  "--outer",
  "Content-Type: text/plain",
  "Content-Disposition: attachment; filename=log.txt",
  "",
  "attached log",
  "--outer--",
].join("\r\n");

describe("the Mezze email worker", () => {
  it("reads the first plain text part through nested multiparts, skipping attachments", () => {
    expect(messageText(bytes(MULTIPART))).toBe("The deploy of café failed at step 3, see the log.");
  });

  it("decodes 8-bit and base64 parts with their charset, and falls back to the HTML as text", () => {
    expect(messageText(bytes("Content-Type: text/plain; charset=utf-8\r\n\r\nNaïve ✓\r\n"))).toBe(
      "Naïve ✓",
    );
    const html = btoa("<div>Line one<br>Line &amp; two</div><style>p{}</style>");
    expect(
      messageText(
        `Content-Type: text/html\r\nContent-Transfer-Encoding: base64\r\n\r\n${html}\r\n`,
      ),
    ).toBe("Line one\nLine & two");
    expect(decodeHeaderWords("=?ISO-8859-1?Q?caf=E9_ok?=")).toBe("café ok");
  });

  it("threads a reply under the conversation's first message", () => {
    const reply = emailPost(
      message(
        {
          "Message-ID": "<c@example.com>",
          "In-Reply-To": "<b@example.com>",
          References: "<a@example.com> <b@example.com>",
          Subject: "Re: deploy",
        },
        "",
      ),
      "Content-Type: text/plain\r\n\r\nStill broken.",
    );
    expect(reply).toMatchObject({
      messageId: "c@example.com",
      inReplyTo: "b@example.com",
      thread: "a@example.com",
      subject: "Re: deploy",
      text: "Still broken.",
      truncated: false,
    });
    const first = emailPost(message({ "Message-ID": "<a@example.com>" }, ""), "");
    expect(first.thread).toBe("a@example.com");
  });

  it("posts the message signed the way the email preset checks, and caps the text", async () => {
    const long = "x".repeat(MAX_TEXT_CHARS + 10);
    const raw = `Content-Type: text/plain\r\n\r\n${long}`;
    const calls: Array<{ url: string; init: RequestInit }> = [];
    await handleEmail(
      message({ "Message-ID": "<a@example.com>", Subject: "Hi" }, raw),
      { Z3_HOOK_URL: "https://hooks.example/api/hooks/t/token", Z3_HOOK_SECRET: "s3cret" },
      (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(null, { status: 202 });
      }) as typeof fetch,
    );
    const [call] = calls;
    const body = String(call?.init.body);
    const headers = call?.init.headers as Record<string, string>;
    const expected = NodeCrypto.createHmac("sha256", "s3cret").update(body).digest("hex");
    expect(call?.url).toBe("https://hooks.example/api/hooks/t/token");
    expect(headers["x-z3-signature-256"]).toBe(`sha256=${expected}`);
    expect(JSON.parse(body)).toMatchObject({ messageId: "a@example.com", truncated: true });
    expect(JSON.parse(body).text).toHaveLength(MAX_TEXT_CHARS);
  });

  it("fails the delivery when Mezze refuses it", async () => {
    await expect(
      handleEmail(
        message({ "Message-ID": "<a@example.com>" }, "\r\n\r\nhello"),
        { Z3_HOOK_URL: "https://hooks.example/x", Z3_HOOK_SECRET: "s" },
        (async () => new Response(null, { status: 401 })) as typeof fetch,
      ),
    ).rejects.toThrow("Mezze answered 401");
  });
});
