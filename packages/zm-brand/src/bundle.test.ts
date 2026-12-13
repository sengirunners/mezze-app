// oxlint-disable effecttsgo/node-builtin-import -- builds a throwaway bundle on disk.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "vite-plus/test";

import { rebrandDesktopBundles } from "./bundle.ts";

it("rebrands only bundle text that maps to rebranded workspace source", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-bundle-"));
  const dist = NodePath.join(root, "apps/server/dist");
  NodeFS.mkdirSync(dist, { recursive: true });
  const lines = [
    'const a = "T3 Code server";',
    'const b = "T3 vendored";',
    'const c = "T3 Code originator";',
    'const d = "unmapped T3";',
  ];
  NodeFS.writeFileSync(NodePath.join(dist, "bin.mjs"), lines.join("\n"));
  // One segment per line, at column 10 where each string starts; line 4 has no mapping.
  NodeFS.writeFileSync(
    NodePath.join(dist, "bin.mjs.map"),
    JSON.stringify({
      version: 3,
      sources: [
        "../src/ws.ts",
        "../../../node_modules/.pnpm/dep/node_modules/dep/index.js",
        "../src/provider/CodexProvider.ts",
      ],
      names: [],
      mappings: "UAAA;UCAA;UCAA;",
    }),
  );

  expect(rebrandDesktopBundles(root)).toEqual(["apps/server/dist/bin.mjs"]);
  expect(NodeFS.readFileSync(NodePath.join(dist, "bin.mjs"), "utf8").split("\n")).toEqual([
    'const a = "Z3 Code server";',
    'const b = "T3 vendored";',
    'const c = "T3 Code originator";',
    'const d = "unmapped T3";',
  ]);
  NodeFS.rmSync(root, { recursive: true, force: true });
});
