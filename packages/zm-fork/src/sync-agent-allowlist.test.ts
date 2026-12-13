import { expect, it } from "vite-plus/test";

import { PLATFORM_ALLOWLISTS, staleAllowlists } from "./sync-agent-allowlist.ts";

it("keeps every platform allowlist in sync with packages/zm-fork/agents/allowed-commands.txt", () => {
  expect(staleAllowlists().map(({ path }) => path)).toEqual([]);
});

it("replaces only the Claude Bash rules and keeps the rest of the settings", () => {
  const [claude] = PLATFORM_ALLOWLISTS;
  const rendered = claude?.render(
    ["vp test run"],
    JSON.stringify({
      model: "opus",
      permissions: { allow: ["Bash(old:*)", "WebFetch(domain:t3.codes)"], deny: ["Read(.env)"] },
    }),
  );
  expect(JSON.parse(rendered ?? "")).toEqual({
    model: "opus",
    permissions: {
      allow: ["Bash(vp test run:*)", "WebFetch(domain:t3.codes)"],
      deny: ["Read(.env)"],
    },
  });
});
