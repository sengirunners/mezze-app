import { originalPositionFor, presortedDecodedMap, TraceMap } from "@jridgewell/trace-mapping";
import { expect, it } from "vite-plus/test";

import z3BrandBabelPlugin from "./babel.ts";
import { BrandEdits } from "./brand-map.ts";
import { rebrandSource } from "./source.ts";

it("keeps Vite and desktop positions across growing and shrinking replacements", () => {
  const code =
    'const emoji = "🧭 T3"; first(); const app = "T3 Code"; second();\nconst last = "T3"; third();';
  const edits = new BrandEdits();
  const result = rebrandSource(code, "app.ts", undefined, edits.record)!;
  const before = code.split("\n");
  const after = result.split("\n");
  const map = new TraceMap(edits.moduleMap("app.ts", code, result));
  const tokens = [["first", "second"], ["third"]];
  const raw = {
    version: 3 as const,
    names: ["test"],
    sources: ["src.ts"],
    mappings: tokens.map((row, line) =>
      row.map(
        (token) =>
          [before[line]!.indexOf(token), 0, line, before[line]!.indexOf(token), 0] as [
            number,
            number,
            number,
            number,
            number,
          ],
      ),
    ),
  };
  const desktop = new TraceMap({
    ...raw,
    mappings: edits.bundleMappings(presortedDecodedMap(raw), [0, before[0]!.length + 1]),
  });
  for (const [line, row] of tokens.entries()) {
    for (const token of row) {
      const pos = { line: line + 1, column: after[line]!.indexOf(token) };
      const original = { line: line + 1, column: before[line]!.indexOf(token) };
      expect(originalPositionFor(map, pos)).toMatchObject(original);
      expect(originalPositionFor(desktop, pos)).toEqual({
        ...original,
        source: "src.ts",
        name: "test",
      });
      expect(originalPositionFor(desktop, { ...pos, column: pos.column - 1 }).column).not.toBe(
        original.column,
      );
    }
  }
});

it("lets Babel regenerate raw text while keeping node locations and hosted names", () => {
  const value = { value: "Open T3 Code", extra: { raw: '"Open T3 Code"' }, start: 7 };
  const template = { value: { raw: "T3 and T3 Chat", cooked: "T3 and T3 Chat" } };
  const jsx = { value: "T3 Code for GitHub and T3" };
  z3BrandBabelPlugin().visitor.Program(
    {
      traverse(visitor) {
        visitor.StringLiteral({ node: value });
        visitor.TemplateElement({ node: template });
        visitor.JSXText({ node: jsx });
      },
    },
    { filename: "apps/mobile/src/View.tsx" },
  );
  expect(value).toEqual({ value: "Open Mezze", start: 7 });
  expect(template.value).toEqual({ raw: "Mezze and T3 Chat", cooked: "Mezze and T3 Chat" });
  expect(jsx.value).toBe("T3 Code for GitHub and Mezze");
});
