import { parseSync } from "vite-plus";

import { mayHaveT3Text, rebrandText } from "./text.ts";

type Node = { readonly type: string; readonly start: number; readonly end: number };

const isTextNode = (node: Node & { readonly value?: unknown; readonly regex?: unknown }) =>
  node.type === "TemplateElement" ||
  node.type === "JSXText" ||
  (node.type === "Literal" && typeof node.value === "string" && node.regex === undefined);

function collectTextNodes(root: unknown, out: Node[]): void {
  const stack = [root];
  while (stack.length > 0) {
    const value = stack.pop();
    if (typeof value !== "object" || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) stack.push(item);
      continue;
    }
    const node = value as Node & Record<string, unknown>;
    if (typeof node.type === "string" && isTextNode(node)) {
      out.push(node);
      continue;
    }
    for (const key in node) if (key !== "parent") stack.push(node[key]);
  }
}

/** Whether any string, template or JSX text in the module matches `pattern`. */
export function hasText(code: string, filename: string, pattern: RegExp): boolean {
  const parsed = parseSync(filename, code);
  const nodes: Node[] = [];
  collectTextNodes(parsed.program, nodes);
  return nodes.some((node) => pattern.test(code.slice(node.start, node.end)));
}

/**
 * Rebrands the string, template and JSX text of one module. Returns null
 * when nothing changed or the module does not parse. `keepAt` vetoes a node by its start offset.
 */
export function rebrandSource(
  code: string,
  filename: string,
  keepAt?: (offset: number) => boolean,
  onEdit?: (start: number, end: number, replacement: string) => void,
): string | null {
  if (!mayHaveT3Text(code)) return null;
  const parsed = parseSync(filename, code);
  if (parsed.errors.length > 0) return null;
  const nodes: Node[] = [];
  collectTextNodes(parsed.program, nodes);
  nodes.sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const node of nodes) {
    const text = code.slice(node.start, node.end);
    if (!mayHaveT3Text(text) || keepAt?.(node.start)) continue;
    const next = rebrandText(text, (start, end, replacement) =>
      onEdit?.(node.start + start, node.start + end, replacement),
    );
    if (next === text) continue;
    out += code.slice(cursor, node.start) + next;
    cursor = node.end;
  }
  if (cursor === 0) return null;
  out += code.slice(cursor);
  return out;
}
