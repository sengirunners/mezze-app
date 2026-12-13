import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironmentQuery } from "~/state/query";

import { zmCloudRunDiff } from "../state";

// Runs whose diff is open, shared by the composer's status line and the Cloud runs list.
const openRunsAtom = Atom.make<ReadonlyArray<string>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("zm:cloud-run-diff-open"),
);

const toggleDiff = (runId: string) => {
  const open = appAtomRegistry.get(openRunsAtom);
  appAtomRegistry.set(
    openRunsAtom,
    open.includes(runId) ? open.filter((id) => id !== runId) : [...open, runId],
  );
};

const diffBoxId = (runId: string) => `zm-cloud-run-diff-${runId}`;

/** Shows or hides a Codex cloud run's change, read from the server only while it is shown. */
export function ZmCloudRunDiffButton(props: { readonly runId: string }) {
  const open = useAtomValue(openRunsAtom).includes(props.runId);
  return (
    // Styled as the links it sits beside.
    <button
      type="button"
      className="cursor-pointer text-xs hover:underline focus-visible:outline-2 focus-visible:outline-ring"
      aria-expanded={open}
      aria-controls={diffBoxId(props.runId)}
      onClick={() => toggleDiff(props.runId)}
    >
      {open ? "Hide the diff" : "Show the diff"}
    </button>
  );
}

/** The runs whose diff is open, for a status line that adds nothing while it is closed. */
export function useZmCloudRunDiffsOpen(): ReadonlyArray<string> {
  return useAtomValue(openRunsAtom);
}

/**
 * The run's unified diff as plain text. It is only read: applying it to the checkout is left to
 * the task's own page, since that changes a person's files.
 */
export function ZmCloudRunDiffBox(props: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
}) {
  const open = useAtomValue(openRunsAtom).includes(props.runId);
  const diff = useEnvironmentQuery(
    open
      ? zmCloudRunDiff({ environmentId: props.environmentId, input: { runId: props.runId } })
      : null,
  );
  if (!open) return null;
  return (
    <div id={diffBoxId(props.runId)} className="min-w-0 px-1 py-1.5">
      {diff.data ? (
        <pre className="max-h-80 overflow-auto whitespace-pre rounded-md bg-muted/50 p-2 font-mono text-xs">
          {diff.data.diff}
        </pre>
      ) : (
        <p className="text-muted-foreground text-xs" role={diff.error ? "alert" : "status"}>
          {diff.error ? `Couldn't read the diff: ${diff.error}` : "Reading the diff…"}
        </p>
      )}
    </div>
  );
}
