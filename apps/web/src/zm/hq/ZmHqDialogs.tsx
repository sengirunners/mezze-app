import { CircleCheck, CircleX } from "lucide-react";
import type { ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";

import {
  failedChecks,
  ineligibleReason,
  standbyConfirm,
  swapAllowed,
  swapConfirm,
  type FormatAt,
} from "./hq.logic";
import type { HqCandidate, HqStandbyPreview, HqSwapPlan } from "./hqModel";

function DialogBody(props: { children: ReactNode }) {
  return (
    <div className="flex max-h-[60vh] min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 pb-4 text-sm">
      {props.children}
    </div>
  );
}

function Bullets(props: { lines: readonly string[] }) {
  return (
    <ul className="flex list-disc flex-col gap-1.5 pl-5">
      {props.lines.map((line) => (
        <li key={line} className="min-w-0 [overflow-wrap:anywhere]">
          {line}
        </li>
      ))}
    </ul>
  );
}

/** Each machine is eligible or says why not in plain words; the confirm shows HQ's own numbers. */
export function ZmHqStandbyDialog(props: {
  open: boolean;
  candidates: { data: readonly HqCandidate[] | null; error: string | null };
  picked: string | null;
  preview: { data: HqStandbyPreview | null; error: string | null; pending: boolean };
  formatAt: FormatAt;
  busy: boolean;
  onPick: (machine: string) => void;
  onBack: () => void;
  onConfirm: (machine: string) => void;
  onClose: () => void;
}) {
  const { picked, preview } = props;
  const confirm =
    picked !== null && preview.data !== null ? standbyConfirm(picked, preview.data) : null;
  return (
    <AlertDialog open={props.open} onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <AlertDialogPopup>
        <AlertDialogHeader className="shrink-0">
          <AlertDialogTitle>{confirm?.title ?? "Choose a standby"}</AlertDialogTitle>
          <AlertDialogDescription>
            {picked === null ? "Pick one of the team's machines." : "Check what this does first."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <DialogBody>
          {picked === null ? (
            props.candidates.error !== null ? (
              <p className="text-destructive-foreground">Could not list the team's machines.</p>
            ) : props.candidates.data === null ? (
              <Spinner />
            ) : (
              <ul className="flex flex-col gap-1" aria-label="Team machines">
                {props.candidates.data.map((candidate) => (
                  <li key={candidate.machine}>
                    <button
                      type="button"
                      aria-disabled={candidate.ineligible !== null}
                      onClick={() =>
                        candidate.ineligible === null ? props.onPick(candidate.machine) : undefined
                      }
                      className={cn(
                        "flex min-h-11 w-full min-w-0 flex-col items-start rounded-md border px-3 py-2 text-left",
                        candidate.ineligible === null
                          ? "hover:bg-accent/50"
                          : "cursor-not-allowed border-dashed bg-muted/50",
                      )}
                    >
                      <span className="font-medium">{candidate.machine}</span>
                      <span
                        className={cn(
                          "text-xs",
                          candidate.ineligible === null
                            ? "text-muted-foreground"
                            : "text-foreground/80",
                        )}
                      >
                        {candidate.ineligible === null
                          ? "can be the standby"
                          : ineligibleReason(candidate.ineligible, props.formatAt)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : preview.error !== null ? (
            <p className="text-destructive-foreground">Could not read what this would do.</p>
          ) : confirm === null ? (
            <Spinner />
          ) : (
            <Bullets lines={confirm.lines} />
          )}
        </DialogBody>
        <AlertDialogFooter>
          {picked !== null ? (
            <Button size="xl" variant="outline" onClick={props.onBack} disabled={props.busy}>
              Back
            </Button>
          ) : null}
          <AlertDialogClose render={<Button size="xl" variant="outline" disabled={props.busy} />}>
            Cancel
          </AlertDialogClose>
          {picked !== null ? (
            <Button
              size="xl"
              disabled={confirm === null || props.busy}
              onClick={() => props.onConfirm(picked)}
            >
              {`Make ${picked} the standby`}
            </Button>
          ) : null}
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

/** One plain question before something that deletes a copy. */
export function ZmHqConfirmDialog(props: {
  open: boolean;
  confirm: { title: string; lines: readonly string[]; action: string } | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { confirm } = props;
  return (
    <AlertDialog open={props.open} onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <AlertDialogPopup>
        <AlertDialogHeader className="shrink-0">
          <AlertDialogTitle>{confirm?.title}</AlertDialogTitle>
          <AlertDialogDescription>Check what this does first.</AlertDialogDescription>
        </AlertDialogHeader>
        <DialogBody>{confirm === null ? null : <Bullets lines={confirm.lines} />}</DialogBody>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button size="xl" variant="outline" />}>
            Cancel
          </AlertDialogClose>
          <Button size="xl" variant="destructive" onClick={props.onConfirm}>
            {confirm?.action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

/** Preflight first: each failed item with its fix, and no button that skips it. */
export function ZmHqSwapDialog(props: {
  open: boolean;
  plan: { data: HqSwapPlan | null; error: string | null };
  servedByHq: boolean;
  /** Swapping back after a move: the same checks, named as the way back. */
  back: boolean;
  busy: boolean;
  onConfirm: (plan: HqSwapPlan) => void;
  onClose: () => void;
}) {
  const { data: plan } = props.plan;
  const confirm = plan === null ? null : swapConfirm(plan, props.servedByHq, props.back);
  const blocked = plan === null ? [] : failedChecks(plan);
  return (
    <AlertDialog open={props.open} onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <AlertDialogPopup>
        <AlertDialogHeader className="shrink-0">
          <AlertDialogTitle>
            {confirm?.title ?? (props.back ? "Swap back" : "Swap HQ and standby")}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {plan === null ? "Checking both machines." : "Nothing is lost in a planned move."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <DialogBody>
          {props.plan.error !== null ? (
            <p className="text-destructive-foreground">Could not check both machines.</p>
          ) : confirm === null ? (
            <Spinner />
          ) : (
            <>
              {blocked.length > 0 ? (
                <ul className="flex flex-col gap-1.5" aria-label="Before this can move">
                  {blocked.map((check) => (
                    <li key={check.id} className="flex items-start gap-2">
                      <CircleX className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden />
                      <span>
                        {check.problem} {check.fix}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="flex items-center gap-2 text-muted-foreground">
                  <CircleCheck className="size-3.5 shrink-0 text-success" aria-hidden />
                  Both machines are ready.
                </p>
              )}
              <Bullets lines={confirm.lines} />
              {confirm.extras.length > 0 ? (
                <ul className="flex flex-col gap-1.5 font-medium" aria-label="Also">
                  {confirm.extras.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              ) : null}
            </>
          )}
        </DialogBody>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button size="xl" variant="outline" disabled={props.busy} />}>
            Cancel
          </AlertDialogClose>
          <Button
            size="xl"
            disabled={plan === null || !swapAllowed(plan) || props.busy}
            onClick={() => (plan === null ? undefined : props.onConfirm(plan))}
          >
            {plan === null
              ? "Move HQ"
              : props.back
                ? `Swap back to ${plan.to}`
                : `Move HQ to ${plan.to}`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
