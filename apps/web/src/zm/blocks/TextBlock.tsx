import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import type { TextBlock as TextBlockData } from "@t3tools/zm-client/deskBlocks";

import { safeHref } from "./format";

function NoteLink(props: React.ComponentProps<"a">) {
  const safe = props.href === undefined ? undefined : safeHref(props.href);
  return safe === undefined ? (
    <span>{props.children}</span>
  ) : (
    <a
      href={safe}
      target="_blank"
      rel="noopener noreferrer"
      className="underline underline-offset-2"
    >
      {props.children}
    </a>
  );
}

const COMPONENTS = { a: NoteLink };
const REMARK_PLUGINS = [remarkGfm];
// A shared note is another person's text: no raw HTML, no images, only http(s) links.
const DISALLOWED = ["img"];

/** A job's note ("what we found"), as Markdown, up to 4 KiB. */
export function TextBlock(props: { block: TextBlockData }) {
  return (
    <div className="flex flex-col gap-2 text-sm leading-relaxed [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_code]:rounded-xs [&_code]:bg-muted [&_code]:px-1 [&_code]:text-xs [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-medium [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5">
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        skipHtml
        disallowedElements={DISALLOWED}
        components={COMPONENTS}
      >
        {props.block.markdown}
      </ReactMarkdown>
    </div>
  );
}
