import { describe, expect, it } from "vite-plus/test";

import { PRIVATE_ONLY } from "./publish-paths.ts";
import {
  hunkLines,
  GENERIC_RULES,
  NAMES_FILE,
  parseAllow,
  parseNames,
  scanFile,
  scanTree,
  type Line,
} from "./public-scan.ts";

const lines = (...text: string[]): ReadonlyArray<Line> =>
  text.map((value, index) => ({ number: index + 1, text: value }));
const rulesHit = (text: string, file = "src/a.ts") =>
  scanFile(file, lines(text), GENERIC_RULES, []).map((hit) => hit.rule);

describe("generic rules", () => {
  it("flags a personal address, a real home, a tailnet, an account's worker and a documented secret", () => {
    expect(rulesHit("mail pat@gmail.com, pat@yahoo.co.uk, pat@duck.com")).toEqual([
      "personal-email",
      "personal-email",
      "personal-email",
    ]);
    expect(rulesHit(`whsec_${"a1B2".repeat(6)}`)).toEqual(["secret"]);
    expect(rulesHit('"cwd": "\\/home\\/pat\\/x"')).toEqual(["home-path"]);
    expect(rulesHit('cwd: "/home/pat/work"')).toEqual(["home-path"]);
    expect(rulesHit("host a.tailab12cd.ts.net, b.tabby-cat.ts.net")).toEqual([
      "tailnet-name",
      "tailnet-name",
    ]);
    expect(rulesHit("peer 100.101.102.103")).toEqual(["tailnet-ip"]);
    expect(rulesHit("see file:///home/pat/x and C:\\Users\\pat\\x")).toEqual([
      "home-path",
      "home-path",
    ]);
    expect(rulesHit("https://hub.acme-account.workers.dev/x")).toEqual(["workers-dev-account"]);
    expect(rulesHit(`token ghp_${"a1B2".repeat(9)}`)).toEqual(["secret"]);
    expect(rulesHit("-----BEGIN OPENSSH PRIVATE KEY-----")).toEqual(["secret"]);
  });

  it("leaves fixture values alone", () => {
    expect(rulesHit("noreply@gmail.com, ana@example.com")).toEqual([]);
    expect(rulesHit('cwd: "/Users/ana/work", "/home/user/x"')).toEqual([]);
    expect(rulesHit("a.tail1234.ts.net box.tail.ts.net 100.64.0.9")).toEqual([]);
    expect(rulesHit("https://x.example.workers.dev")).toEqual([]);
    expect(rulesHit("https://user:pass@example.test is documented, a token is not")).toEqual([
      "secret",
    ]);
  });

  it("reads the scanner's own files for names only", () => {
    const { rules } = parseNames("acme-corp");
    expect(
      scanFile(
        "packages/zm-fork/src/public-scan.test.ts",
        lines("pat@gmail.com acme-corp"),
        [...GENERIC_RULES, ...rules],
        [],
      ).map((hit) => hit.rule),
    ).toEqual(["private-name"]);
  });

  it("never prints the whole secret", () => {
    const [hit] = scanFile("a.ts", lines(`AKIA${"A".repeat(16)}`), GENERIC_RULES, []);
    expect(hit?.rule).toBe("secret");
  });
});

describe("names file", () => {
  it("is private-only, so the publish leaves it out", () => {
    expect(PRIVATE_ONLY.map((entry) => entry.path)).toContain(NAMES_FILE);
  });

  const source = [
    "# private",
    "acme-corp",
    "\\bpat\\b",
    "",
    "allow src/old.ts  # leaves later",
  ].join("\n");
  const { rules } = parseNames(source);

  it("matches a name case-insensitively in a line and in a path", () => {
    const hits = scanFile("docs/Acme-Corp.md", lines("ok", "ask Pat now"), rules, []);
    expect(hits.map((hit) => [hit.line, hit.match])).toEqual([
      [0, "Acme-Corp"],
      [2, "Pat"],
    ]);
  });

  it("lets an allow line cover a file, and reports an allow line nothing used", () => {
    const covered = { path: "src/old.ts", read: () => lines("acme-corp") };
    const clean = { path: "src/new.ts", read: () => lines("fine") };
    expect(scanTree([covered, clean], rules, parseNames(source).allow).hits).toEqual([]);
    expect(
      scanTree([clean], rules, parseNames(source).allow).unusedAllow.map((a) => a.glob),
    ).toEqual(["src/old.ts"]);
  });

  it("rejects an allow line without a reason", () => {
    expect(() => parseNames("allow src/old.ts")).toThrow(/reason/);
    expect(() => parseAllow("src/a.ts secret")).toThrow(/reason/);
  });
});

describe("hunkLines", () => {
  it("numbers the lines a hunk adds and never reads a line of text as a file header", () => {
    const diff = [
      "diff --git a/a.ts b/a.ts",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -3,0 +4,3 @@",
      "+one",
      "+++ two looks like a header",
      "+three",
      "@@ -9 +12 @@",
      "-old",
      "+new",
      "\\ No newline at end of file",
    ].join("\n");
    expect(hunkLines(diff)).toEqual([
      { number: 4, text: "one" },
      { number: 5, text: "++ two looks like a header" },
      { number: 6, text: "three" },
      { number: 12, text: "new" },
    ]);
    expect(hunkLines("Binary files a/x.png and b/x.png differ")).toEqual([]);
  });
});
