import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { askHeadline } from "@t3tools/zm-client/decisions";
import type { ZmDecision } from "@t3tools/zm-client/schema";
import { Check, ListTodo, Pencil, X } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useAtomCommand } from "~/state/use-atom-command";

import { zmAskWithdraw, zmDecisionsChanged, zmLaneStart } from "../state";
import {
  type StartedLane,
  clearLaneNotes,
  flushLiveLanes,
  hideStarted,
  startLane,
  useLiveLanes,
} from "./liveLanes";

const SHOWN = 3;
// laneCard's context opens with this; the scope a person edits is the rest.
const HEARD = /^Heard while you recorded:\s*/;

const scopeOf = (entry: ZmDecision) => entry.ask?.card?.context?.replace(HEARD, "") ?? "";

/**
 * Work suggested while recording, each a zm ask on the thread's work item (the phone sees them
 * too). Start files and dispatches it, the pencil edits its title and scope first, X withdraws
 * it. Above the composer, so it never covers the draft or the recording's controls.
 */
export function ZmLaneAsks(props: {
  threadRef: ScopedThreadRef;
  /** This thread's open lane asks. */
  entries: ReadonlyArray<ZmDecision>;
}) {
  const { threadRef, entries } = props;
  const targetKey = scopedThreadKey(threadRef);
  const lanes = useLiveLanes(targetKey);
  const withdraw = useAtomCommand(zmAskWithdraw, { label: "withdraw suggestion" });
  const canWithdraw = useAtomValue(zmAskWithdraw.permissionAtom(threadRef.environmentId));
  const [expanded, setExpanded] = useState(false);
  const [clearing, setClearing] = useState(false);
  // Withdrawn here, hidden until the next read drops them.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());

  const open = entries.filter((entry) => !gone.has(entry.ask!.id)).toReversed();
  const started = lanes?.started ?? [];
  if (open.length === 0 && !lanes) return null;

  const changed = () => appAtomRegistry.update(zmDecisionsChanged, (count) => count + 1);
  const withdrawOne = async (entry: ZmDecision) => {
    if (!entry.project_slug) return false;
    const result = await withdraw({
      environmentId: threadRef.environmentId,
      input: { id: entry.ask!.id, project: entry.project_slug },
    });
    if (result._tag !== "Success") return false;
    setGone((current) => new Set(current).add(entry.ask!.id));
    return true;
  };
  const clearAll = async () => {
    setClearing(true);
    for (const entry of open) await withdrawOne(entry);
    clearLaneNotes(targetKey);
    setClearing(false);
    changed();
  };

  const shown = expanded ? open : open.slice(0, SHOWN);
  const count = open.length;
  const headline = lanes?.listening
    ? count === 0
      ? "Listening for work to start"
      : `Listening · ${count} to start`
    : count === 0
      ? "Started from your recording"
      : `${count} suggested from your recording`;
  const withdrawable = canWithdraw && open.some((entry) => entry.project_slug);

  return (
    <section
      aria-label="Suggested work"
      className="mb-2 flex flex-col rounded-lg border border-border bg-background py-1 text-xs"
    >
      <div className="flex min-h-7 items-center gap-1.5 px-2.5 text-muted-foreground">
        {lanes?.listening ? (
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-destructive" />
        ) : (
          <ListTodo aria-hidden className="size-3.5 shrink-0" />
        )}
        <span className="min-w-0 flex-1 truncate">{headline}</span>
        {lanes?.thinking || clearing ? <Spinner /> : null}
        {lanes?.listening ? (
          <Button size="xs" variant="ghost-muted" onClick={() => flushLiveLanes(targetKey)}>
            Suggest now
          </Button>
        ) : null}
        {count > 0 && withdrawable ? (
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={clearing}
            onClick={() => void clearAll()}
          >
            {count === 1 ? "Clear" : `Clear all ${count}`}
          </Button>
        ) : count === 0 && !lanes?.listening ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Hide"
            title="Hide"
            onClick={() => clearLaneNotes(targetKey)}
          >
            <X />
          </Button>
        ) : null}
      </div>
      {lanes?.problem ? (
        <p className="px-2.5 pb-1 text-muted-foreground">No suggestions: {lanes.problem}</p>
      ) : null}
      {started.length > 0 || shown.length > 0 ? (
        <ul className="flex flex-col">
          {started.map((entry) => (
            <StartedRow key={entry.id} entry={entry} targetKey={targetKey} />
          ))}
          {shown.map((entry) => (
            <LaneRow
              key={entry.ask!.id}
              entry={entry}
              threadRef={threadRef}
              canWithdraw={canWithdraw}
              onWithdraw={async () => {
                if (await withdrawOne(entry)) changed();
              }}
            />
          ))}
        </ul>
      ) : null}
      {count > SHOWN ? (
        <button
          type="button"
          className="cursor-pointer self-start px-2.5 py-0.5 text-muted-foreground hover:text-foreground"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "Show fewer" : `${count - SHOWN} more`}
        </button>
      ) : null}
    </section>
  );
}

function StartedRow(props: { entry: StartedLane; targetKey: string }) {
  const { entry } = props;
  return (
    <li className="flex min-w-0 items-start gap-2 px-2.5 py-1">
      <Check aria-hidden className="mt-0.5 size-3.5 shrink-0 text-success" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm">{entry.title}</span>
        <span className="line-clamp-2 text-muted-foreground">
          Filed as {entry.issueId}. {entry.note ?? "A lane is starting on it."}
        </span>
      </div>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label="Hide"
        title="Hide"
        onClick={() => hideStarted(props.targetKey, entry.id)}
      >
        <X />
      </Button>
    </li>
  );
}

function LaneRow(props: {
  entry: ZmDecision;
  threadRef: ScopedThreadRef;
  canWithdraw: boolean;
  onWithdraw: () => Promise<void>;
}) {
  const { entry, threadRef } = props;
  const ask = entry.ask!;
  const title = askHeadline(ask);
  const scope = scopeOf(entry);
  const canStart = useAtomValue(zmLaneStart.permissionAtom(threadRef.environmentId));
  const [editing, setEditing] = useState<{ title: string; scope: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const project = entry.project_slug;

  const start = async () => {
    if (!project || busy) return;
    setBusy(true);
    setProblem(null);
    const steerTitle = editing?.title.trim();
    const steerScope = editing?.scope.trim();
    const failed = await startLane(
      threadRef,
      {
        id: ask.id,
        project,
        ...(steerTitle && steerTitle !== title ? { title: steerTitle } : {}),
        ...(steerScope && steerScope !== scope ? { detail: steerScope } : {}),
      },
      steerTitle || title,
    );
    setBusy(false);
    if (failed) return setProblem(failed);
    setEditing(null);
  };

  if (editing) {
    return (
      <li className="flex flex-col gap-1.5 px-2.5 py-1.5">
        <Input
          size="compact"
          aria-label="Title"
          value={editing.title}
          autoFocus
          onChange={(event) => setEditing({ ...editing, title: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === "Enter") void start();
            if (event.key === "Escape") setEditing(null);
          }}
        />
        <Textarea
          size="sm"
          rows={2}
          aria-label="Scope"
          value={editing.scope}
          onChange={(event) => setEditing({ ...editing, scope: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === "Escape") setEditing(null);
          }}
        />
        {problem ? <p className="text-destructive-foreground">{problem}</p> : null}
        <div className="flex items-center justify-end gap-1">
          {busy ? <Spinner /> : null}
          <Button size="xs" variant="ghost" onClick={() => setEditing(null)}>
            Cancel
          </Button>
          <Button size="xs" disabled={busy || !editing.title.trim()} onClick={() => void start()}>
            Start
          </Button>
        </div>
      </li>
    );
  }

  return (
    <li className="flex min-w-0 items-start gap-2 px-2.5 py-1">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm">{title}</span>
        <span
          className={
            problem
              ? "line-clamp-2 text-destructive-foreground"
              : "line-clamp-2 text-muted-foreground"
          }
        >
          {problem ?? scope}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {busy ? <Spinner /> : null}
        {canStart && project ? (
          <>
            <Button size="xs" variant="outline" disabled={busy} onClick={() => void start()}>
              {problem ? "Retry" : "Start"}
            </Button>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label="Edit before starting"
              title="Edit before starting"
              disabled={busy}
              onClick={() => setEditing({ title, scope })}
            >
              <Pencil />
            </Button>
          </>
        ) : null}
        {props.canWithdraw && project ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Withdraw suggestion"
            title="Withdraw suggestion"
            disabled={busy}
            onClick={() => void props.onWithdraw()}
          >
            <X />
          </Button>
        ) : null}
      </div>
    </li>
  );
}
