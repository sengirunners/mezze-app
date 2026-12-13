import { useAtomValue } from "@effect/atom-react";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { plainDateTime } from "@t3tools/zm-client/automationList";
import { CopyIcon, FileText } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { Section } from "./automationSection";
import {
  zmAutomationRecordResolve,
  zmAutomationRecordVersions,
  zmAutomationRecords,
  zmAutomationSecretSet,
  zmAutomationTeam,
} from "./state";
import { type RecordRow, recordStatus } from "./zmRecordStatus.logic";

const KIND_LABEL: Record<RecordRow["kind"], string> = {
  conflict: "Conflict",
  secret: "Needs secret",
  unapplied: "Not applied",
  hold: "Hold",
  held: "Waiting for zm",
  unlinked: "Not in zm",
};

/**
 * This home's jobs as zm records: a lost claim and its takeover command, "definitions as of"
 * while zm is down, and each record a person must act on, with the action beside it.
 */
export function ZmAutomationRecords(props: {
  environmentId: EnvironmentId;
  visible: boolean;
  titleOf: (taskId: string) => string | undefined;
  onOpenFile: (taskId: string, title: string) => void;
  onChanged: () => void;
}) {
  const { environmentId } = props;
  const atom = props.visible ? zmAutomationRecords({ environmentId, input: {} }) : null;
  const records = useEnvironmentQuery(atom);
  const { refresh } = useEnvironmentQueryRefresh(atom);
  const canOperate = useAtomValue(zmAutomationRecordResolve.permissionAtom(environmentId));
  const [open, setOpen] = useState(true);
  // A record not built here yet has only zm's name; the Team list already reads it.
  const needsNames = records.data?.links.some((link) => !link.present) ?? false;
  const team = useEnvironmentQuery(
    props.visible && needsNames ? zmAutomationTeam({ environmentId, input: {} }) : null,
  );
  // An older server without the route, or one not reachable: the list above says so.
  if (!records.data) return null;
  const names = new Map(
    team.data?.projects.flatMap((project) =>
      project.automations.map((job) => [job.id, job.name] as const),
    ),
  );
  const status = recordStatus(
    records.data,
    (taskId, recordId) =>
      props.titleOf(taskId) ?? (recordId === null ? undefined : names.get(recordId)) ?? taskId,
  );
  if (status === null) return null;
  const { claim, unreachable, rows } = status;
  if (claim === null && unreachable === null && !status.importing && rows.length === 0) {
    return null;
  }
  const changed = () => {
    refresh();
    props.onChanged();
  };
  return (
    <Section
      title="zm records"
      count={rows.length}
      rollup={claim !== null ? "This machine can't run its jobs" : `${rows.length} need you`}
      {...(claim !== null || rows.some((row) => row.kind !== "held") ? { tone: "warning" } : {})}
      open={open}
      onToggle={() => setOpen((current) => !current)}
    >
      {claim !== null ? <ClaimLost why={claim.why} command={claim.command} /> : null}
      {unreachable !== null ? (
        <li className="px-1.5 py-1 text-muted-foreground text-xs" role="status">
          {unreachable.asOf === null
            ? "zm has not answered since this server started; jobs run from their last copy here."
            : `zm is unreachable; jobs run from the definitions as of ${plainDateTime(unreachable.asOf) ?? unreachable.asOf}.`}
        </li>
      ) : null}
      {status.importing ? (
        <li className="px-1.5 py-1 text-muted-foreground text-xs" role="status">
          Importing this machine's jobs into zm; changes wait until it finishes.
        </li>
      ) : null}
      {rows.map((row) => (
        <RecordRowItem
          key={row.taskId}
          environmentId={environmentId}
          row={row}
          canOperate={canOperate}
          onOpenFile={() => props.onOpenFile(row.taskId, row.title)}
          onChanged={changed}
        />
      ))}
    </Section>
  );
}

function ClaimLost(props: { why: string; command: string | null }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <li className="flex flex-col gap-1 px-1.5 py-1.5 text-xs" role="alert">
      <span className="text-warning-foreground">{props.why}</span>
      {props.command === null ? null : (
        <>
          <span className="text-muted-foreground">
            To move the home's jobs to this install, propose a takeover; a person approves it:
          </span>
          <span className="flex min-w-0 items-start gap-1">
            <code className="min-w-0 flex-1 rounded bg-muted px-1.5 py-1 font-mono [overflow-wrap:anywhere] select-text">
              {props.command}
            </code>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={isCopied ? "Copied" : "Copy command"}
              onClick={() => copyToClipboard(props.command!)}
            >
              <CopyIcon />
            </Button>
          </span>
        </>
      )}
    </li>
  );
}

/** One call at a time per row; its failure shows under the row. */
function useRowWrite(onChanged: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async <A,>(call: () => Promise<AtomCommandResult<A, unknown>>) => {
    setBusy(true);
    setError(null);
    // `.finally` rather than try/finally, which React Compiler cannot compile.
    const result = await call().finally(() => setBusy(false));
    onChanged();
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        setError(failure instanceof Error ? failure.message : String(failure));
      }
      return undefined;
    }
    return result.value;
  };
  return { busy, error, setError, run };
}

function RecordRowItem(props: {
  environmentId: EnvironmentId;
  row: RecordRow;
  canOperate: boolean;
  onOpenFile: () => void;
  onChanged: () => void;
}) {
  const { environmentId, row } = props;
  const write = useRowWrite(props.onChanged);
  const resolve = useAtomCommand(zmAutomationRecordResolve, {
    label: "automation record resolve",
    reportFailure: false,
  });
  const setSecret = useAtomCommand(zmAutomationSecretSet, {
    label: "automation secret set",
    reportFailure: false,
  });
  const [secret, setSecretText] = useState("");
  const [comparing, setComparing] = useState(false);
  const act = (action: "keepLocal" | "takeZm" | "sendToZm") =>
    write.run(() => resolve({ environmentId, input: { taskId: row.taskId, action } }));
  const applySecret = async () => {
    if (row.recordId === null) return;
    const recordId = row.recordId;
    const result = await write.run(() => setSecret({ environmentId, input: { recordId, secret } }));
    if (result === undefined) return;
    if (result.applied) setSecretText("");
    else write.setError(result.error ?? "zm's version could not be applied here.");
  };
  const disabled = !props.canOperate || write.busy;
  return (
    <li className="flex min-w-0 flex-col gap-1 rounded-md px-1.5 py-1.5">
      <span className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm">{row.title}</span>
        <span
          className={
            row.kind === "held"
              ? "shrink-0 text-muted-foreground text-xs"
              : "shrink-0 text-warning-foreground text-xs"
          }
        >
          {KIND_LABEL[row.kind]}
        </span>
        {row.present ? (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`Open ${row.title}'s file`}
            onClick={props.onOpenFile}
          >
            <FileText />
          </Button>
        ) : null}
      </span>
      <span className="text-muted-foreground text-xs [overflow-wrap:anywhere]">{row.text}</span>
      {row.kind === "secret" ? (
        <form
          className="flex items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            void applySecret();
          }}
        >
          <Input
            size="sm"
            type="password"
            autoComplete="off"
            aria-label={`Signing secret for ${row.title}`}
            placeholder="Webhook signing secret"
            value={secret}
            onChange={(event) => {
              setSecretText(event.target.value);
              write.setError(null);
            }}
          />
          <Button size="xs" type="submit" disabled={disabled || secret.trim() === ""}>
            Apply
          </Button>
        </form>
      ) : null}
      {row.kind === "conflict" ? (
        comparing ? (
          <ConflictVersions
            environmentId={environmentId}
            taskId={row.taskId}
            disabled={disabled}
            onKeepLocal={() => void act("keepLocal")}
            onTakeZm={() => void act("takeZm")}
            onClose={() => setComparing(false)}
          />
        ) : (
          <span className="flex gap-1.5">
            <Button size="xs" variant="outline" onClick={() => setComparing(true)}>
              Compare versions
            </Button>
          </span>
        )
      ) : null}
      {row.kind === "unlinked" ? (
        <span className="flex gap-1.5">
          <Button
            size="xs"
            variant="outline"
            disabled={disabled}
            onClick={() => void act("sendToZm")}
          >
            Send to zm
          </Button>
        </span>
      ) : null}
      {write.error === null ? null : (
        <span className="text-destructive text-xs [overflow-wrap:anywhere]" role="alert">
          {write.error}
        </span>
      )}
    </li>
  );
}

/** Both files, this machine's first, and the two answers under them. */
function ConflictVersions(props: {
  environmentId: EnvironmentId;
  taskId: string;
  disabled: boolean;
  onKeepLocal: () => void;
  onTakeZm: () => void;
  onClose: () => void;
}) {
  const versions = useEnvironmentQuery(
    zmAutomationRecordVersions({
      environmentId: props.environmentId,
      input: { taskId: props.taskId },
    }),
  );
  if (!versions.data) {
    return (
      <span className="text-muted-foreground text-xs" role="status">
        {versions.error ?? "Reading both versions…"}
      </span>
    );
  }
  const { local, zm } = versions.data;
  return (
    <div className="flex flex-col gap-1.5">
      <VersionText label="On this machine" text={local ?? "This task is no longer here."} />
      <VersionText
        label={versions.data.zmRev === null ? "In zm" : `In zm (revision ${versions.data.zmRev})`}
        text={zm ?? "zm deleted this job."}
      />
      <span className="flex flex-wrap gap-1.5">
        <Button size="xs" variant="outline" disabled={props.disabled} onClick={props.onKeepLocal}>
          Keep local
        </Button>
        <Button size="xs" variant="outline" disabled={props.disabled} onClick={props.onTakeZm}>
          Take zm
        </Button>
        <Button size="xs" variant="ghost" onClick={props.onClose}>
          Close
        </Button>
      </span>
    </div>
  );
}

function VersionText(props: { label: string; text: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-muted-foreground text-xs">{props.label}</span>
      <pre className="max-h-48 overflow-auto rounded bg-muted px-1.5 py-1 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere] select-text">
        {props.text}
      </pre>
    </div>
  );
}
