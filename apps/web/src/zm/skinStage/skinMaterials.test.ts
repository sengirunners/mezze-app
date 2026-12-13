// oxlint-disable effecttsgo/node-builtin-import -- reads the stylesheet as text; ?raw CSS is empty under vitest.
import * as NodeFS from "node:fs";

import { ZM_SKIN_THEMES } from "@t3tools/shared/themePalettes";
import { describe, expect, it } from "vite-plus/test";

const css = NodeFS.readFileSync(new URL("./skinMaterials.css", import.meta.url), "utf8");

// The shared rules read these; one a skin leaves unset wipes the stock border, shadow or label.
const REQUIRED = [
  "texture",
  "card-border",
  "card-radius",
  "card-shadow",
  "bubble-border",
  "bubble-radius",
  "bubble-font",
  "bubble-tag",
  "composer-border",
  "composer-radius",
  "composer-shadow",
  "send-bg",
  "send-fg",
  "send-radius",
  "send-label",
  "toast-border",
  "toast-bar",
  "toast-radius",
  "select-bg",
  "select-fg",
  "stamp-font",
  "accent",
  "ok",
  "bad",
  "warn",
  "done",
  "failed",
  "approval",
  "input",
  "pick",
] as const;

describe("skin materials", () => {
  it("every skin sets every value the shared rules read", () => {
    for (const { id } of ZM_SKIN_THEMES) {
      const start = css.indexOf(`html[data-z3-skin-play="${id}"] {`);
      expect(start, id).toBeGreaterThan(-1);
      const block = css.slice(start, css.indexOf("\n}", start));
      for (const name of REQUIRED) expect(block, `${id} --z3m-${name}`).toContain(`--z3m-${name}:`);
    }
  });
});
