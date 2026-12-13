import type { ScopedThreadRef } from "@t3tools/contracts";
import type { ZmTeamMail } from "@t3tools/zm-client/schema";
import { messageParts } from "@t3tools/zm-client/teamChat";
import { Fragment, useState } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";

import { zmThread } from "../state";
import { ZmLinkTile } from "../ZmMedia";
import { openIssueTab } from "../ZmIssueLine";
import type { RoomContext, Tone } from "./roomContext";

// Nudges can run long; people's messages show in full up to the server's preview.
const NUDGE_CLAMP_CHARS = 220;

export function Body(props: {
  mail: ZmTeamMail;
  tone: Tone;
  room: Pick<RoomContext, "prefixes" | "threadRef" | "environmentId">;
}) {
  const { mail, room } = props;
  const [expanded, setExpanded] = useState(false);
  const full = useEnvironmentQuery(
    expanded && mail.clipped
      ? zmThread({ environmentId: room.environmentId, input: { id: mail.id } })
      : null,
  );
  const body = full.data?.mail.find((entry) => entry.id === mail.id)?.body ?? mail.body;
  const clamped = props.tone === "nudge" && !expanded && mail.body.length > NUDGE_CLAMP_CHARS;
  const more = !expanded && (mail.clipped === true || clamped);
  const parts = messageParts(body, room.prefixes);
  const tiles = parts.flatMap((part) =>
    part.kind === "url" && part.media ? [{ at: part.at, media: part.media }] : [],
  );
  return (
    <>
      <p className={cn("whitespace-pre-wrap wrap-anywhere text-sm", clamped && "line-clamp-3")}>
        {parts.map((part) => {
          if (part.kind === "text") return <Fragment key={part.at}>{part.text}</Fragment>;
          if (part.kind === "issue") {
            return <IssueLink key={part.at} id={part.id} threadRef={room.threadRef} />;
          }
          return (
            <a
              key={part.at}
              href={part.url}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2"
            >
              {part.url}
            </a>
          );
        })}
      </p>
      {tiles.map((tile) => (
        <ZmLinkTile key={tile.at} media={tile.media} />
      ))}
      {more ? (
        <button
          type="button"
          className="cursor-pointer self-start text-xs underline-offset-2 opacity-80 hover:underline"
          onClick={() => setExpanded(true)}
        >
          Show more
        </button>
      ) : null}
    </>
  );
}

function IssueLink(props: { id: string; threadRef: ScopedThreadRef; className?: string }) {
  const openIssue = openIssueTab;
  return (
    <button
      type="button"
      className={cn("cursor-pointer underline underline-offset-2", props.className)}
      onClick={() => openIssue(props.threadRef, props.id)}
    >
      {props.id}
    </button>
  );
}
