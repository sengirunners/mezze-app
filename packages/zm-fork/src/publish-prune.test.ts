// oxlint-disable effecttsgo/node-builtin-import -- edits real files in a temp directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { dropPatches, unusedPatches, withoutDependency } from "./publish-prune.ts";

describe("withoutDependency", () => {
  const manifest = [
    "{",
    '  "devDependencies": {',
    '    "@scope/a": "1.0.0",',
    '    "@scope/b": "catalog:",',
    '    "c": "2.0.0"',
    "  }",
    "}",
  ].join("\n");

  it("removes a middle and a last entry and leaves valid JSON", () => {
    expect(JSON.parse(withoutDependency(manifest, "@scope/b")).devDependencies).toEqual({
      "@scope/a": "1.0.0",
      c: "2.0.0",
    });
    expect(JSON.parse(withoutDependency(manifest, "c")).devDependencies).toEqual({
      "@scope/a": "1.0.0",
      "@scope/b": "catalog:",
    });
  });
});

describe("withoutDependency on a pruned or odd table", () => {
  it("leaves a manifest without the entry alone and keeps strings with `, }` untouched", () => {
    const manifest = '{\n  "name": "a, }b",\n  "scripts": {\n    "x": "1"\n  }\n}';
    expect(withoutDependency(manifest, "gone")).toBe(manifest);
  });
});

describe("unused patches", () => {
  it("reads the names pnpm lists and drops each from the workspace file and disk", () => {
    expect(
      unusedPatches("x patches were not used: @s/a@1.0.0, b@2.0.0-beta.1\n  help: remove"),
    ).toEqual(["@s/a@1.0.0", "b@2.0.0-beta.1"]);

    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "prune-"));
    NodeFS.mkdirSync(NodePath.join(root, "patches"));
    NodeFS.writeFileSync(NodePath.join(root, "patches/a.patch"), "");
    NodeFS.writeFileSync(NodePath.join(root, "patches/b.patch"), "");
    NodeFS.writeFileSync(
      NodePath.join(root, "pnpm-workspace.yaml"),
      [
        "patchedDependencies:",
        '  "@s/a@1.0.0": patches/a.patch',
        "  b@2.0.0: patches/b.patch",
        "",
      ].join("\n"),
    );
    expect(dropPatches(root, ["@s/a@1.0.0"])).toBe(1);
    expect(NodeFS.readFileSync(NodePath.join(root, "pnpm-workspace.yaml"), "utf8")).toBe(
      "patchedDependencies:\n  b@2.0.0: patches/b.patch\n",
    );
    expect(NodeFS.readdirSync(NodePath.join(root, "patches"))).toEqual(["b.patch"]);
    NodeFS.rmSync(root, { recursive: true });
  });
});
