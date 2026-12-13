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
import { videoMimeType } from "@t3tools/shared/video";
import * as Option from "effect/Option";
import { Image } from "expo-image";
import { useState } from "react";
import { Linking, Modal, Pressable, ScrollView, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { cn } from "../lib/cn";
import { SymbolView } from "../components/ui/AppSymbol";
import { AppText as Text } from "../components/ui/AppText";
import { FilePreviewModal } from "../components/ui/FilePreviewModal";
import type { FilePreviewItem } from "../components/ui/FilePreviewModal.types";
import { SheetHeader } from "../components/ui/SheetHeader";
import { VideoPreviewModal } from "../components/ui/VideoPreviewModal";
import { useEnvironmentQuery } from "../state/query";
import { usePreparedConnection } from "../state/session";
import { zmIssueAttachmentUrls } from "./state";

const imageItem = (item: ZmMediaItem): FilePreviewItem => ({
  kind: "image",
  uri: item.src,
  name: item.name,
});

/**
 * Images, HTML mockups and videos as a row of tiles. Images open in the gallery, a mockup in a
 * web view held to its one URL, a video in the player; only image thumbnails load before a tap.
 */
function ZmMediaStrip(props: { readonly items: ReadonlyArray<ZmMediaItem> }) {
  const [opened, setOpened] = useState<ZmMediaItem | null>(null);
  const images = props.items.filter((item) => item.kind === "image");
  const close = () => setOpened(null);
  return (
    <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View className="flex-row gap-2">
          {props.items.map((item) => (
            <Pressable
              key={item.src}
              accessibilityRole="button"
              accessibilityLabel={`Open ${item.name}`}
              onPress={() => setOpened(item)}
              className="h-20 w-28 items-center justify-center gap-1 overflow-hidden rounded-xl border border-border bg-subtle"
            >
              {item.kind === "image" ? (
                <Image
                  source={
                    item.cacheKey ? { uri: item.src, cacheKey: item.cacheKey } : { uri: item.src }
                  }
                  cachePolicy="memory"
                  accessibilityLabel={item.name}
                  contentFit="cover"
                  accessibilityIgnoresInvertColors
                  style={{ width: "100%", height: "100%" }}
                />
              ) : (
                <>
                  <SymbolView
                    name={item.kind === "html" ? "globe" : "play"}
                    size={20}
                    tintColorClassName="accent-icon-muted"
                    type="monochrome"
                  />
                  <Text textRole="footnote" numberOfLines={1} className="text-foreground-muted">
                    {item.name}
                  </Text>
                </>
              )}
            </Pressable>
          ))}
        </View>
      </ScrollView>
      {opened?.kind === "image" ? (
        <FilePreviewModal
          source={{ ...imageItem(opened), gallery: images.map(imageItem) }}
          onRequestClose={close}
        />
      ) : opened?.kind === "video" ? (
        <VideoPreviewModal
          source={{
            type: "media",
            name: opened.name,
            uri: opened.src,
            mimeType: videoMimeType({ name: opened.src, mimeType: "" }) ?? "video/mp4",
          }}
          onRequestClose={close}
        />
      ) : opened?.kind === "html" ? (
        <ZmHtmlSheet item={opened} onClose={close} />
      ) : null}
    </>
  );
}

const withoutHash = (url: string) => url.split("#", 1)[0];

const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/**
 * With `browserUrl` set (an external link) the page may load subframes and navigate within its own
 * origin; without it (a signed mockup) the sheet is held to its one URL.
 */
function ZmHtmlSheet(props: {
  readonly item: ZmMediaItem;
  readonly browserUrl?: string;
  readonly onClose: () => void;
}) {
  const { src, name } = props.item;
  const external = props.browserUrl !== undefined;
  const [blocked, setBlocked] = useState(false);
  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={props.onClose}
    >
      <SafeAreaProvider style={{ flex: 1 }}>
        <SafeAreaView edges={["top"]} className="flex-1 bg-screen">
          <SheetHeader
            presentation="inline"
            title={name}
            onClose={props.onClose}
            actions={[
              {
                icon: "safari",
                accessibilityLabel: "Open in browser",
                onPress: () => void Linking.openURL(props.browserUrl ?? src),
              },
            ]}
          />
          {blocked ? (
            <View className="flex-1 items-center justify-center p-6">
              <Text textRole="body" className="text-center text-foreground-muted">
                This page tried to leave itself, so it was stopped. Use Open in browser.
              </Text>
            </View>
          ) : (
            <WebView
              source={{ uri: src }}
              originWhitelist={["*"]}
              setSupportMultipleWindows={false}
              onShouldStartLoadWithRequest={(request) => {
                const allowed = external
                  ? request.isTopFrame === false ||
                    request.url.startsWith("about:") ||
                    withoutHash(request.url) === withoutHash(src) ||
                    originOf(request.url) === originOf(src)
                  : request.url === src || request.url.startsWith("about:");
                if (!allowed) setBlocked(true);
                return allowed;
              }}
              style={{ flex: 1, backgroundColor: "white" }}
            />
          )}
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}

const hostOf = (src: string) => {
  try {
    return new URL(src).host;
  } catch {
    return src;
  }
};

/** A link in a message as one compact tile; nothing loads until it is tapped. */
export function ZmLinkTile(props: { readonly media: MediaLink; readonly mine: boolean }) {
  const { kind, src, page, open } = props.media;
  const [opened, setOpened] = useState(false);
  const host = hostOf(page);
  const label = kind === "video" ? "Play video" : "Open page";
  const close = () => setOpened(false);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label} from ${host}`}
        onPress={() => (open === "browser" ? void Linking.openURL(page) : setOpened(true))}
        className={cn(
          "max-w-full flex-row items-center gap-2 rounded-xl border border-border bg-subtle px-3 py-2",
          props.mine ? "self-end" : "self-start",
        )}
      >
        <SymbolView
          name={kind === "html" ? "globe" : "play"}
          size={16}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
        <Text textRole="footnote" numberOfLines={1} className="shrink text-foreground-muted">
          {label} · {host}
        </Text>
      </Pressable>
      {opened && kind === "video" ? (
        <VideoPreviewModal
          source={{
            type: "media",
            name: host,
            uri: src,
            mimeType: videoMimeType({ name: new URL(src).pathname, mimeType: "" }) ?? "video/mp4",
          }}
          onRequestClose={close}
        />
      ) : opened ? (
        <ZmHtmlSheet item={{ kind, src, name: host }} browserUrl={page} onClose={close} />
      ) : null}
    </>
  );
}

/** A work item's images and mockups through the Mac's signed route; never kept on disk. */
export function ZmAttachmentStrip(props: {
  readonly environmentId: EnvironmentId;
  readonly issueId: string;
  readonly attachments: ReadonlyArray<ZmShownAttachment>;
}) {
  const connection = usePreparedConnection(props.environmentId);
  const inputs = attachmentUrlsInputs(props.issueId, props.attachments);
  const signed = (input: ZmIssueAttachmentUrlsInput | null) =>
    input ? zmIssueAttachmentUrls({ environmentId: props.environmentId, input }) : null;
  const images = useEnvironmentQuery(signed(inputs.images));
  const pages = useEnvironmentQuery(signed(inputs.pages));
  const httpBaseUrl = Option.isSome(connection) ? connection.value.httpBaseUrl : null;
  const links = [...(images.data ?? []), ...(pages.data ?? [])];
  const items =
    httpBaseUrl !== null
      ? attachmentMedia(props.attachments, links, (url) => resolveAssetUrl(httpBaseUrl, url))
      : [];
  const failed = Boolean(images.failure || pages.failure);
  return (
    <>
      {items.length > 0 ? <ZmMediaStrip items={items} /> : null}
      {failed ? (
        <Text textRole="footnote" className="text-foreground-muted">
          Couldn't load attachments.
        </Text>
      ) : null}
    </>
  );
}
