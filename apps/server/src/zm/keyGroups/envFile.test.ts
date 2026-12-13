import { describe, expect, it } from "vite-plus/test";

import { parseEnvKeys } from "./envFile.ts";

describe("parseEnvKeys", () => {
  it("reads the pool and the single key in file order, tolerating dotenv noise", () => {
    const text = [
      "# keys",
      "",
      "OTHER=sk-ant-test-nope",
      'export ANTHROPIC_API_KEYS="sk-ant-test-aaaa, sk-ant-test-bbbb,,sk-ant-test-aaaa"',
      "ANTHROPIC_API_KEY='sk-ant-test-cccc'\r",
      "  ANTHROPIC_API_KEYS=sk-ant-test-dddd",
    ].join("\n");
    expect(parseEnvKeys(text)).toEqual([
      "sk-ant-test-aaaa",
      "sk-ant-test-bbbb",
      "sk-ant-test-cccc",
      "sk-ant-test-dddd",
    ]);
    expect(parseEnvKeys("# nothing\nFOO=bar")).toEqual([]);
  });
});
