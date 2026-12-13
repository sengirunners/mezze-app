import { ISSUE_ID_HASH } from "@t3tools/zm-client/teamChat";
import type { Element, ElementContent, Root, RootContent } from "hast";

// The href a chat message's issue id carries to the renderer, which knows the projects.
const ZM_ISSUE_HREF_PROTOCOL = "zm-issue";

export const parseZmIssueHref = (href: string): string | null =>
  href.startsWith(`${ZM_ISSUE_HREF_PROTOCOL}:`)
    ? href.slice(ZM_ISSUE_HREF_PROTOCOL.length + 1)
    : null;

// Any slug, so the parse needs no project list; the renderer links only its projects' ids.
const ID = String.raw`[a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)*-${ISSUE_ID_HASH}`;
// Not a file name either: `zm-x1y2.json` is not followed by `.json`.
const IN_TEXT = new RegExp(String.raw`(?<![\w/.-])${ID}(?![\w/-]|\.\w)`, "g");
const WHOLE_CODE = new RegExp(String.raw`^(?:bd:)?(${ID})$`);

// Not inside a link already, and never in code blocks, raw HTML's code-like tags, math or controls.
const SKIP_TAGS = new Set(["a", "pre", "kbd", "script", "style", "svg", "button", "textarea"]);

const issueLink = (id: string, children: ElementContent[]): Element => ({
  type: "element",
  tagName: "a",
  properties: { href: `${ZM_ISSUE_HREF_PROTOCOL}:${id}` },
  children,
});

function splitText(value: string): ElementContent[] | null {
  const parts: ElementContent[] = [];
  let index = 0;
  for (const match of value.matchAll(IN_TEXT)) {
    if (match.index > index) parts.push({ type: "text", value: value.slice(index, match.index) });
    parts.push(issueLink(match[0], [{ type: "text", value: match[0] }]));
    index = match.index + match[0].length;
  }
  if (index === 0) return null;
  if (index < value.length) parts.push({ type: "text", value: value.slice(index) });
  return parts;
}

const textOf = (node: Element) =>
  node.children.length === 1 && node.children[0]?.type === "text" ? node.children[0].value : null;

function visit(node: Root | Element): void {
  const children: Array<RootContent> = [];
  for (const child of node.children) {
    if (child.type === "text") {
      children.push(...(splitText(child.value) ?? [child]));
    } else if (child.type === "element" && !SKIP_TAGS.has(child.tagName)) {
      if (child.tagName === "code") {
        const value = textOf(child);
        const id = value === null ? undefined : WHOLE_CODE.exec(value.trim())?.[1];
        children.push(id === undefined ? child : issueLink(id, [child]));
      } else {
        visit(child);
        children.push(child);
      }
    } else {
      children.push(child);
    }
  }
  node.children = children as Root["children"] & Element["children"];
}

/**
 * Marks issue-id shaped words (`zm-eakh.2`, `acme-zfymj.26.52.39`) and inline code that is exactly
 * one (`` `bd:zm-eakh.2` ``) as `zm-issue:` links, for the chat renderer to open in the Issues tab.
 * Runs on sanitized hast, so the sanitizer never sees the `zm-issue:` href.
 */
export function linkZmIssueIds(tree: Root): void {
  visit(tree);
}
