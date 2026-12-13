import { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { ZmRollupClaim, ZmRollupNode } from "@t3tools/zm-client/schema";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "~/components/ui/preview-card";
import { ScrollArea } from "~/components/ui/scroll-area";
import { cn } from "~/lib/utils";

import { ProgressBar, progressTitle } from "./ZmIssueCharts";
import { onShownIssueListKeyDown } from "./ZmIssueLine";
import {
  openIssueTab,
  recallIssueList,
  toggleIssue,
  useIsStagedIssue,
  type IssueListView,
} from "./zmIssueNav";
import { shortHolder } from "./zmIssueBoard.logic";
import {
  countParts,
  doneParts,
  nodeIssueId,
  themeName,
  type ThemeRow,
  type ThemeSection,
} from "./zmThemes.logic";

const PEEK_ROWS = 5;

const PART_TONE = {
  urgent: "text-warning",
  blocked: "text-warning",
  working: "text-info",
  open: "",
  deferred: "text-muted-foreground",
} as const;

type Counts = Parameters<typeof countParts>[0];

function CountParts(props: { counts: Counts }) {
  const parts = countParts(props.counts);
  return parts.length === 0 ? (
    <span>Nothing left</span>
  ) : (
    parts.map((part, index) => (
      <span key={part.key} className={PART_TONE[part.key]}>
        {index > 0 ? <span className="text-muted-foreground"> · </span> : null}
        {part.n} {part.key}
      </span>
    ))
  );
}

interface PeekEntry {
  readonly node: ZmRollupNode;
  readonly epics: ReadonlyArray<ZmRollupNode>;
  readonly claims: ReadonlyArray<ZmRollupClaim>;
}

/** Zm's themes (or top-level epics) with their counts, and what is claimed beneath each. */
export function ZmThemesLens(props: {
  threadRef: ScopedThreadRef;
  sections: ReadonlyArray<ThemeSection>;
  view: IssueListView;
  onView: (patch: Partial<IssueListView>) => void;
  /** ArrowUp from the first row. */
  onTop: () => void;
}) {
  const [peek] = useState(() => PreviewCardPrimitive.createHandle<string>());
  const rootRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the scroll offset lives in the DOM; put the reader's place back when the list returns from an issue
  useLayoutEffect(() => {
    const viewport = rootRef.current?.querySelector<HTMLElement>(
      "[data-slot=scroll-area-viewport]",
    );
    if (viewport) viewport.scrollTop = recallIssueList(props.threadRef).scrollTop;
  }, [props.threadRef]);
  const { expanded, collapsed } = props.view;
  // A row on the path to a filter match is open unless the reader folded it; the rest follow
  // the reader's own folds, which the filter does not touch.
  const isOpen = (row: ThemeRow) =>
    row.onPath ? !collapsed.has(`theme:${row.node.id}`) : expanded.has(`theme:${row.node.id}`);
  const toggle = (row: ThemeRow) => {
    const key = `theme:${row.node.id}`;
    const field = row.onPath ? "collapsed" : "expanded";
    const next = new Set(props.view[field]);
    if (!next.delete(key)) next.add(key);
    props.onView({ [field]: next });
  };
  const entries = new Map<string, PeekEntry>();
  const collect = (row: ThemeRow) => {
    entries.set(row.node.id, {
      node: row.node,
      epics: row.children.map((child) => child.node),
      claims: row.claims,
    });
    row.children.forEach(collect);
  };
  props.sections.forEach((section) => section.rows.forEach(collect));
  const named = props.sections.length > 1;
  const renderRows = (
    rows: ReadonlyArray<ThemeRow>,
    depth: number,
    withLooseHeading: boolean,
    id?: string,
  ) => (
    <ul id={id} className="flex flex-col">
      {rows.map((row, index) => {
        const open = isOpen(row);
        const firstLoose =
          withLooseHeading && row.node.kind !== "theme" && rows[index - 1]?.node.kind === "theme";
        return (
          <li key={row.node.id} className="flex flex-col">
            {firstLoose ? (
              <p className="flex h-7 items-end px-1.5 pb-0.5 font-medium text-muted-foreground text-xs uppercase tracking-wide">
                Epics outside a theme
              </p>
            ) : null}
            <NodeLine
              node={row.node}
              claims={row.claims.length}
              peek={peek}
              depth={depth}
              expandable={row.children.length > 0}
              expanded={open}
              threadRef={props.threadRef}
              onToggle={() => toggle(row)}
              onOpen={() => openNode(props.threadRef, row.node)}
            />
            {open ? renderRows(row.children, depth + 1, false, childrenId(row.node.id)) : null}
          </li>
        );
      })}
    </ul>
  );
  return (
    <ScrollArea ref={rootRef} className="min-h-0 flex-1">
      <PreviewCard
        handle={peek}
        onOpenChange={(open, details) => {
          // Arrowing through the list must not cover it.
          // Nor the row whose issue is already shown.
          if (
            open &&
            (details.reason === "trigger-focus" ||
              details.trigger?.getAttribute("aria-current") === "true")
          ) {
            details.cancel();
          }
        }}
      >
        {({ payload }) => {
          const entry = payload === undefined ? undefined : entries.get(payload);
          return entry === undefined ? null : (
            <PreviewCardPopup side="left" align="start" className="w-96 max-w-[calc(100vw-2rem)]">
              <ThemePeek entry={entry} />
            </PreviewCardPopup>
          );
        }}
      </PreviewCard>
      <ul
        className="flex flex-col px-2 pb-3"
        data-zm-themes
        onKeyDown={(event) => onShownIssueListKeyDown(props.threadRef, event, props.onTop)}
      >
        {props.sections.map((section) => (
          <li key={section.slug} className="flex flex-col">
            {named ? (
              <p className="flex h-7 items-end px-1.5 pb-0.5 font-medium text-muted-foreground text-xs uppercase tracking-wide">
                {section.slug}
              </p>
            ) : null}
            {renderRows(section.rows, 0, true)}
            {section.loose === null ? null : (
              <div className="flex py-1 ps-1.5 text-muted-foreground text-xs">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5 pe-1.5">
                  <span className="flex items-baseline gap-2 text-sm">
                    <span className="min-w-0 flex-1 truncate">No epic</span>
                    <span className="min-w-14 shrink-0 text-right text-xs tabular-nums">
                      {section.loose.done}/{section.loose.total}
                    </span>
                  </span>
                  <span className="flex flex-wrap tabular-nums">
                    <CountParts counts={section.loose} />
                  </span>
                </div>
                {/* The same width the rows' open button takes, so the counts line up. */}
                <span aria-hidden className="size-7 shrink-0" />
              </div>
            )}
          </li>
        ))}
      </ul>
      {props.sections.length === 0 ? (
        <p className="px-4 text-muted-foreground text-sm">No themes</p>
      ) : null}
    </ScrollArea>
  );
}

const childrenId = (nodeId: string) => `zm-theme-children-${nodeId}`;

function openNode(threadRef: ScopedThreadRef, node: ZmRollupNode) {
  const id = nodeIssueId(node.id);
  if (id !== undefined) openIssueTab(threadRef, id);
}

function NodeLine(props: {
  node: ZmRollupNode;
  claims: number;
  peek: PreviewCardPrimitive.Handle<string>;
  depth: number;
  expandable?: boolean;
  expanded?: boolean;
  threadRef: ScopedThreadRef;
  onToggle?: () => void;
  onOpen: () => void;
}) {
  const { node } = props;
  const parts = doneParts(node);
  const issueId = nodeIssueId(node.id);
  const opens = issueId !== undefined;
  // A leaf epic shows over the chat like a board row; a theme's own arrow button opens a tab.
  const leafId = props.expandable ? undefined : issueId;
  const staged = useIsStagedIssue(props.threadRef, leafId ?? "");
  return (
    <div
      className={cn(
        "flex min-w-0 items-start rounded-md hover:bg-accent/60 has-focus-visible:bg-accent/60",
        leafId !== undefined && staged && "bg-accent hover:bg-accent",
      )}
      style={{ paddingInlineStart: props.depth * 14 }}
    >
      <PreviewCardTrigger
        handle={props.peek}
        payload={node.id}
        delay={500}
        closeDelay={120}
        render={
          <button
            type="button"
            data-issue-row
            data-issue-id={leafId}
            aria-current={leafId !== undefined && staged ? "true" : undefined}
            aria-expanded={props.expandable ? props.expanded : undefined}
            aria-controls={props.expandable && props.expanded ? childrenId(node.id) : undefined}
            disabled={!opens && !props.expandable}
            className="flex min-w-0 flex-1 cursor-pointer items-start gap-0.5 py-1 pe-1.5 text-left outline-none disabled:cursor-default"
            onClick={() => {
              props.peek.close();
              if (props.expandable) props.onToggle?.();
              else if (leafId !== undefined) toggleIssue(props.threadRef, leafId);
              else props.onOpen();
            }}
            onKeyDown={(event) => {
              if (props.expandable && event.key === "ArrowRight" && !props.expanded) {
                props.onToggle?.();
              } else if (props.expandable && event.key === "ArrowLeft" && props.expanded) {
                props.onToggle?.();
              } else if (event.key === "ArrowLeft" && props.depth > 0) {
                // This row's list sits inside its parent's item, whose first row is the parent.
                event.currentTarget
                  .closest("ul")
                  ?.parentElement?.querySelector<HTMLElement>("[data-issue-row]")
                  ?.focus();
              } else return;
              event.preventDefault();
            }}
          >
            {props.expandable ? (
              <ChevronRight
                aria-hidden
                className={cn(
                  "mt-0.5 size-3.5 shrink-0 text-muted-foreground",
                  props.expanded && "rotate-90",
                )}
              />
            ) : (
              <span className="w-3.5 shrink-0" />
            )}
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex min-w-0 items-center gap-2">
                <span
                  className={cn(
                    "min-w-0 flex-auto truncate text-sm",
                    props.depth === 0 && "font-medium",
                  )}
                >
                  {themeName(node.title)}
                </span>
                {/* The bar gives way first, down to 1rem, before the title does. */}
                <ProgressBar
                  parts={parts}
                  className="h-1.5 w-16 min-w-4 shrink-[100] @[30rem]:w-24"
                />
                <span className="min-w-14 shrink-0 text-right text-muted-foreground text-xs tabular-nums">
                  {node.done}/{node.total}
                </span>
              </span>
              <span className="flex flex-wrap text-muted-foreground text-xs tabular-nums">
                <CountParts counts={node} />
                {props.claims > 0 ? (
                  <span className="text-info">
                    <span className="text-muted-foreground"> · </span>
                    {props.claims} claimed
                  </span>
                ) : null}
              </span>
            </span>
          </button>
        }
      />
      {props.expandable && opens ? (
        <button
          type="button"
          aria-label={`Open ${themeName(node.title)}`}
          onKeyDown={(event) => {
            // Arrows step on from this theme's row, as if it had been focused.
            if (event.key === "ArrowUp" || event.key === "ArrowDown") {
              event.currentTarget.parentElement
                ?.querySelector<HTMLElement>("[data-issue-row]")
                ?.focus();
            }
          }}
          className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:bg-accent"
          onClick={() => {
            props.peek.close();
            props.onOpen();
          }}
        >
          <ArrowUpRight className="size-3.5" />
        </button>
      ) : (
        // Keeps the counts column where the open button leaves it on theme rows.
        <span aria-hidden className="size-7 shrink-0" />
      )}
    </div>
  );
}

function ThemePeek(props: { entry: PeekEntry }) {
  const { node, epics, claims } = props.entry;
  return (
    <div className="flex flex-col gap-2 p-3">
      <div className="flex flex-col gap-0.5">
        <p className="font-medium text-sm leading-snug">{themeName(node.title)}</p>
        <p className="text-muted-foreground text-xs">{progressTitle(doneParts(node))}</p>
        <p className="flex flex-wrap text-muted-foreground text-xs tabular-nums">
          <CountParts counts={node} />
        </p>
        {node.urgent > 0 ? (
          <p className="text-muted-foreground text-xs">
            Urgent: open or blocked at priority 0 or 1, and nobody has claimed them.
          </p>
        ) : null}
      </div>
      {claims.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          <p className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
            Claimed now
          </p>
          {claims.slice(0, PEEK_ROWS).map((claim) => (
            <p key={claim.id} className="flex min-w-0 gap-2 text-xs">
              <span
                className={cn(
                  "shrink-0 text-muted-foreground",
                  claim.state === "blocked" && "text-warning",
                )}
              >
                {shortHolder(claim.holder)}
              </span>
              <span className="min-w-0 flex-1 truncate">{claim.title}</span>
            </p>
          ))}
          {claims.length > PEEK_ROWS ? (
            <p className="text-muted-foreground text-xs">+{claims.length - PEEK_ROWS} more</p>
          ) : null}
        </div>
      ) : null}
      {epics.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          <p className="font-medium text-muted-foreground text-xs uppercase tracking-wide">Epics</p>
          {epics.slice(0, PEEK_ROWS).map((epic) => (
            <p key={epic.id} className="flex min-w-0 gap-2 text-xs">
              <span className="min-w-0 flex-1 truncate">{themeName(epic.title)}</span>
              {epic.urgent > 0 ? (
                <span className="shrink-0 text-warning tabular-nums">{epic.urgent} urgent</span>
              ) : null}
              <span className="shrink-0 text-muted-foreground tabular-nums">
                {epic.done}/{epic.total}
              </span>
            </p>
          ))}
          {epics.length > PEEK_ROWS ? (
            <p className="text-muted-foreground text-xs">+{epics.length - PEEK_ROWS} more</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
