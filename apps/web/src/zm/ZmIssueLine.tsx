import type { ScopedThreadRef } from "@t3tools/contracts";
import { ChevronRight } from "lucide-react";

import { useRelativeTimeState } from "~/hooks/useRelativeTimeState";
import { cn } from "~/lib/utils";

import {
  closeStagedIssue,
  middleHidden,
  stagedIssue,
  stageIssue,
  useIsStagedIssue,
} from "./zmIssueNav";
import { type IssuePeekHandle, IssuePeekTrigger } from "./ZmIssuePeek";
import { type IssueRowModel, opensInTab, STATUS_LABELS } from "./zmIssues.logic";

export { openIssueTab, toggleIssue, ZM_ISSUE_TAB_ID } from "./zmIssueNav";

const STATUS_DOT: Readonly<Record<string, string>> = {
  open: "bg-muted-foreground/50",
  in_progress: "bg-info",
  in_review: "bg-info/45",
  blocked: "bg-warning",
  deferred: "border border-muted-foreground/60",
  closed: "bg-success",
};

function StatusDot(props: { status: string }) {
  return (
    <span
      role="img"
      aria-label={STATUS_LABELS[props.status] ?? props.status}
      className={cn(
        "size-2 shrink-0 rounded-full",
        STATUS_DOT[props.status] ?? "bg-muted-foreground/50",
      )}
    />
  );
}

/** "5m", "3d": the age column. */
export function Age(props: { at: string }) {
  const relative = useRelativeTimeState(props.at);
  if (relative.status !== "relative") return null;
  // The age column is one short word wide.
  return relative.suffix === null ? "now" : relative.value;
}

function Priority(props: { priority: number | undefined }) {
  if (props.priority === undefined) return <span className="w-5 shrink-0" />;
  return (
    <span
      className={cn(
        "w-5 shrink-0 text-xs tabular-nums",
        props.priority <= 1 ? "font-medium text-warning" : "text-muted-foreground",
      )}
    >
      P{props.priority}
    </span>
  );
}

/** Moves focus between `[data-issue-row]` buttons inside the list on arrow keys. */
export function onIssueListKeyDown(event: React.KeyboardEvent<HTMLElement>, onTop?: () => void) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const rows = [
    ...event.currentTarget.querySelectorAll<HTMLElement>("[data-issue-row]:not(:disabled)"),
  ];
  if (rows.length === 0) return;
  const index = rows.indexOf(document.activeElement as HTMLElement);
  if (event.key === "ArrowUp" && index === 0 && onTop) {
    event.preventDefault();
    onTop();
    return;
  }
  const next =
    event.key === "ArrowDown"
      ? rows[Math.min(index + 1, rows.length - 1)]
      : rows[Math.max(index - 1, 0)];
  event.preventDefault();
  next?.focus();
}

/**
 * `onIssueListKeyDown` for a list whose rows open over the chat: while an issue is shown there,
 * it follows the focused row, and Escape closes it. A hidden chat keeps its issue and the key.
 */
export function onShownIssueListKeyDown(
  threadRef: ScopedThreadRef,
  event: React.KeyboardEvent<HTMLElement>,
  onTop?: () => void,
) {
  if (event.key === "Escape" && stagedIssue(threadRef) !== undefined && !middleHidden(threadRef)) {
    event.preventDefault();
    closeStagedIssue(threadRef);
    return;
  }
  onIssueListKeyDown(event, onTop);
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const id =
    document.activeElement instanceof HTMLElement && document.activeElement.dataset.issueId;
  if (id && stagedIssue(threadRef) !== undefined && !middleHidden(threadRef)) {
    stageIssue(threadRef, id);
  }
}

/**
 * One dense line: status, priority, id, title, holder, age. `onToggle` adds a disclosure
 * chevron (epics and themes), which ArrowRight and ArrowLeft also drive.
 */
export function IssueLine(props: {
  row: IssueRowModel;
  onOpen: () => void;
  /** Off on the Work page until the reader searches: ids and priorities are bookkeeping. */
  showId?: boolean;
  depth?: number;
  expanded?: boolean;
  onToggle?: () => void;
  /** Highlights the row while its issue is shown over this thread's chat. */
  shownIn?: ScopedThreadRef | undefined;
  /** The list's peek card, opened by hovering the row. */
  peek?: IssuePeekHandle;
}) {
  const { row } = props;
  const active = useIsStagedIssue(props.shownIn, row.id);
  const button = (
    <button
      type="button"
      data-issue-row
      data-issue-id={row.id}
      aria-current={active ? "true" : undefined}
      aria-expanded={props.onToggle ? props.expanded : undefined}
      disabled={!opensInTab(row)}
      className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 px-1.5 text-left outline-none disabled:cursor-default"
      onClick={() => {
        props.peek?.close();
        props.onOpen();
      }}
      onKeyDown={(event) => {
        if (!props.onToggle) return;
        if (event.key === "ArrowRight" && !props.expanded) props.onToggle();
        else if (event.key === "ArrowLeft" && props.expanded) props.onToggle();
        else return;
        event.preventDefault();
      }}
    >
      <StatusDot status={row.status} />
      {props.showId === false ? null : <Priority priority={row.priority} />}
      {props.showId === false ? null : (
        <span className="w-24 shrink-0 truncate font-mono text-muted-foreground text-xs @max-md:w-auto @max-md:max-w-20">
          {row.id}
        </span>
      )}
      <span className="min-w-0 flex-1 truncate text-sm">{row.title}</span>
      {row.progress ? (
        <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
          {row.progress.done}/{row.progress.total}
        </span>
      ) : null}
      {row.holder ? (
        <span className="max-w-24 shrink-0 truncate text-muted-foreground text-xs @max-md:hidden">
          {row.holder}
        </span>
      ) : null}
      {row.at ? (
        <span className="w-7 shrink-0 text-right text-muted-foreground text-xs tabular-nums">
          <Age at={row.at} />
        </span>
      ) : null}
    </button>
  );
  return (
    <li
      className={cn(
        "@container flex min-w-0 items-center rounded-md hover:bg-accent/60 has-focus-visible:bg-accent/60",
        active && "bg-accent hover:bg-accent",
      )}
    >
      <span style={{ width: (props.depth ?? 0) * 14 }} className="shrink-0" />
      {props.onToggle ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label={props.expanded ? "Collapse" : "Expand"}
          className="flex size-5 shrink-0 cursor-pointer items-center justify-center text-muted-foreground"
          onClick={props.onToggle}
        >
          <ChevronRight className={cn("size-3.5", props.expanded && "rotate-90")} />
        </button>
      ) : null}
      {props.peek && opensInTab(row) ? (
        <IssuePeekTrigger handle={props.peek} id={row.id} trigger={button} />
      ) : (
        button
      )}
    </li>
  );
}
