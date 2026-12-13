import { describe, expect, it } from "vite-plus/test";

import { rebrandSource } from "./source.ts";
import { isBrandedFile, rebrandText } from "./text.ts";

describe("rebrandText", () => {
  it.each([
    ["T3 Code (Beta)", "Z3 Code (Beta)"],
    ["Open T3 to refresh", "Open Z3 to refresh"],
    ["the T3 server's home", "the Z3 server's home"],
    [
      "Sign in to your T3 account to set up T3 Connect.",
      "Sign in to your T3 account to set up T3 Connect.",
    ],
    ["Install T3 Code for GitHub", "Install T3 Code for GitHub"],
    ["Send T3-Mode-Limit as runtime/interaction", "Send T3-Mode-Limit as runtime/interaction"],
    ["T3CODE_HOME t3code T3Wordmark", "T3CODE_HOME t3code T3Wordmark"],
  ])("%s", (input, expected) => {
    expect(rebrandText(input)).toBe(expected);
  });

  it("swaps the wordmark's T for a Z and keeps the 3 and the length", () => {
    const t3 =
      "M33.4509 93V47.56H15.5309V37H64.3309V47.56H46.4109V93H33.4509ZM86.7253 93.96C82.832";
    const z3 = rebrandText(t3);
    expect(z3).toMatch(/^M15\.53 37H64\.33V48L32\.5 82H64\.33V93H15\.53V82L47\.36 48H15\.53Z +M86/);
    expect(z3).toHaveLength(t3.length);
  });
});

describe("isBrandedFile", () => {
  it.each([
    ["apps/web/src/components/Sidebar.tsx", true],
    ["/repo/packages/client-runtime/src/connection/diagnosis.ts", true],
    ["apps/server/src/provider/CodexProvider.ts", false],
    ["apps/server/src/mcp/toolkits/orchestrator/tools.ts", false],
    ["packages/zm-brand/src/mobile.ts", false],
    ["apps/web/src/zm/ZmUsageBreakdown.tsx", false],
    ["node_modules/.pnpm/x/node_modules/x/index.js", false],
    ["apps/web/src/components/Sidebar.test.tsx", false],
  ])("%s", (file, expected) => {
    expect(isBrandedFile(file)).toBe(expected);
  });
});

describe("rebrandSource", () => {
  it("rewrites strings, templates and JSX text, not code, comments or regexes", () => {
    const code = [
      "// T3 stays in comments",
      "const T3 = { label: 'T3 Code' };",
      "const pattern = /T3 server/;",
      'export const View = () => <div aria-label="T3" title={`About T3 ${T3.label}`}>Welcome to T3 Code</div>;',
    ].join("\n");
    expect(rebrandSource(code, "View.tsx")).toBe(
      [
        "// T3 stays in comments",
        "const T3 = { label: 'Z3 Code' };",
        "const pattern = /T3 server/;",
        'export const View = () => <div aria-label="Z3" title={`About Z3 ${T3.label}`}>Welcome to Z3 Code</div>;',
      ].join("\n"),
    );
  });

  it("leaves text a caller keeps", () => {
    expect(rebrandSource('const a = "T3 Code";', "a.ts", () => true)).toBeNull();
  });
});
