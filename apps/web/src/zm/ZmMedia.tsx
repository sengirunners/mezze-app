import type { EnvironmentId } from "@t3tools/contracts";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import {
  attachmentMedia,
  attachmentUrlsInputs,
  type ZmMediaItem,
  type ZmShownAttachment,
} from "@t3tools/zm-client/briefs";
import type { MediaLink } from "@t3tools/zm-client/media";
import type { ZmIssueAttachmentUrlsInput } from "@t3tools/zm-client/schema";
import * as Option from "effect/Option";
import { AppWindow, ExternalLink, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ExpandedImageDialog } from "~/components/chat/ExpandedImageDialog";
import type {
  ExpandedImageItem,
  ExpandedImagePreview,
} from "~/components/chat/ExpandedImagePreview";
import { Button } from "~/components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { cn } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { useEnvironmentQuery } from "~/state/query";
import { usePreparedConnection } from "~/state/session";

import { zmIssueAttachmentUrls } from "./state";

type Opened =
  | { readonly kind: "gallery"; readonly preview: ExpandedImagePreview }
  | { readonly kind: "html"; readonly item: ZmMediaItem }
  | null;

const expanded = (item: ZmMediaItem): ExpandedImageItem =>
  item.kind === "video"
    ? { src: item.src, name: item.name, type: "video", autoPlay: false }
    : { src: item.src, name: item.name };

const openInBrowser = (url: string) => {
  void readLocalApi()
    ?.shell.openExternal(url)
    .catch(() => undefined);
};

/**
 * Images, HTML mockups and videos as a row of tiles. Images and videos open in the media gallery,
 * a mockup in a scripts-only sandboxed frame; nothing but image thumbnails loads before a click.
 */
function ZmMediaStrip(props: { items: ReadonlyArray<ZmMediaItem>; size: "thumb" | "full" }) {
  const [opened, setOpened] = useState<Opened>(null);
  const gallery = props.items.filter((item) => item.kind !== "html");
  const open = (item: ZmMediaItem) =>
    setOpened(
      item.kind === "html"
        ? { kind: "html", item }
        : {
            kind: "gallery",
            preview: { images: gallery.map(expanded), index: gallery.indexOf(item) },
          },
    );
  const thumb = props.size === "thumb";
  return (
    <>
      <div className={cn("flex gap-2", thumb ? "flex-wrap" : "flex-col items-start")}>
        {props.items.map((item) => (
          <button
            key={item.src}
            type="button"
            aria-label={`Open ${item.name}`}
            className="cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-ring"
            onClick={() => open(item)}
          >
            {item.kind === "image" ? (
              <img
                src={item.src}
                alt={item.name}
                loading="lazy"
                decoding="async"
                className={cn(
                  "rounded-md border bg-muted object-contain",
                  thumb ? "h-14 w-20" : "max-h-96 w-full",
                )}
              />
            ) : (
              <span
                className={cn(
                  "flex items-center justify-center gap-1.5 rounded-md border bg-muted text-muted-foreground text-xs hover:text-foreground",
                  thumb ? "h-14 w-20 flex-col" : "h-9 px-3",
                )}
              >
                {item.kind === "html" ? (
                  <AppWindow className="size-4" />
                ) : (
                  <Play className="size-4" />
                )}
                <span className="max-w-full truncate px-1">{item.name}</span>
              </span>
            )}
          </button>
        ))}
      </div>
      {opened?.kind === "gallery" ? (
        <ExpandedImageDialog preview={opened.preview} onClose={() => setOpened(null)} />
      ) : opened?.kind === "html" ? (
        <ZmHtmlDialog item={opened.item} guard onClose={() => setOpened(null)} />
      ) : null}
    </>
  );
}

function ZmHtmlDialog(props: {
  item: ZmMediaItem;
  guard: boolean;
  browserUrl?: string;
  onClose: () => void;
}) {
  const [loads, setLoads] = useState(0);
  // Navigation is outside CSP's reach: a page that loads a second document is unmounted.
  const left = props.guard && loads > 1;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="h-[min(88vh,60rem)] max-w-6xl overflow-hidden">
        <div className="flex items-center gap-2 border-b py-2 ps-4 pe-12">
          <DialogTitle className="min-w-0 flex-1">{props.item.name}</DialogTitle>
          <Button
            size="xs"
            variant="outline"
            onClick={() => openInBrowser(props.browserUrl ?? props.item.src)}
          >
            <ExternalLink />
            Open in browser
          </Button>
        </div>
        {left ? (
          <p role="alert" className="m-auto p-6 text-muted-foreground text-sm">
            This mockup tried to leave its page.
          </p>
        ) : (
          // No allow-same-origin: the page runs with an opaque origin, never as Z3.
          <iframe
            src={props.item.src}
            title={props.item.name}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            className="min-h-0 flex-1 border-0 bg-white"
            onLoad={() => setLoads((count) => count + 1)}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

const hostOf = (src: string) => {
  try {
    return new URL(src).host;
  } catch {
    return src;
  }
};

/** A link in a message as one compact tile; nothing loads until it is clicked. */
export function ZmLinkTile(props: { media: MediaLink }) {
  const { kind, src, page, open } = props.media;
  const [shown, setShown] = useState(false);
  const host = hostOf(page);
  const label = kind === "video" ? "Play video" : "Open page";
  return (
    <>
      <button
        type="button"
        aria-label={`${label} from ${host}`}
        className="mt-1 flex max-w-full cursor-pointer items-center gap-1.5 self-start rounded-md border bg-muted px-2.5 py-1.5 text-muted-foreground text-xs hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => (open === "browser" ? openInBrowser(page) : setShown(true))}
      >
        {kind === "video" ? <Play className="size-3.5" /> : <AppWindow className="size-3.5" />}
        <span className="font-medium">{label}</span>
        <span className="min-w-0 truncate">{host}</span>
      </button>
      {shown && kind === "html" ? (
        <ZmHtmlDialog
          item={{ kind, src, name: host }}
          browserUrl={page}
          guard={false}
          onClose={() => setShown(false)}
        />
      ) : shown ? (
        <ZmLinkVideoDialog src={src} page={page} host={host} onClose={() => setShown(false)} />
      ) : null}
    </>
  );
}

function ZmLinkVideoDialog(props: {
  src: string;
  page: string;
  host: string;
  onClose: () => void;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="max-w-4xl overflow-hidden">
        <div className="flex items-center gap-2 border-b py-2 ps-4 pe-12">
          <DialogTitle className="min-w-0 flex-1">{props.host}</DialogTitle>
          <Button size="xs" variant="outline" onClick={() => openInBrowser(props.page)}>
            <ExternalLink />
            Open in browser
          </Button>
        </div>
        {failed ? (
          <p role="alert" className="m-auto p-6 text-muted-foreground text-sm">
            Couldn't play this here. Use Open in browser.
          </p>
        ) : (
          <video
            src={props.src}
            controls
            autoPlay={false}
            preload="metadata"
            className="max-h-[75vh] w-full bg-black"
            onError={() => setFailed(true)}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

/**
 * A work item's images and mockups through Z3's signed route. With `whenVisible`, links are not
 * signed until the strip scrolls into view, so a long Decisions list asks only for what shows.
 */
export function ZmAttachmentStrip(props: {
  environmentId: EnvironmentId;
  issueId: string;
  attachments: ReadonlyArray<ZmShownAttachment>;
  size: "thumb" | "full";
  whenVisible?: boolean;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(props.whenVisible !== true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- IntersectionObserver defers signing links until the card scrolls into view
  useEffect(() => {
    const element = anchor.current;
    if (visible || !element) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible]);
  const connection = usePreparedConnection(props.environmentId);
  const inputs = attachmentUrlsInputs(props.issueId, props.attachments);
  const signed = (input: ZmIssueAttachmentUrlsInput | null) =>
    visible && input ? zmIssueAttachmentUrls({ environmentId: props.environmentId, input }) : null;
  const images = useEnvironmentQuery(signed(inputs.images));
  const pages = useEnvironmentQuery(signed(inputs.pages));
  const httpBaseUrl = Option.isSome(connection) ? connection.value.httpBaseUrl : null;
  const links = [...(images.data ?? []), ...(pages.data ?? [])];
  const items =
    httpBaseUrl !== null
      ? attachmentMedia(props.attachments, links, (url) => resolveAssetUrl(httpBaseUrl, url))
      : [];
  const failed = Boolean(images.failure || pages.failure);
  const loading =
    (inputs.images !== null && images.data === null && !images.failure) ||
    (inputs.pages !== null && pages.data === null && !pages.failure);
  return (
    // Holds a thumbnail's height until the links arrive, so the card does not jump.
    <div
      ref={anchor}
      className={cn("flex flex-col gap-1", props.size === "thumb" && loading && "min-h-14")}
    >
      {items.length > 0 ? <ZmMediaStrip items={items} size={props.size} /> : null}
      {failed ? <p className="text-muted-foreground text-xs">Couldn't load attachments.</p> : null}
    </div>
  );
}
