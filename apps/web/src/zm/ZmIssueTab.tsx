import { useAtomValue } from "@effect/atom-react";
import { briefAttachments } from "@t3tools/zm-client/briefs";
import type { EnvironmentId } from "@t3tools/contracts";
import type { BdIssue, ZmIssueEditInput } from "@t3tools/zm-client/schema";
import { issueTexts } from "@t3tools/zm-client/today";
import { ChevronLeft, ChevronRight, CircleCheck, ListTodo, MessageSquare } from "lucide-react";
import { useState } from "react";

import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import type { RightPanelExtension, RightPanelExtensionContentProps } from "./rightPanelExtensions";
import { zmIssue, zmIssueEdit, zmWorkComment } from "./state";
import { ZmComposer } from "./ZmComposer";
import { ZmAttachmentStrip } from "./ZmMedia";
import { DayChart, formatDay, ProgressBar } from "./ZmIssueCharts";
import {
  Age,
  IssueLine,
  onIssueListKeyDown,
  onShownIssueListKeyDown,
  openIssueTab,
  toggleIssue,
  ZM_ISSUE_TAB_ID,
} from "./ZmIssueLine";
import { backToIssueList } from "./zmIssueNav";
import { createIssuePeek, ZmIssuePeek } from "./ZmIssuePeek";
import { ZmSurfaceStatus } from "./ZmSurfaceStatus";
import {
  byWork,
  closureSeries,
  localDay,
  progressParts,
  readerUtcOffset,
} from "./zmIssueBoard.logic";
import {
  issueRow,
  labelChanges,
  labelProblem,
  parseLabels,
  pullRequestLinks,
  refusalText,
  STATUS_LABELS,
} from "./zmIssues.logic";

const EDITABLE_STATUSES = ["open", "in_progress", "blocked", "deferred"] as const;
const PRIORITIES = [0, 1, 2, 3, 4] as const;

/** What an edit shows before zm answers; dropped once a newer read arrives, or on refusal. */
interface Pending {
  readonly key: number;
  readonly at: number;
  readonly patch: Partial<{
    title: string;
    description: string;
    status: string;
    priority: number;
    labels: ReadonlyArray<string>;
    holder: string | null;
    comment: string;
  }>;
}

const nextPendingKey = (() => {
  let key = 0;
  return () => (key += 1);
})();

/**
 * An issue's page. `onOpenIssue`: where its parent, child and blocker links open. Without it the
 * page is a tab: its parents open as tabs, its children and blockers over the chat.
 */
export function ZmIssueContent(
  props: RightPanelExtensionContentProps & { readonly onOpenIssue?: (id: string) => void },
) {
  const id = props.surfaceKey ?? "";
  const openIssue = (target: string) =>
    props.onOpenIssue ? props.onOpenIssue(target) : openIssueTab(props.threadRef, target);
  const openBelow = (target: string) =>
    props.onOpenIssue ? props.onOpenIssue(target) : toggleIssue(props.threadRef, target);
  const [peek] = useState(createIssuePeek);
  const onListKeyDown = (event: React.KeyboardEvent<HTMLElement>) =>
    props.onOpenIssue ? onIssueListKeyDown(event) : onShownIssueListKeyDown(props.threadRef, event);
  const detail = useEnvironmentQuery(
    props.visible && id ? zmIssue({ environmentId: props.environmentId, input: { id } }) : null,
  );
  const run = useAtomCommand(zmIssueEdit, { label: "edit issue", reportFailure: false });
  const comment = useAtomCommand(zmWorkComment, { label: "comment", reportFailure: false });
  const canEdit = useAtomValue(zmIssueEdit.permissionAtom(props.environmentId));
  const [pending, setPending] = useState<ReadonlyArray<Pending>>([]);
  const [refusal, setRefusal] = useState<string | null>(null);

  if (detail.data === null) {
    return <ZmSurfaceStatus icon={ListTodo} title={`Could not read ${id}`} error={detail.error} />;
  }
  const data = detail.data;
  const live = pending.filter((entry) => entry.at >= detail.dataUpdatedAt);
  const shown = Object.assign({}, ...live.map((entry) => entry.patch)) as Pending["patch"];
  const issue = { ...data.issue, ...shown };
  const labels = shown.labels ?? data.issue.labels ?? [];
  const holder = shown.holder === undefined ? data.holder : (shown.holder ?? undefined);
  const comments = [
    ...data.comments,
    ...live.flatMap((entry) =>
      entry.patch.comment === undefined
        ? []
        : [
            {
              id: `pending-${entry.key}`,
              text: entry.patch.comment,
              author: undefined,
              created_at: "",
            },
          ],
    ),
  ];

  const settle = async (patch: Pending["patch"], write: () => ReturnType<typeof run>) => {
    const entry: Pending = { key: nextPendingKey(), at: Date.now(), patch };
    setPending((current) => [...current, entry]);
    setRefusal(null);
    const result = await write();
    if (result._tag === "Success") {
      detail.refresh();
      return true;
    }
    setPending((current) => current.filter((other) => other.key !== entry.key));
    setRefusal(refusalText(formatEnvironmentQueryError(result.cause)));
    return false;
  };
  const edit = (patch: Pending["patch"], input: ZmIssueEditInput) =>
    settle(patch, () => run({ environmentId: props.environmentId, input }));

  const parent = data.issue.dependencies?.find(
    (dependency) => dependency.dependency_type === "parent-child",
  );
  const blockers = (data.issue.dependencies ?? []).filter(
    (dependency) => dependency.dependency_type === "blocks",
  );
  const links = pullRequestLinks(data);
  const attachments = briefAttachments(data.issue, detail.dataUpdatedAt);
  const closed = issue.status === "closed";

  return (
    <ScrollArea className="min-h-0 flex-1">
      <ZmIssuePeek handle={peek} environmentId={props.environmentId} />
      <article className="flex flex-col gap-4 p-4">
        <nav aria-label="Issue trail" className="-mt-1 flex min-w-0 items-center gap-1">
          {props.onOpenIssue ? null : (
            <Button
              size="xs"
              variant="ghost"
              aria-label="Back to Issues"
              onClick={() => backToIssueList(props.threadRef, id)}
            >
              <ChevronLeft />
              Issues
            </Button>
          )}
          <ol className="flex min-w-0 flex-1 items-center gap-1 text-muted-foreground text-xs">
            {parent ? (
              <Ancestors
                environmentId={props.environmentId}
                visible={props.visible}
                parent={parent}
                seen={[id]}
                depth={0}
                onOpen={openIssue}
              />
            ) : null}
            <li aria-current="page" className="shrink-0 font-mono">
              {data.issue.id}
            </li>
          </ol>
        </nav>
        <header className="flex flex-col gap-1">
          <p className="flex items-center gap-2 font-mono text-muted-foreground text-xs">
            {data.issue.id}
            {data.issue.issue_type && data.issue.issue_type !== "task" ? (
              <span className="font-sans">{data.issue.issue_type}</span>
            ) : null}
            {data.issue.updated_at ? (
              <span className="font-sans">
                updated <Age at={data.issue.updated_at} />
              </span>
            ) : null}
          </p>
          <EditableTitle
            title={issue.title}
            canEdit={canEdit}
            onSave={(title) => edit({ title }, { action: "update", id, title })}
          />
          {refusal ? (
            <p role="alert" className="text-destructive-foreground text-sm">
              {refusal}
            </p>
          ) : null}
        </header>

        <dl className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 text-sm">
          <dt className="text-muted-foreground">Status</dt>
          <dd className="flex flex-wrap items-center gap-2">
            {canEdit && !closed ? (
              <Select
                value={issue.status}
                onValueChange={(next) => {
                  const status = EDITABLE_STATUSES.find((entry) => entry === next);
                  if (status && status !== issue.status) {
                    void edit({ status }, { action: "update", id, status });
                  }
                }}
              >
                <SelectTrigger size="xs" variant="ghost" className="w-auto" aria-label="Status">
                  <SelectValue>{STATUS_LABELS[issue.status] ?? issue.status}</SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  {EDITABLE_STATUSES.map((status) => (
                    <SelectItem key={status} value={status}>
                      {STATUS_LABELS[status]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : (
              <span>{STATUS_LABELS[issue.status] ?? issue.status}</span>
            )}
            {canEdit && closed ? (
              <Button
                size="xs"
                variant="ghost"
                onClick={() => void edit({ status: "open" }, { action: "reopen", id })}
              >
                Reopen
              </Button>
            ) : null}
          </dd>

          <dt className="text-muted-foreground">Priority</dt>
          <dd>
            {canEdit ? (
              <Select
                value={String(issue.priority ?? "")}
                onValueChange={(next) => {
                  const priority = PRIORITIES.find((entry) => String(entry) === next);
                  if (priority !== undefined && priority !== issue.priority) {
                    void edit({ priority }, { action: "update", id, priority });
                  }
                }}
              >
                <SelectTrigger size="xs" variant="ghost" className="w-auto" aria-label="Priority">
                  <SelectValue>
                    {issue.priority === undefined ? "None" : `P${issue.priority}`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  {PRIORITIES.map((priority) => (
                    <SelectItem key={priority} value={String(priority)}>
                      P{priority}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : (
              <span>{issue.priority === undefined ? "None" : `P${issue.priority}`}</span>
            )}
          </dd>

          <dt className="text-muted-foreground">Holder</dt>
          <dd className="flex min-w-0 items-center gap-2">
            <span className="truncate">{holder ?? issue.assignee ?? "Nobody"}</span>
            {canEdit && !closed ? (
              holder || issue.assignee ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    void edit({ holder: null, status: "open" }, { action: "release", id })
                  }
                >
                  Release
                </Button>
              ) : (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    void edit({ holder: "You", status: "in_progress" }, { action: "claim", id })
                  }
                >
                  Claim
                </Button>
              )
            ) : null}
          </dd>

          <dt className="text-muted-foreground">Labels</dt>
          <dd>
            <EditableLabels
              labels={labels}
              canEdit={canEdit}
              onSave={(next) => {
                const problem = labelProblem(next);
                if (problem === null) {
                  return edit(
                    { labels: next },
                    { action: "update", id, ...labelChanges(labels, next) },
                  );
                }
                setRefusal(problem);
                return Promise.resolve(false);
              }}
            />
          </dd>

          {parent ? (
            <>
              <dt className="text-muted-foreground">Parent</dt>
              <dd className="min-w-0">
                <button
                  type="button"
                  className="w-full cursor-pointer truncate text-left hover:underline"
                  onClick={() => openIssue(parent.id)}
                >
                  <span className="font-mono text-muted-foreground text-xs">{parent.id}</span>{" "}
                  {parent.title}
                </button>
              </dd>
            </>
          ) : null}

          {links.length > 0 ? (
            <>
              <dt className="text-muted-foreground">Pull requests</dt>
              <dd className="flex flex-wrap gap-x-3 gap-y-1">
                {links.map((link) => (
                  <a
                    key={link.url}
                    href={link.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 hover:underline"
                  >
                    <PullRequestGlyph.pullRequest className="size-3.5 text-muted-foreground" />
                    {link.label}
                  </a>
                ))}
              </dd>
            </>
          ) : null}
        </dl>

        <EditableDescription
          description={issue.description ?? ""}
          canEdit={canEdit}
          onSave={(description) => edit({ description }, { action: "update", id, description })}
        />

        {issueTexts(data.issue).map(({ label, text }) => (
          <Section key={label} label={label}>
            <p className="whitespace-pre-wrap text-sm leading-relaxed">{text}</p>
          </Section>
        ))}

        {attachments.length > 0 ? (
          <Section label="Attachments" count={String(attachments.length)}>
            <ZmAttachmentStrip
              environmentId={props.environmentId}
              issueId={data.issue.id}
              attachments={attachments}
              size="full"
            />
          </Section>
        ) : null}

        {data.issue.close_reason && closed ? (
          <Section label="Closed">
            <p className="whitespace-pre-wrap text-sm">{data.issue.close_reason}</p>
          </Section>
        ) : null}

        {data.children.length > 0 ? (
          <ChildProgress issues={data.children} at={detail.dataUpdatedAt} />
        ) : null}

        {data.children.length > 0 ? (
          <Section
            label="Children"
            count={`${data.children.filter((child) => child.status === "closed").length}/${data.children.length}`}
          >
            <ul className="-mx-1.5 flex flex-col" onKeyDown={onListKeyDown}>
              {[...data.children].sort(byWork).map((child) => (
                <IssueLine
                  key={child.id}
                  row={issueRow(child)}
                  shownIn={props.onOpenIssue ? undefined : props.threadRef}
                  peek={peek}
                  onOpen={() => openBelow(child.id)}
                />
              ))}
            </ul>
          </Section>
        ) : null}

        {blockers.length > 0 ? (
          <Section label="Blocked by">
            <ul className="-mx-1.5 flex flex-col" onKeyDown={onListKeyDown}>
              {blockers.map((blocker) => (
                <IssueLine
                  key={blocker.id}
                  row={blocker}
                  shownIn={props.onOpenIssue ? undefined : props.threadRef}
                  peek={peek}
                  onOpen={() => openBelow(blocker.id)}
                />
              ))}
            </ul>
          </Section>
        ) : null}

        <Section label="Comments" count={String(comments.length)}>
          <ol className="flex flex-col gap-3">
            {comments.map((entry) => (
              <li key={entry.id} className="flex flex-col gap-0.5">
                <p className="text-muted-foreground text-xs">
                  {entry.author ?? "You"}
                  {entry.created_at ? (
                    <>
                      {" · "}
                      <Age at={entry.created_at} />
                    </>
                  ) : null}
                </p>
                <p className="whitespace-pre-wrap text-sm">{entry.text}</p>
              </li>
            ))}
          </ol>
          {canEdit ? (
            <div className="flex flex-wrap gap-1 *:has-[textarea]:basis-full">
              <ZmComposer
                openLabel="Comment"
                openIcon={MessageSquare}
                placeholder="Comment"
                submitLabel="Comment"
                onSubmit={(body) =>
                  settle({ comment: body }, () =>
                    comment({
                      environmentId: props.environmentId,
                      input: { workId: `bd:${id}`, body },
                    }),
                  )
                }
              />
              {closed ? null : (
                <ZmComposer
                  openLabel="Close"
                  openIcon={CircleCheck}
                  placeholder="Why it is done"
                  submitLabel="Close"
                  onSubmit={(reason) => edit({ status: "closed" }, { action: "close", id, reason })}
                />
              )}
            </div>
          ) : null}
        </Section>
      </article>
    </ScrollArea>
  );
}

/** Longest trail shown above an issue; a loop or a very deep tree stops here. */
const TRAIL_DEPTH = 4;

/** The issue's parent and, reading its page, the parents above it: the trail, top level first. */
function Ancestors(props: {
  environmentId: EnvironmentId;
  visible: boolean;
  parent: { readonly id: string; readonly title: string };
  /** Ids already in the trail, so a parent loop stops. */
  seen: ReadonlyArray<string>;
  depth: number;
  onOpen: (id: string) => void;
}) {
  const above = useEnvironmentQuery(
    props.visible && props.depth + 1 < TRAIL_DEPTH
      ? zmIssue({ environmentId: props.environmentId, input: { id: props.parent.id } })
      : null,
  );
  const grandparent = above.data?.issue.dependencies?.find(
    (dependency) => dependency.dependency_type === "parent-child",
  );
  return (
    <>
      {grandparent ? <Ancestors {...props} parent={grandparent} depth={props.depth + 1} /> : null}
      <li className="flex min-w-0 shrink items-center gap-1">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className="min-w-0 max-w-40 cursor-pointer truncate rounded-sm hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => props.onOpen(props.parent.id)}
              />
            }
          >
            {props.parent.title}
          </TooltipTrigger>
          <TooltipPopup>
            <span className="font-mono">{props.parent.id}</span> {props.parent.title}
          </TooltipPopup>
        </Tooltip>
        <ChevronRight aria-hidden className="size-3 shrink-0" />
      </li>
    </>
  );
}

/** Children closed per day over 30 days, with today, 7 and 30-day totals. */
function ChildProgress(props: { issues: ReadonlyArray<BdIssue>; at: number }) {
  const [utcOffset] = useState(readerUtcOffset);
  const today = localDay(new Date(props.at).toISOString(), utcOffset);
  const series = closureSeries(props.issues, today, utcOffset);
  const done = props.issues.filter((issue) => issue.status === "closed").length;
  const parts = progressParts({
    total: props.issues.length,
    done,
    month: series.month,
    week: series.week,
    today: series.today,
  });
  return (
    <section aria-label="Progress" className="flex flex-col gap-2">
      <h3 className="flex items-baseline gap-2 font-medium text-muted-foreground text-xs">
        Progress
        <span className="tabular-nums">
          {done}/{props.issues.length}
        </span>
      </h3>
      <ProgressBar parts={parts} className="h-1.5 w-full" />
      <dl className="flex gap-6">
        {(
          [
            { label: "Today", count: series.today },
            { label: "7 days", count: series.week },
            { label: "30 days", count: series.month },
          ] as const
        ).map((entry) => (
          <div key={entry.label} className="flex flex-col-reverse">
            <dt className="text-muted-foreground text-xs">{entry.label}</dt>
            <dd className="font-medium text-base tabular-nums leading-tight">{entry.count}</dd>
          </div>
        ))}
      </dl>
      <DayChart
        dates={series.dates}
        counts={series.perDay}
        barsClassName="h-12"
        caption={
          <>
            <span>{series.dates[0] ? formatDay(series.dates[0]) : null}</span>
            <span>Today</span>
          </>
        }
      />
    </section>
  );
}

function Section(props: { label: string; count?: string; children: React.ReactNode }) {
  return (
    <section aria-label={props.label} className="flex flex-col gap-2">
      <h3 className="flex items-baseline gap-2 font-medium text-muted-foreground text-xs">
        {props.label}
        {props.count === undefined ? null : <span className="tabular-nums">{props.count}</span>}
      </h3>
      {props.children}
    </section>
  );
}

function EditableTitle(props: {
  title: string;
  canEdit: boolean;
  onSave: (title: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null) {
    const heading = <h2 className="font-medium text-base leading-snug">{props.title}</h2>;
    if (!props.canEdit) return heading;
    return (
      <button
        type="button"
        aria-label="Edit title"
        className="cursor-text rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => setDraft(props.title)}
      >
        {heading}
      </button>
    );
  }
  const save = () => {
    const title = draft.trim();
    setDraft(null);
    if (title && title !== props.title) void props.onSave(title);
  };
  return (
    <Input
      autoFocus
      aria-label="Title"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key === "Enter") save();
        if (event.key === "Escape") setDraft(null);
      }}
    />
  );
}

function EditableLabels(props: {
  labels: ReadonlyArray<string>;
  canEdit: boolean;
  onSave: (labels: ReadonlyArray<string>) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft !== null) {
    const save = () => {
      const next = parseLabels(draft);
      setDraft(null);
      const changes = labelChanges(props.labels, next);
      if (changes.addLabels.length + changes.removeLabels.length > 0) void props.onSave(next);
    };
    return (
      <Input
        size="sm"
        autoFocus
        aria-label="Labels"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === "Enter") save();
          if (event.key === "Escape") setDraft(null);
        }}
      />
    );
  }
  const chips =
    props.labels.length === 0 ? (
      <span className="text-muted-foreground">None</span>
    ) : (
      props.labels.map((label) => (
        <Badge key={label} size="sm" variant="outline">
          {label}
        </Badge>
      ))
    );
  if (!props.canEdit) return <span className="flex flex-wrap gap-1">{chips}</span>;
  return (
    <button
      type="button"
      aria-label="Edit labels"
      className="flex cursor-text flex-wrap gap-1 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={() => setDraft(props.labels.join(" "))}
    >
      {chips}
    </button>
  );
}

function EditableDescription(props: {
  description: string;
  canEdit: boolean;
  onSave: (description: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null) {
    return (
      <section aria-label="Description" className="flex flex-col gap-2">
        <h3 className="flex items-center justify-between font-medium text-muted-foreground text-xs">
          Description
          {props.canEdit ? (
            <Button size="xs" variant="ghost" onClick={() => setDraft(props.description)}>
              Edit
            </Button>
          ) : null}
        </h3>
        {props.description ? (
          <p className="whitespace-pre-wrap text-sm leading-relaxed">{props.description}</p>
        ) : (
          <p className="text-muted-foreground text-sm">None</p>
        )}
      </section>
    );
  }
  const save = () => {
    setDraft(null);
    if (draft !== props.description) void props.onSave(draft);
  };
  return (
    <section aria-label="Description" className="flex flex-col gap-2">
      <Textarea
        autoFocus
        aria-label="Description"
        value={draft}
        className="min-h-48"
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) save();
          if (event.key === "Escape") setDraft(null);
        }}
      />
      <div className="flex gap-1">
        <Button size="xs" onClick={save}>
          Save
        </Button>
        <Button size="xs" variant="ghost" onClick={() => setDraft(null)}>
          Cancel
        </Button>
      </div>
    </section>
  );
}

export const zmIssueTab: RightPanelExtension = {
  id: ZM_ISSUE_TAB_ID,
  label: "Issue",
  icon: ListTodo,
  title: (key) => key,
  Content: ZmIssueContent,
};
