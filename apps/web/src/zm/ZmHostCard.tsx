import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type { ZmHostShareResult } from "@t3tools/zm-client/host";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { Check, ChevronRight, CircleAlert, Copy, Laptop, RefreshCw } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { namedClipboardTarget, useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { zmHostDoctor, zmHostShare } from "./state";
import {
  hostCheckFailure,
  hostChecks,
  hostHeadline,
  rootCommandLead,
  hostReady,
  NO_POOL,
  parseImages,
  type HostTone,
  shareFailureNote,
  sharePool,
  sizeOutcome,
} from "./zmHost.logic";

const TONE_DOT: Record<HostTone, string> = {
  ok: "bg-success",
  warn: "bg-warning",
  bad: "bg-destructive",
};

const OUTCOME_LABEL = {
  bound: "bound",
  failed: "failed",
  "still-bound": "still bound from before",
  planned: "would run",
} as const;

/**
 * "This machine as a host": what `zm host doctor` found and, for the machine's owner, `zm host
 * share`. A host that can lend collapses to one line; one that cannot opens on what is missing.
 * Absent when this machine's zm has no `host` command.
 */
export function ZmHostCard(props: {
  environmentId: EnvironmentId;
  visible: boolean;
  /** Called after a share, so the machines list shows what got bound. */
  onShared: () => void;
}) {
  const doctor = useEnvironmentQuery(
    props.visible ? zmHostDoctor({ environmentId: props.environmentId, input: {} }) : null,
  );
  const [opened, setOpened] = useState<boolean | undefined>(undefined);
  const report = doctor.data;
  if (report === null) {
    // A zm without `host` has nothing to show; a failed or timed out check says so.
    if (doctor.error === null || hostCheckFailure(doctor.failure) === "absent") return null;
    return (
      <p className="mx-2 mt-2 flex h-8 items-center gap-2 rounded-md border px-2 text-sm text-muted-foreground">
        <CircleAlert className="size-3.5 shrink-0 text-warning-foreground" />
        <span className="min-w-0 flex-1 truncate">Host check failed</span>
        <Button size="xs" variant="ghost-muted" onClick={() => doctor.refresh()}>
          <RefreshCw />
          Re-check
        </Button>
      </p>
    );
  }
  const ready = hostReady(report);
  const open = opened ?? !ready;
  const checks = hostChecks(report);
  const worst = checks.some((check) => check.tone === "bad") ? "bad" : ready ? "ok" : "warn";
  return (
    <section aria-label="Machine as a host" className="mx-2 mt-2 rounded-md border">
      <button
        type="button"
        aria-expanded={open}
        className="flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left outline-none hover:bg-accent/60 focus-visible:bg-accent/60"
        onClick={() => setOpened(!open)}
      >
        <ChevronRight
          className={cn("size-3.5 shrink-0 text-muted-foreground", open && "rotate-90")}
        />
        <Laptop className="size-3.5 shrink-0 text-muted-foreground" />
        <span className={cn("size-2 shrink-0 rounded-full", TONE_DOT[worst])} aria-hidden />
        <span className="min-w-0 flex-1 truncate text-sm">{hostHeadline(report)}</span>
      </button>
      {open ? (
        <div className="flex flex-col gap-2 border-t px-3 py-2 text-xs">
          <ul aria-label="Checklist" className="flex flex-col gap-0.5">
            {checks.map((check) => (
              <li key={check.label} className="flex min-w-0 items-baseline gap-2">
                <span
                  className={cn(
                    "size-1.5 shrink-0 translate-y-px rounded-full",
                    TONE_DOT[check.tone],
                  )}
                  aria-hidden
                />
                <span className="w-16 shrink-0 text-muted-foreground">{check.label}</span>
                <span className="min-w-0 flex-1 break-words">{check.detail}</span>
              </li>
            ))}
          </ul>
          {(report.sizes ?? []).length > 0 ? (
            <p className="text-muted-foreground">
              Sizes ({Math.round(report.share * 100)}% of it, two of each fit):{" "}
              <span className="font-mono text-foreground">
                {(report.sizes ?? []).map((size) => size.name).join(" ")}
              </span>
            </p>
          ) : null}
          {report.root_command ? (
            <RootCommand lead={rootCommandLead(report)} command={report.root_command} />
          ) : null}
          {ready ? (
            <Share
              environmentId={props.environmentId}
              layer={report.best_layer}
              pools={report.pools ?? []}
              onShared={() => {
                doctor.refresh();
                props.onShared();
              }}
            />
          ) : null}
          <Button
            size="xs"
            variant="ghost-muted"
            className="self-start"
            onClick={() => doctor.refresh()}
          >
            <RefreshCw />
            Re-check
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function RootCommand(props: { lead: string; command: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: namedClipboardTarget("root command"),
  });
  return (
    <div className="flex flex-col gap-1">
      <p className="text-muted-foreground">{props.lead}</p>
      <div className="flex min-w-0 items-start gap-1.5 rounded-md bg-muted px-2 py-1.5">
        <code className="min-w-0 flex-1 break-all font-mono text-2xs">{props.command}</code>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Copy root command"
          onClick={() => copyToClipboard(props.command, undefined)}
        >
          {isCopied ? <Check /> : <Copy />}
        </Button>
      </div>
    </div>
  );
}

const NONE_LABEL = "None (the machine's own project)";

type Shown = { readonly result: ZmHostShareResult; readonly dryRun: boolean };

function Share(props: {
  environmentId: EnvironmentId;
  layer: string | undefined;
  /** Pools this machine joined; Share names one, or waits for a choice among several. */
  pools: ReadonlyArray<string>;
  onShared: () => void;
}) {
  const share = useAtomCommand(zmHostShare, "share the machine");
  // Share is the owner's call (access scope); everyone else sees the checklist only.
  const allowed = useAtomValue(zmHostShare.permissionAtom(props.environmentId));
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"preview" | "share" | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  if (!allowed) return null;
  const images = parseImages(text);
  const { pool, mustPick } = sharePool(props.pools, picked);
  const canRun = images.invalid.length === 0 && busy === null && !mustPick;

  const run = async (dryRun: boolean) => {
    setBusy(dryRun ? "preview" : "share");
    setShown(null);
    setNote(null);
    const layer = props.layer === "oci" || props.layer === "tart" ? props.layer : undefined;
    const outcome = await share({
      environmentId: props.environmentId,
      input: {
        images: images.valid,
        dryRun,
        ...(layer === undefined ? {} : { layer }),
        ...(pool === undefined ? {} : { pool }),
      },
    });
    setBusy(null);
    setShown(outcome._tag === "Success" ? { result: outcome.value, dryRun } : null);
    setNote(
      outcome._tag === "Success"
        ? null
        : shareFailureNote(Option.getOrNull(Cause.findErrorOption(outcome.cause))),
    );
    // Whatever got bound, even by a share that failed or was cut off, shows in the lists.
    if (!dryRun) props.onShared();
  };

  return (
    <div className="flex flex-col gap-1.5">
      <label className="flex flex-col gap-1">
        <span className="text-muted-foreground">
          Image (optional, one per line): name@sha256:&lt;64 hex&gt;. Blank uses zm's default.
        </span>
        <Textarea
          size="sm"
          rows={2}
          value={text}
          spellCheck={false}
          aria-invalid={images.invalid.length > 0}
          placeholder="registry.example/runner@sha256:…"
          onChange={(event) => {
            setText(event.target.value);
            setShown(null);
            setNote(null);
          }}
        />
      </label>
      {images.invalid.length > 0 ? (
        <p role="alert" className="flex items-start gap-1 text-warning-foreground">
          <CircleAlert className="mt-px size-3.5 shrink-0" />
          <span className="min-w-0 break-all">
            Not pinned: {images.invalid.join(", ")}. Use name@sha256: and 64 lowercase hex digits.
          </span>
        </p>
      ) : null}
      {props.pools.length > 1 ? (
        <div className="flex items-center gap-1.5">
          <span className="text-muted-foreground">Lend to pool</span>
          <Select
            value={pool ?? (picked === NO_POOL ? NO_POOL : null)}
            onValueChange={(next) => {
              setPicked(typeof next === "string" ? next : null);
              setShown(null);
              setNote(null);
            }}
          >
            <SelectTrigger size="xs" className="w-auto min-w-0" aria-label="Pool">
              <SelectValue>
                {pool ?? (picked === NO_POOL ? NONE_LABEL : "Choose a pool")}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              <SelectItem value={NO_POOL}>{NONE_LABEL}</SelectItem>
              {props.pools.map((name) => (
                <SelectItem key={name} value={name}>
                  {name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      ) : null}
      <div className="flex items-center gap-1.5">
        <Button size="xs" variant="outline" disabled={!canRun} onClick={() => void run(true)}>
          {busy === "preview" ? <Spinner /> : null}
          Preview
        </Button>
        <Button size="xs" disabled={!canRun} onClick={() => void run(false)}>
          {busy === "share" ? <Spinner /> : null}
          {pool === undefined ? "Share" : `Share to pool ${pool}`}
        </Button>
        {busy === "share" ? (
          <span className="text-muted-foreground">
            Pulling and testing each size, a few minutes
          </span>
        ) : null}
      </div>
      {note ? (
        <p role="alert" className="whitespace-pre-wrap break-words text-warning-foreground">
          {note}
        </p>
      ) : null}
      {shown?.result.pool ? (
        <p className="text-muted-foreground">
          {shown.dryRun ? "Asks zm to lend" : "Asked zm to lend"} to pool{" "}
          <span className="font-mono text-foreground">{shown.result.pool}</span>
        </p>
      ) : null}
      {shown ? <Results shown={shown} /> : null}
    </div>
  );
}

function Results(props: { shown: Shown }) {
  const { result, dryRun } = props.shown;
  const sizes = result.sizes ?? [];
  return (
    <ul aria-label={dryRun ? "Preview" : "Share results"} className="flex flex-col gap-0.5">
      {sizes.map((entry) => {
        const outcome = sizeOutcome(entry, dryRun);
        return (
          <li key={entry.binding} className="flex min-w-0 items-baseline gap-2">
            <span className="w-14 shrink-0 font-mono">{entry.size.name}</span>
            <span
              className={cn(
                "shrink-0",
                outcome === "bound" && "text-success-foreground",
                outcome === "failed" && "text-destructive-foreground",
                outcome === "still-bound" && "text-warning-foreground",
                outcome === "planned" && "text-muted-foreground",
              )}
            >
              {OUTCOME_LABEL[outcome]}
            </span>
            {entry.error ? (
              <span className="min-w-0 flex-1 break-words text-muted-foreground">
                {entry.error}
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
