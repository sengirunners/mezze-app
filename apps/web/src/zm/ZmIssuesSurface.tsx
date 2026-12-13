import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { ZmBoardGroup, ZmBoardIssue } from "@t3tools/zm-client/schema";
import { ArrowDownUp, ChevronRight, Layers, ListFilter, ListTodo } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Kbd } from "~/components/ui/kbd";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";

import type { RightPanelExtension, RightPanelExtensionContentProps } from "./rightPanelExtensions";
import { zmIssueBoard, zmIssues, zmProjects, zmWorkRollup } from "./state";
import { DayChart, ProgressBar, progressTitle } from "./ZmIssueCharts";
import { Age, IssueLine, onShownIssueListKeyDown, openIssueTab, toggleIssue } from "./ZmIssueLine";
import {
  createIssuePeek,
  type IssuePeekHandle,
  IssuePeekTrigger,
  ZmIssuePeek,
} from "./ZmIssuePeek";
import { ZmSurfaceStatus } from "./ZmSurfaceStatus";
import { ZmThemesLens } from "./ZmThemesLens";
import {
  type IssueListView,
  recallIssueList,
  rememberIssueList,
  ZM_ISSUES_TAB_ID,
} from "./zmIssueNav";
import {
  type BoardSection,
  boardRow,
  boardSections,
  facet,
  foldedRows,
  isFolded,
  type IssueFilter,
  type IssueLens,
  type IssueSort,
  inLens,
  lastDates,
  lensCounts,
  parseIssueQuery,
  progressParts,
  readerUtcOffset,
  readyIssue,
  sectionHeadings,
  shortHolder,
  toggleToken,
  withProject,
} from "./zmIssueBoard.logic";
import { themeSections } from "./zmThemes.logic";

const LENSES = [
  { value: "flight", label: "In flight", title: "In progress or in review", tone: "text-info" },
  { value: "blocked", label: "Blocked", title: "Blocked", tone: "text-warning" },
  { value: "next", label: "Up next", title: "Ready to pick up", tone: "" },
  { value: "started", label: "Started", title: "Started today", tone: "" },
  { value: "done", label: "Done", title: "Closed today", tone: "text-success" },
] as const satisfies ReadonlyArray<{
  value: IssueLens;
  label: string;
  title: string;
  tone: string;
}>;

const SORTS = [
  { value: "work", label: "Working order" },
  { value: "recent", label: "Recent activity" },
  { value: "priority", label: "Priority" },
  { value: "waiting", label: "Waiting longest" },
] as const satisfies ReadonlyArray<{ value: IssueSort; label: string }>;

/** Children a group shows before "+N more". */
const ROWS_SHOWN = 5;
const FACET_SHOWN = 15;

const toggled = (set: ReadonlySet<string>, key: string) => {
  const next = new Set(set);
  if (!next.delete(key)) next.add(key);
  return next;
};

function ZmIssuesContent(props: RightPanelExtensionContentProps) {
  const [view, setView] = useState(() => recallIssueList(props.threadRef));
  const { query, lens, sort, themes: showThemes } = view;
  const update = (patch: Partial<IssueListView>) => {
    rememberIssueList(props.threadRef, patch);
    setView((current) => ({ ...current, ...patch }));
  };
  // A new slice starts at the top with its groups as they come.
  const reslice = { collapsed: new Set<string>(), expanded: new Set<string>(), scrollTop: 0 };
  // The Themes list keeps the folds of rows open on the path to a match here; a new filter starts them open again.
  const setQuery = (next: string) =>
    update(showThemes ? { query: next, collapsed: new Set<string>() } : { query: next });
  const setLens = (next: IssueLens | null) => update({ lens: next, themes: false, ...reslice });
  const setThemes = (next: boolean) => update({ themes: next, ...reslice });
  const setSort = (next: IssueSort) => update({ sort: next, ...reslice });
  const [utcOffset] = useState(readerUtcOffset);
  const filterRef = useRef<HTMLInputElement>(null);
  const focusFilter = () => filterRef.current?.focus();
  const themesToggleRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const environmentId = props.environmentId;
  const projects = useEnvironmentQuery(
    props.visible ? zmProjects({ environmentId, input: {} }) : null,
  );
  const slugs = projects.data?.map((entry) => entry.slug) ?? [];
  const filter = parseIssueQuery(query, slugs);
  const project = filter.project === undefined ? {} : { project: filter.project };
  const board = useEnvironmentQuery(
    props.visible && !showThemes
      ? zmIssueBoard({ environmentId, input: { ...project, utcOffset } })
      : null,
  );
  const rollup = useEnvironmentQuery(
    props.visible && showThemes ? zmWorkRollup({ environmentId, input: project }) : null,
  );
  const ready = useEnvironmentQuery(
    props.visible && !showThemes
      ? zmIssues({ environmentId, input: { view: "ready", ...project } })
      : null,
  );
  const readyRows = ready.data?.map((issue) => readyIssue(issue, filter.project)) ?? [];
  const effectiveSort = sort ?? (lens === "next" ? "priority" : "work");

  return (
    <div
      ref={containerRef}
      className="@container flex min-h-0 flex-1 flex-col"
      onScrollCapture={(event) => {
        // Scroll does not bubble, but it is seen on the way down; menus portal out of this element.
        const target = event.target;
        if (
          target instanceof HTMLElement &&
          target.dataset.slot === "scroll-area-viewport" &&
          containerRef.current?.contains(target)
        ) {
          rememberIssueList(props.threadRef, { scrollTop: target.scrollTop });
        }
      }}
      onKeyDown={(event) => {
        // Menus portal out of this element but their keys still bubble here through React.
        const inside = event.target instanceof Node && containerRef.current?.contains(event.target);
        if (
          !inside ||
          event.defaultPrevented ||
          event.target instanceof HTMLInputElement ||
          event.metaKey ||
          event.ctrlKey
        ) {
          return;
        }
        const index = Number(event.key) - 1;
        const pick = LENSES[index];
        if (event.key === "/") {
          event.preventDefault();
          filterRef.current?.focus();
        } else if (pick && !event.altKey) {
          event.preventDefault();
          setLens(lens === pick.value ? null : pick.value);
        } else if (event.key === "Escape" && (lens !== null || showThemes)) {
          event.preventDefault();
          if (showThemes) {
            setThemes(false);
            // The focused row goes with the lens; keep the keyboard in the panel.
            themesToggleRef.current?.focus();
          } else setLens(null);
        }
      }}
    >
      <div className="flex flex-col gap-2 p-3 pb-1">
        <div className="flex items-center gap-1">
          <Input
            ref={filterRef}
            size="sm"
            type="search"
            aria-label="Filter"
            aria-keyshortcuts="/"
            placeholder="Filter"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) {
                event.preventDefault();
                setQuery("");
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                containerRef.current
                  ?.querySelector<HTMLElement>("[data-issue-row]:not(:disabled)")
                  ?.focus();
              }
            }}
          />
          {showThemes ? null : (
            <FilterMenu
              query={query}
              filter={filter}
              slugs={slugs}
              issues={
                lens === "next"
                  ? readyRows
                  : (board.data?.issues ?? []).filter(
                      (issue) =>
                        lens === null || inLens(issue, lens, board.data?.today ?? "", utcOffset),
                    )
              }
              onQuery={setQuery}
            />
          )}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  ref={themesToggleRef}
                  size="icon-xs"
                  variant={showThemes ? "secondary" : "ghost-muted"}
                  aria-label="Themes"
                  aria-pressed={showThemes}
                  onClick={() => setThemes(!showThemes)}
                />
              }
            >
              <Layers />
            </TooltipTrigger>
            <TooltipPopup>Themes</TooltipPopup>
          </Tooltip>
          <Menu>
            <MenuTrigger render={<Button size="icon-xs" variant="ghost-muted" aria-label="Sort" />}>
              <ArrowDownUp />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuGroup>
                <MenuGroupLabel>Sort</MenuGroupLabel>
                {SORTS.map((entry) => (
                  <MenuCheckboxItem
                    key={entry.value}
                    checked={effectiveSort === entry.value}
                    onCheckedChange={() => setSort(entry.value)}
                  >
                    {entry.label}
                  </MenuCheckboxItem>
                ))}
              </MenuGroup>
            </MenuPopup>
          </Menu>
        </div>
        {board.data && !showThemes ? (
          <TodayStrip
            lens={lens}
            onLens={setLens}
            counts={lensCounts({
              issues: board.data.issues,
              ready: readyRows,
              filter,
              today: board.data.today,
              utcOffset,
            })}
            readyFull={(ready.data?.length ?? 0) >= 50}
            today={board.data.today}
            closed={board.data.closed}
          />
        ) : null}
      </div>
      {!props.visible ? null : showThemes ? (
        rollup.data === null ? (
          <ZmSurfaceStatus icon={Layers} title="Could not read themes" error={rollup.error} />
        ) : (
          <ZmThemesLens
            onTop={focusFilter}
            threadRef={props.threadRef}
            view={view}
            onView={update}
            sections={themeSections(rollup.data, filter.words)}
          />
        )
      ) : board.data === null ? (
        <ZmSurfaceStatus icon={ListTodo} title="Could not read issues" error={board.error} />
      ) : lens === "next" && ready.data === null ? (
        <ZmSurfaceStatus icon={ListTodo} title="Could not read ready issues" error={ready.error} />
      ) : (
        <Board
          onTop={focusFilter}
          key={`${lens}:${effectiveSort}`}
          threadRef={props.threadRef}
          view={view}
          onView={update}
          sections={boardSections({
            issues: lens === "next" ? readyRows : board.data.issues,
            groups: board.data.groups,
            filter,
            lens,
            sort: effectiveSort,
            today: board.data.today,
            utcOffset,
          })}
          footer={
            lens === "next"
              ? (ready.data?.length ?? 0) >= 50
                ? "The first 50 by priority"
                : null
              : board.data.truncated
                ? "The 250 latest per project"
                : null
          }
        />
      )}
    </div>
  );
}

function TodayStrip(props: {
  lens: IssueLens | null;
  onLens: (lens: IssueLens | null) => void;
  counts: Readonly<Record<IssueLens, number>>;
  readyFull: boolean;
  today: string;
  closed: ReadonlyArray<number>;
}) {
  const month = props.closed.reduce((total, count) => total + count, 0);
  return (
    <div role="group" aria-label="Today" className="flex items-stretch gap-0.5">
      {LENSES.map((entry, index) => {
        const count = props.counts[entry.value];
        return (
          <Tooltip key={entry.value}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-pressed={props.lens === entry.value}
                  aria-keyshortcuts={String(index + 1)}
                  className="flex min-w-0 flex-1 cursor-pointer flex-col items-start rounded-md px-1.5 py-1 text-left outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:bg-accent"
                  onClick={() => props.onLens(props.lens === entry.value ? null : entry.value)}
                />
              }
            >
              <span
                className={cn(
                  "font-medium text-base tabular-nums leading-tight",
                  count === 0 ? "text-muted-foreground" : entry.tone,
                )}
              >
                {count}
                {entry.value === "next" && props.readyFull ? "+" : ""}
              </span>
              <span className="max-w-full truncate text-muted-foreground text-xs">
                {entry.label}
              </span>
            </TooltipTrigger>
            <TooltipPopup>
              {entry.title} <Kbd>{index + 1}</Kbd>
            </TooltipPopup>
          </Tooltip>
        );
      })}
      <div className="hidden w-24 shrink-0 flex-col justify-end px-1.5 py-1 @[26rem]:flex">
        <DayChart
          dates={lastDates(props.today, props.closed.length)}
          counts={props.closed}
          barsClassName="h-5"
          caption={<span className="truncate">{month} in 30d</span>}
        />
      </div>
    </div>
  );
}

function FilterMenu(props: {
  query: string;
  filter: IssueFilter;
  slugs: ReadonlyArray<string>;
  issues: ReadonlyArray<ZmBoardIssue>;
  onQuery: (query: string) => void;
}) {
  const { filter } = props;
  const active =
    filter.labels.length +
    filter.holders.length +
    filter.priorities.length +
    filter.statuses.length +
    (filter.project === undefined ? 0 : 1);
  const priorities = [
    ...facet(props.issues, (issue) => (issue.priority === undefined ? [] : [`p${issue.priority}`])),
  ].sort((a, b) => a.value.localeCompare(b.value));
  const labels = facet(props.issues, (issue) => issue.labels ?? []).slice(0, FACET_SHOWN);
  const holders = facet(props.issues, (issue) =>
    issue.holder === undefined ? [] : [shortHolder(issue.holder)],
  ).slice(0, FACET_SHOWN);
  const toggle = (token: string) => props.onQuery(toggleToken(props.query, token));
  const has = (token: string) =>
    props.query.toLowerCase().split(/\s+/).includes(token.toLowerCase());
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={active ? `Filters (${active})` : "Filters"}
          />
        }
      >
        <ListFilter className={active ? "text-foreground" : undefined} />
      </MenuTrigger>
      <MenuPopup align="end" className="w-56">
        {props.slugs.length > 1 ? (
          <MenuGroup>
            <MenuGroupLabel>Project</MenuGroupLabel>
            <MenuCheckboxItem
              checked={filter.project === undefined}
              onCheckedChange={() => props.onQuery(withProject(props.query, undefined))}
            >
              All
            </MenuCheckboxItem>
            {props.slugs.map((slug) => (
              <MenuCheckboxItem
                key={slug}
                checked={filter.project === slug}
                onCheckedChange={() => props.onQuery(withProject(props.query, slug))}
              >
                {slug}
              </MenuCheckboxItem>
            ))}
          </MenuGroup>
        ) : null}
        {priorities.length > 0 ? (
          <>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>Priority</MenuGroupLabel>
              {priorities.map((entry) => (
                <FacetItem
                  key={entry.value}
                  label={entry.value.toUpperCase()}
                  count={entry.count}
                  checked={has(entry.value)}
                  onToggle={() => toggle(entry.value)}
                />
              ))}
            </MenuGroup>
          </>
        ) : null}
        {labels.length > 0 || holders.length > 0 ? <MenuSeparator /> : null}
        {labels.length > 0 ? (
          <MenuSub>
            <MenuSubTrigger>Label</MenuSubTrigger>
            <MenuSubPopup className="w-60">
              {labels.map((entry) => (
                <FacetItem
                  key={entry.value}
                  label={entry.value}
                  count={entry.count}
                  checked={has(`#${entry.value}`)}
                  onToggle={() => toggle(`#${entry.value}`)}
                />
              ))}
            </MenuSubPopup>
          </MenuSub>
        ) : null}
        {holders.length > 0 ? (
          <MenuSub>
            <MenuSubTrigger>Holder</MenuSubTrigger>
            <MenuSubPopup className="w-56">
              {holders.map((entry) => (
                <FacetItem
                  key={entry.value}
                  label={entry.value}
                  count={entry.count}
                  checked={has(`@${entry.value}`)}
                  onToggle={() => toggle(`@${entry.value}`)}
                />
              ))}
            </MenuSubPopup>
          </MenuSub>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

function FacetItem(props: {
  label: string;
  count: number;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <MenuCheckboxItem checked={props.checked} onCheckedChange={props.onToggle}>
      <span className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate">{props.label}</span>
        <span className="text-muted-foreground text-xs tabular-nums">{props.count}</span>
      </span>
    </MenuCheckboxItem>
  );
}

function Board(props: {
  threadRef: ScopedThreadRef;
  view: IssueListView;
  onView: (patch: Partial<IssueListView>) => void;
  sections: ReadonlyArray<BoardSection>;
  footer: string | null;
  /** ArrowUp from the first row. */
  onTop: () => void;
}) {
  const { collapsed, expanded } = props.view;
  const setCollapsed = (next: ReadonlySet<string>) => props.onView({ collapsed: next });
  const setExpanded = (next: ReadonlySet<string>) => props.onView({ expanded: next });
  const headings = sectionHeadings(props.sections);
  const [peek] = useState(createIssuePeek);
  const rootRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the scroll offset lives in the DOM; put the reader's place back when the list returns from an issue
  useLayoutEffect(() => {
    const viewport = rootRef.current?.querySelector<HTMLElement>(
      "[data-slot=scroll-area-viewport]",
    );
    if (viewport) viewport.scrollTop = recallIssueList(props.threadRef).scrollTop;
  }, [props.threadRef]);
  return (
    <ScrollArea ref={rootRef} className="min-h-0 flex-1">
      <ZmIssuePeek handle={peek} environmentId={props.threadRef.environmentId} />
      <ul
        data-zm-issues
        className="flex flex-col px-2 pb-3"
        onKeyDown={(event) => onShownIssueListKeyDown(props.threadRef, event, props.onTop)}
      >
        {props.sections.map((section, index) => {
          const all = expanded.has(section.key);
          const shown = all ? section.rows : foldedRows(section.rows, ROWS_SHOWN);
          const isCollapsed = isFolded(section, collapsed);
          const onToggleFold = () => setCollapsed(toggled(collapsed, section.foldKey));
          const heading = headings[index];
          const label = section.finished ? section.project : undefined;
          const rows = isCollapsed ? null : (
            <ul className="flex flex-col">
              {shown.map((issue) => (
                <IssueLine
                  key={issue.id}
                  row={boardRow(issue)}
                  depth={section.group ? 1 : 0}
                  shownIn={props.threadRef}
                  peek={peek}
                  onOpen={() => toggleIssue(props.threadRef, issue.id)}
                />
              ))}
              {shown.length < section.rows.length ? (
                <li className="flex">
                  <button
                    type="button"
                    data-issue-row
                    className={cn(
                      "h-6 cursor-pointer rounded-md px-1.5 text-left text-muted-foreground text-xs outline-none hover:bg-accent/60 hover:text-foreground focus-visible:bg-accent/60",
                      section.group ? "ms-3.5" : "",
                    )}
                    onClick={(event) => {
                      const list = event.currentTarget.closest("ul[data-zm-issues]");
                      const first = section.rows.find((row) => !shown.includes(row));
                      // The button leaves with the click; keep keyboard focus in the list.
                      flushSync(() => setExpanded(toggled(expanded, section.key)));
                      const target = list?.querySelectorAll<HTMLElement>("[data-issue-id]");
                      [...(target ?? [])]
                        .find((node) => node.dataset.issueId === first?.id)
                        ?.focus();
                    }}
                  >
                    +{section.rows.length - shown.length} more
                  </button>
                </li>
              ) : null}
            </ul>
          );
          return (
            <li key={section.key} className="flex flex-col">
              {heading !== undefined ? (
                <p className="flex h-7 items-end px-1.5 pb-0.5 font-medium text-muted-foreground text-xs uppercase tracking-wide">
                  {heading}
                </p>
              ) : null}
              {section.group ? (
                <GroupLine
                  group={section.group}
                  project={label}
                  rows={section.rows.length}
                  collapsed={isCollapsed}
                  onToggle={onToggleFold}
                  peek={peek}
                  onOpen={() => section.group && openIssueTab(props.threadRef, section.group.id)}
                />
              ) : section.foldable ? (
                <OtherLine
                  project={label}
                  rows={section.rows.length}
                  collapsed={isCollapsed}
                  onToggle={onToggleFold}
                />
              ) : null}
              {rows}
            </li>
          );
        })}
      </ul>
      {props.sections.length === 0 ? (
        <p className="px-4 text-muted-foreground text-sm">None</p>
      ) : null}
      {props.footer ? (
        <p className="px-4 pb-3 text-muted-foreground text-xs">{props.footer}</p>
      ) : null}
    </ScrollArea>
  );
}

/** The ungrouped issues of a section, folded like a group. */
function OtherLine(props: {
  project: string | undefined;
  rows: number;
  collapsed: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      data-issue-row
      aria-expanded={!props.collapsed}
      className="mt-1 flex h-7 cursor-pointer items-center gap-2 rounded-md px-1.5 text-left text-muted-foreground text-xs outline-none hover:bg-accent/60 focus-visible:bg-accent/60"
      onClick={props.onToggle}
      onKeyDown={(event) => {
        if (
          event.key === "ArrowRight"
            ? props.collapsed
            : event.key === "ArrowLeft" && !props.collapsed
        ) {
          event.preventDefault();
          props.onToggle();
        }
      }}
    >
      <ChevronRight className={cn("size-3.5", !props.collapsed && "rotate-90")} />
      {props.project === undefined ? null : <span>{props.project}</span>}
      Other
      <span className="tabular-nums">{props.rows}</span>
    </button>
  );
}

/** A parent issue: title, children done by when, and its newest change. */
function GroupLine(props: {
  group: ZmBoardGroup;
  project: string | undefined;
  rows: number;
  collapsed: boolean;
  onToggle: () => void;
  onOpen: () => void;
  peek: IssuePeekHandle;
}) {
  const { group } = props;
  const parts = progressParts(group);
  const canToggle = props.rows > 0;
  return (
    <div className="mt-1 flex min-w-0 items-center rounded-md hover:bg-accent/60 has-focus-visible:bg-accent/60">
      {canToggle ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label={props.collapsed ? "Expand" : "Collapse"}
          className="flex size-5 shrink-0 cursor-pointer items-center justify-center text-muted-foreground"
          onClick={props.onToggle}
        >
          <ChevronRight className={cn("size-3.5", !props.collapsed && "rotate-90")} />
        </button>
      ) : (
        <span className="size-5 shrink-0" />
      )}
      <IssuePeekTrigger
        handle={props.peek}
        id={group.id}
        trigger={
          <button
            type="button"
            data-issue-row
            aria-expanded={canToggle ? !props.collapsed : undefined}
            className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 pe-1.5 text-left outline-none"
            onClick={props.onOpen}
            onKeyDown={(event) => {
              if (!canToggle) return;
              if (
                event.key === "ArrowRight"
                  ? props.collapsed
                  : event.key === "ArrowLeft" && !props.collapsed
              ) {
                event.preventDefault();
                props.onToggle();
              }
            }}
          >
            {props.project === undefined ? null : (
              <span className="shrink-0 text-muted-foreground text-xs">{props.project}</span>
            )}
            <span
              className={cn(
                "min-w-0 flex-1 truncate font-medium text-sm",
                group.status === "closed" && "text-muted-foreground",
              )}
            >
              {group.title}
            </span>
            <Tooltip>
              <TooltipTrigger
                render={<ProgressBar parts={parts} className="h-1.5 w-16 @[30rem]:w-24" />}
              />
              <TooltipPopup>{progressTitle(parts)}</TooltipPopup>
            </Tooltip>
            <span className="w-11 shrink-0 text-right text-muted-foreground text-xs tabular-nums">
              {group.done}/{group.total}
            </span>
            <span className="w-6 shrink-0 text-success text-xs tabular-nums">
              {group.today > 0 ? `+${group.today}` : ""}
            </span>
            <span className="w-7 shrink-0 text-right text-muted-foreground text-xs tabular-nums">
              <Age at={group.active_at} />
            </span>
          </button>
        }
      />
    </div>
  );
}

export const zmIssuesSurface: RightPanelExtension = {
  id: ZM_ISSUES_TAB_ID,
  label: "Issues",
  icon: ListTodo,
  shortcut: "I",
  // Keyed so a reused ChatView starts each thread from that thread's remembered view.
  Content: (props) => <ZmIssuesContent key={scopedThreadKey(props.threadRef)} {...props} />,
};
