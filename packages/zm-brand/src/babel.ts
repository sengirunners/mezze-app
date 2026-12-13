import { isBrandedFile, rebrandText } from "./text.ts";

type TextPath<Node> = { readonly node: Node };
type BabelState = { readonly filename?: string };

const branded = (state: BabelState) =>
  state.filename !== undefined && isBrandedFile(state.filename);

const textVisitor = {
  StringLiteral(path: TextPath<{ value: string; extra?: unknown }>) {
    const value = rebrandText(path.node.value);
    if (value === path.node.value) return;
    path.node.value = value;
    // The generator prints `extra.raw` when present; drop it so the new value is printed.
    delete path.node.extra;
  },
  TemplateElement(path: TextPath<{ value: { raw: string; cooked?: string | null | undefined } }>) {
    const { raw, cooked } = path.node.value;
    const next = rebrandText(raw);
    if (next === raw) return;
    path.node.value = { raw: next, cooked: cooked == null ? cooked : rebrandText(cooked) };
  },
  JSXText(path: TextPath<{ value: string; extra?: unknown }>) {
    const value = rebrandText(path.node.value);
    if (value === path.node.value) return;
    path.node.value = value;
    delete path.node.extra;
  },
};

/**
 * Z3 branding for the phone app: Metro runs this Babel plugin over every module, and it applies
 * src/text.ts to string literals, template text and JSX text in workspace source.
 */
export default function z3BrandBabelPlugin() {
  return {
    name: "z3-brand",
    visitor: {
      // GT's precomputeMessages hashes a tagged template before Babel visits the text inside it,
      // so the whole file is rebranded on entry: the hash then matches the shown text, as on web.
      Program(path: { traverse(visitor: typeof textVisitor): void }, state: BabelState) {
        if (branded(state)) path.traverse(textVisitor);
      },
    },
  };
}
