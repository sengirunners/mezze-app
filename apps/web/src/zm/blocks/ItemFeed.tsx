import {
  ITEMS_SHOWN,
  itemKey,
  type FeedItem,
  type ItemsBlock,
  newestItems,
} from "@t3tools/zm-client/deskBlocks";
import { ImageIcon, LinkIcon, VideoIcon } from "lucide-react";

import { formatDay, safeHref } from "./format";

const KIND_ICON = { link: LinkIcon, video: VideoIcon, image: ImageIcon } as const;

function Item(props: { item: FeedItem }) {
  const { item } = props;
  const Icon = KIND_ICON[item.kind];
  const href = safeHref(item.url);
  return (
    <li className="flex min-w-0 items-baseline gap-2 text-sm">
      <Icon
        aria-label={item.kind}
        className="size-3.5 shrink-0 translate-y-0.5 text-muted-foreground"
      />
      <span className="flex min-w-0 flex-1 flex-col">
        {href === undefined ? (
          <span className="truncate">{item.title}</span>
        ) : (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="truncate underline-offset-2 hover:underline"
          >
            {item.title}
          </a>
        )}
        {item.note === undefined ? null : (
          <span className="truncate text-muted-foreground text-xs">{item.note}</span>
        )}
      </span>
      <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
        {formatDay(item.at)}
      </span>
    </li>
  );
}

/** The newest five, then everything else behind "Show all". Plain `details`: no state to keep. */
export function ItemFeed(props: { block: ItemsBlock }) {
  const items = newestItems(props.block);
  const rest = items.slice(ITEMS_SHOWN);
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-1.5">
        {items.slice(0, ITEMS_SHOWN).map((item) => (
          <Item key={itemKey(item)} item={item} />
        ))}
      </ul>
      {rest.length === 0 ? null : (
        <details className="group">
          <summary className="cursor-pointer text-muted-foreground text-xs hover:text-foreground">
            <span className="group-open:hidden">Show all {items.length}</span>
            <span className="hidden group-open:inline">Show fewer</span>
          </summary>
          <ul className="mt-1.5 flex flex-col gap-1.5">
            {rest.map((item) => (
              <Item key={itemKey(item)} item={item} />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
