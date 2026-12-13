import type { Element, Root } from "hast";
import { describe, expect, it } from "vite-plus/test";

import { wordsHast, type WordsHastOptions } from "~/markdown/wordsHast";
import { parseZmIssueHref } from "./rehypeZmIssueIds";

const ASSISTANT: WordsHastOptions = {
  math: false,
  breaks: false,
  escapeHtml: false,
  insights: false,
  extensions: {},
};

/** Each issue link's id and the element types it wraps. */
function issueLinks(markdown: string, extensions: WordsHastOptions["extensions"] = {}) {
  const tree = wordsHast(markdown, { ...ASSISTANT, extensions });

  const found: Array<[string, string]> = [];
  const walk = (node: Root | Element) => {
    if (node.type === "element" && node.tagName === "a") {
      const id = parseZmIssueHref(String(node.properties.href ?? ""));
      if (id !== null) {
        found.push([
          id,
          node.children
            .map((child) => (child.type === "element" ? child.tagName : child.type))
            .join(","),
        ]);
      }
    }
    for (const child of node.children) if (child.type === "element") walk(child);
  };
  walk(tree);
  return found;
}

describe("linkZmIssueIds", () => {
  it.each([
    [
      "Merged zm-eakh.2 and acme-zfymj.26.52.39.",
      [
        ["zm-eakh.2", "text"],
        ["acme-zfymj.26.52.39", "text"],
      ],
    ],
    ["See bd:sengi-r0e3s.28 now", [["sengi-r0e3s.28", "text"]]],
    ["<b>zm-eakh.2</b> after <br/> a break", [["zm-eakh.2", "text"]]],
    ["Closed acme-cykp3, then zm-hzbz.", [["acme-cykp3", "text"]]],
    ["A hyphenated slug: other-project-4kq2", [["other-project-4kq2", "text"]]],
    [
      "Inline `zm-eakh.2` and `bd:zm-eakh.16.47`",
      [
        ["zm-eakh.2", "code"],
        ["zm-eakh.16.47", "code"],
      ],
    ],
    [
      "**bold zm-x1y2** and _zm-eakh.5_",
      [
        ["zm-x1y2", "text"],
        ["zm-eakh.5", "text"],
      ],
    ],
  ])("links %j", (markdown, expected) => {
    expect(issueLinks(markdown)).toEqual(expected);
  });

  it.each([
    "zm-client and t3-skin and follow-up stay words",
    "`zm work show zm-eakh.2` is a command, not an id",
    "```\nzm-eakh.2 in a code block\n```",
    "[already a link zm-eakh.2](https://example.com)",
    "https://github.com/acme/zm-eakh.2/pull/3 and a/zm-eakh.2 path",
    "zm-eakh.2x and zm-eakh.2-old are not ids",
    "zm-x1y2.json and zm-eakh.2.ts are file names",
    '<a href="https://example.com">see zm-eakh.2</a>',
  ])("leaves %j", (markdown) => {
    expect(issueLinks(markdown)).toEqual([]);
  });

  it("leaves a saved file's Markdown inert", () => {
    expect(issueLinks("See zm-eakh.2 and `zm-eakh.2`", { inert: true })).toEqual([]);
  });
});
