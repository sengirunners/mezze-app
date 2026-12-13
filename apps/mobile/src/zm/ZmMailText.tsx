import type { MessagePart } from "@t3tools/zm-client/teamChat";
import { Linking } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { cn } from "../lib/cn";
import { ZmLinkTile } from "./ZmMedia";

/** A mail's words with its links and issue ids tappable. */
export function MailText(props: {
  parts: readonly MessagePart[];
  openIssue: (id: string) => void;
  className: string;
}) {
  return (
    <Text textRole="body" selectable className={props.className}>
      {props.parts.map((part) => {
        if (part.kind === "text") return part.text;
        if (part.kind === "issue") {
          return (
            <Text
              key={part.at}
              className={cn(props.className, "underline")}
              onPress={() => props.openIssue(part.id)}
            >
              {part.id}
            </Text>
          );
        }
        return (
          <Text
            key={part.at}
            className={cn(props.className, "underline")}
            onPress={() => void Linking.openURL(part.url)}
          >
            {part.url}
          </Text>
        );
      })}
    </Text>
  );
}

/** A tile for each image, video or page link in the mail. */
export function MailTiles(props: { parts: readonly MessagePart[]; mine: boolean }) {
  return props.parts.map((part) =>
    part.kind === "url" && part.media ? (
      <ZmLinkTile key={part.at} media={part.media} mine={props.mine} />
    ) : null,
  );
}
