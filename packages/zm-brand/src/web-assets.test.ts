// oxlint-disable effecttsgo/node-builtin-import -- brands a throwaway web build on disk.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "vite-plus/test";

import { T3_APP_LINK_FILES, writeZ3WebAssets } from "./web-assets.ts";

it("removes T3's app-link claims from a built web client", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-web-"));
  NodeFS.mkdirSync(NodePath.join(dir, ".well-known"));
  for (const name of T3_APP_LINK_FILES) NodeFS.writeFileSync(NodePath.join(dir, name), "{}");

  writeZ3WebAssets(dir);

  expect(T3_APP_LINK_FILES.filter((name) => NodeFS.existsSync(NodePath.join(dir, name)))).toEqual(
    [],
  );
  NodeFS.rmSync(dir, { recursive: true, force: true });
});
