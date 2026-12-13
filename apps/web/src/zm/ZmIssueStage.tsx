import type { ScopedThreadRef } from "@t3tools/contracts";
import { X } from "lucide-react";
import { useEffect } from "react";
import { flushSync } from "react-dom";

import { Button } from "~/components/ui/button";

import {
  closeIssueWhenComposerChanges,
  closeIssueWhenFindOpens,
  closeIssuesWhenSheetLayoutStarts,
  closeStagedIssue,
  stageIssue,
  useStagedIssue,
} from "./zmIssueNav";
import { ZmIssueContent } from "./ZmIssueTab";

/**
 * The chat area's issue page: an issue opened from an issue list covers the conversation until
 * it is closed here, by Escape, or by clicking its row again. Renders nothing otherwise.
 * ChatView makes the covered canvas inert (`useIssueCoversChat`), so it takes no focus or input.
 */
export function ZmIssueStage(props: {
  readonly threadRef: ScopedThreadRef;
  readonly focusComposer: () => void;
}) {
  const id = useStagedIssue(props.threadRef);
  const open = id !== undefined;
  const { threadRef, focusComposer } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the thread find store for as long as the chat shows
  useEffect(closeIssueWhenFindOpens, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the window width for as long as the chat shows
  useEffect(closeIssuesWhenSheetLayoutStarts, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the composer stores while an issue covers the chat
  useEffect(() => {
    if (!open) return undefined;
    return closeIssueWhenComposerChanges(threadRef, () => {
      const active = document.activeElement;
      if (active !== document.body && !active?.closest("[data-zm-issue-stage]")) return;
      // Focus would drop to the body as the issue unmounts; next frame the composer is not inert.
      window.requestAnimationFrame(focusComposer);
    });
  }, [open, threadRef, focusComposer]);
  return id === undefined ? null : <Stage {...props} id={id} />;
}

function Stage(props: {
  readonly threadRef: ScopedThreadRef;
  readonly focusComposer: () => void;
  readonly id: string;
}) {
  const close = () => {
    // Sync, so the chat is no longer inert when focus moves back to it.
    flushSync(() => closeStagedIssue(props.threadRef));
    const row = document.querySelector<HTMLElement>(
      `[data-issue-row][data-issue-id="${CSS.escape(props.id)}"]`,
    );
    // checkVisibility is missing before Safari 17.4.
    if (
      row &&
      !row.closest("[inert]") &&
      (row.checkVisibility?.({ visibilityProperty: true }) ?? row.getClientRects().length > 0)
    ) {
      row.focus();
    } else {
      props.focusComposer();
    }
  };

  return (
    <section
      tabIndex={-1}
      aria-label={`Issue ${props.id}`}
      data-zm-issue-stage
      className="absolute inset-0 z-30 flex min-h-0 flex-col bg-background outline-none"
      // The chat's drop target is beneath: refuse drops so the browser does not open the file.
      onDragOver={(event) => {
        if (event.defaultPrevented) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "none";
      }}
      onDrop={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        const target = event.target;
        // Popups portal out of this element; fields keep Escape to cancel their edit.
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          !(target instanceof HTMLElement) ||
          !event.currentTarget.contains(target) ||
          target.closest("input, textarea, [contenteditable=true]")
        ) {
          return;
        }
        event.preventDefault();
        close();
      }}
    >
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label="Close issue"
        aria-keyshortcuts="Escape"
        className="absolute top-2 right-2 z-10"
        onClick={close}
      >
        <X />
      </Button>
      <div className="mx-auto flex min-h-0 w-full max-w-(--chat-content-max-width) flex-1 flex-col">
        <ZmIssueContent
          key={props.id}
          environmentId={props.threadRef.environmentId}
          threadRef={props.threadRef}
          visible
          surfaceKey={props.id}
          onOpenIssue={(next) => stageIssue(props.threadRef, next)}
        />
      </div>
    </section>
  );
}
