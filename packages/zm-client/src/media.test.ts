import { describe, expect, it } from "vite-plus/test";

import { mediaLink } from "./media.ts";

const ID = "0b9d6a52-3f1e-4c7a-9a55-1d2f3a4b5c6d";
const summary = (url: string) => {
  const link = mediaLink(url);
  return link && `${link.kind}:${link.open}:${link.src}`;
};

describe("mediaLink", () => {
  it.each([
    ["https://x.test/a/b.mp4", "video:inline:https://x.test/a/b.mp4"],
    ["https://x.test/a/B.WEBM?sig=1#t=3", "video:inline:https://x.test/a/B.WEBM?sig=1#t=3"],
    ["http://x.test/clip.mov", "video:browser:http://x.test/clip.mov"],
    ["https://x.test/deck/index.html", "html:inline:https://x.test/deck/index.html"],
    ["https://x.test/page.htm?x=1", "html:inline:https://x.test/page.htm?x=1"],
    ["http://x.test/page.html", "html:browser:http://x.test/page.html"],
    [
      `https://w.test/s/${ID}#tok`,
      `video:inline:https://w.test/api/v1/shares/${ID}/media?token=tok`,
    ],
    [`https://w.test/s/${ID}`, `video:browser:https://w.test/s/${ID}`],
    [`http://w.test/s/${ID}#tok`, `video:browser:http://w.test/s/${ID}#tok`],
    ["https://x.test/mp4", null],
    ["https://x.test/report.pdf", null],
    ["https://x.test/s/not-a-share", null],
    ["https://x.test/?file=a.mp4", null],
    ["ftp://x.test/a.mp4", null],
    ["not a url", null],
  ])("%s", (url, expected) => {
    expect(summary(url)).toBe(expected);
  });
});
