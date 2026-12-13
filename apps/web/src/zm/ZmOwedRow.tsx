import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { owedView, type OwedAction } from "@t3tools/zm-client/owed";
import { Link } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { useId, useState } from "react";

import { Button } from "~/components/ui/button";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { zmOwed, zmSessionStop } from "./state";
import { decisionRoute } from "./zmDecisionRoute";

/**
 * Fork seam above the composer, once the latest run has settled: what this thread's own zm
 * session left unfinished, one plain sentence and at most one action per row. Nothing owed, or
 * no zm session behind the thread, shows nothing: exceptions, not activity.
 */
export function ZmOwedRow(props: { threadRef: ScopedThreadRef | null; turnEnded: boolean }) {
  const { threadRef, turnEnded } = props;
  // Keyed by thread: ChatView keeps this mounted across thread switches.
  const [gapsOpenFor, setGapsOpenFor] = useState<string | null>(null);
  const gapsId = useId();
  const owed = useEnvironmentQuery(
    threadRef && turnEnded
      ? zmOwed({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  if (!threadRef || !turnEnded) return null;
  const view = owedView(owed.data);
  const showGaps = gapsOpenFor === threadRef.threadId;
  // A failed first check is not "nothing owed": say so in one muted line.
  if (owed.data === null && owed.error !== null) {
    return (
      <p className="mb-2 px-2.5 text-xs text-muted-foreground">
        Could not check what this chat left running.
      </p>
    );
  }
  if (view.rows.length === 0) return null;
  return (
    <section
      aria-label="Still running from this chat"
      className="mb-2 flex flex-col gap-1 rounded-lg border border-border bg-background px-2.5 py-2 text-xs"
    >
      <h2 className="font-medium text-foreground">Still running from this chat</h2>
      <ul className="flex flex-col gap-1">
        {view.rows.map((row) => (
          <li key={row.key} className="flex min-h-6 min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 break-words text-sm">{row.sentence}</span>
            {row.action ? (
              <OwedRowAction
                action={row.action}
                environmentId={threadRef.environmentId}
                onChanged={owed.refresh}
              />
            ) : null}
          </li>
        ))}
      </ul>
      {owed.error !== null || view.incomplete ? (
        <p className="text-muted-foreground">
          {owed.error !== null
            ? "Could not refresh this just now; it may be out of date."
            : "Part of this could not be checked just now."}
        </p>
      ) : null}
      {view.unknown.length > 0 ? (
        <div className="text-muted-foreground">
          <button
            type="button"
            aria-expanded={showGaps}
            aria-controls={gapsId}
            className="cursor-pointer text-left outline-none hover:underline focus-visible:underline"
            onClick={() => setGapsOpenFor(showGaps ? null : threadRef.threadId)}
          >
            Work started outside zm may not show here · {showGaps ? "Hide" : "Details"}
          </button>
          <ul id={gapsId} hidden={!showGaps} className="mt-1 flex flex-col">
            {view.unknown.map((gap) => (
              <li key={`${gap.kind}:${gap.name}:${gap.why}`}>
                {gap.name.replaceAll("_", " ")}: {gap.why}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function OwedRowAction(props: {
  action: OwedAction;
  environmentId: EnvironmentId;
  onChanged: () => void;
}) {
  const { action } = props;
  if (action.kind === "open_url") {
    return (
      <Button
        size="xs"
        variant="ghost"
        render={<a href={action.url} target="_blank" rel="noreferrer" />}
      >
        Open
      </Button>
    );
  }
  if (action.kind === "open_decisions") {
    return (
      <Button
        size="xs"
        variant="ghost"
        render={<Link {...decisionRoute(props.environmentId, action.askId)} />}
      >
        Open
      </Button>
    );
  }
  return (
    <StopHelper
      address={action.address}
      environmentId={props.environmentId}
      onStopped={props.onChanged}
    />
  );
}

/** Stop, confirmed once; hidden without the scope to stop a session. */
function StopHelper(props: {
  address: string;
  environmentId: EnvironmentId;
  onStopped: () => void;
}) {
  const stop = useAtomCommand(zmSessionStop, "stop the helper");
  const canStop = useAtomValue(zmSessionStop.permissionAtom(props.environmentId));
  const [confirming, setConfirming] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopped, setStopped] = useState(false);
  if (!canStop) return null;
  if (stopped) return <span className="shrink-0 text-muted-foreground">Stopped</span>;
  if (!confirming) {
    return (
      <Button size="xs" variant="ghost" onClick={() => setConfirming(true)}>
        Stop
      </Button>
    );
  }
  return (
    <span className="flex shrink-0 gap-1">
      <Button
        size="xs"
        variant="destructive"
        disabled={stopping}
        onClick={async () => {
          setStopping(true);
          const result = await stop({
            environmentId: props.environmentId,
            input: { address: props.address },
          });
          setStopping(false);
          setConfirming(false);
          if (result._tag === "Success") {
            setStopped(true);
            props.onStopped();
          }
        }}
      >
        Stop it
      </Button>
      <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>
        Cancel
      </Button>
    </span>
  );
}
