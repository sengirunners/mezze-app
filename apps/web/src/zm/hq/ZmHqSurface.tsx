import type { EnvironmentId } from "@t3tools/contracts";
import { ArrowLeftRight, CircleAlert, CircleCheck, Circle, CircleX, Loader } from "lucide-react";
import { useId, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { ScrollArea } from "~/components/ui/scroll-area";
import { cn } from "~/lib/utils";

import type { RightPanelExtension, RightPanelExtensionContentProps } from "../rightPanelExtensions";
import { ZmSurfaceStatus } from "../ZmSurfaceStatus";
import { useNowMinuteMs } from "../zmClock";
import {
  SETUP_LABELS,
  SETUP_STEPS,
  formatClock as formatAt,
  formatClockMs,
  confirmCopy,
  formerHqLine,
  hqHeadline,
  lastMoveLine,
  moveActive,
  moveOutcome,
  standbyPreviewFor,
  moveRows,
  standbyLine,
  swapPlanStale,
  stragglerLine,
  takeoverConfirm,
  takeoverHint,
  takeoverReady,
  takeoverView,
  type TakeoverView,
  type MoveRowState,
} from "./hq.logic";
import { WARN_TEXT } from "./hqStyle";
import { ZmHqConfirmDialog, ZmHqStandbyDialog, ZmHqSwapDialog } from "./ZmHqDialogs";
import { hqCall, useHq, useHqAction, useHqRequest } from "./useHq";
import { CHANGED } from "./hqRoutes";
import {
  shownOf,
  type HqCandidates,
  type HqMove,
  type HqMoveControl,
  type HqSetup,
  type HqStatus,
  type HqSwapPlan,
} from "./hqModel";

const ROW_ICON: Record<MoveRowState, { Icon: typeof Circle; className: string; label: string }> = {
  done: { Icon: CircleCheck, className: "text-success", label: "Done" },
  current: { Icon: Loader, className: "text-muted-foreground", label: "Now" },
  failed: { Icon: CircleX, className: "text-destructive", label: "Stopped" },
  pending: { Icon: Circle, className: "text-muted-foreground/50", label: "Waiting" },
};

function ZmHqContent(props: RightPanelExtensionContentProps) {
  if (!props.visible) return null;
  return <HqScreen environmentId={props.environmentId} />;
}

function HqScreen(props: { environmentId: EnvironmentId }) {
  const { environmentId } = props;
  const { status, error, readAt, refresh } = useHq(environmentId);
  const own = useHqAction(refresh);
  // An old answer still shows, but nothing on it can be pressed.
  const stale = error !== null && status !== null;
  const action = { ...own, busy: own.busy ?? (stale ? "stale" : null) };
  if (status === null) {
    return (
      <ZmSurfaceStatus
        icon={ArrowLeftRight}
        title="Could not reach HQ"
        error={error}
        buttonSize="xl"
        onRetry={() => void refresh()}
      />
    );
  }
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="flex flex-col gap-4 px-3.5 py-3">
        {stale ? (
          <Alert variant="warning">
            <AlertDescription>
              <p className={WARN_TEXT}>
                {`HQ did not answer just now. This is what was true at ${
                  readAt === null ? "the last look" : formatClockMs(readAt)
                }.`}
              </p>
              <Button size="xl" variant="outline" onClick={() => void refresh()}>
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}
        <HqRows status={status} />
        {status.canManage ? null : (
          <p className="text-muted-foreground text-sm">
            Only the team's owner can move HQ or choose a standby.
          </p>
        )}
        {status.canManage ? (
          <HqActions environmentId={environmentId} status={status} action={action} />
        ) : null}
        {own.error === null ? null : (
          <Alert variant="error">
            <AlertTitle>That did not work</AlertTitle>
            <AlertDescription>{own.error}</AlertDescription>
          </Alert>
        )}
      </div>
    </ScrollArea>
  );
}

function HqRows(props: { status: HqStatus }) {
  const { hq, standby, takeover } = props.status;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
      <dt className="text-muted-foreground">HQ</dt>
      <dd className="min-w-0">
        <span className="font-medium">{hq.machine}</span>{" "}
        <span className="text-muted-foreground">{hqHeadline(hq, takeover)}</span>
      </dd>
      <dt className="text-muted-foreground">Standby</dt>
      <dd className="min-w-0">
        {standby === null ? (
          <span className="text-muted-foreground">
            No standby. If {hq.machine} dies, HQ comes back only from the last backup.
          </span>
        ) : (
          <>
            <span className="font-medium">{standby.machine}</span>{" "}
            <span className="text-muted-foreground">{standbyLine(standby)}</span>
          </>
        )}
      </dd>
      <dt className="text-muted-foreground">Last move</dt>
      <dd className="min-w-0 text-muted-foreground">{lastMoveLine(props.status, formatAt)}</dd>
    </dl>
  );
}

type Action = Pick<ReturnType<typeof useHqAction>, "busy" | "run">;

/** What the owner sees now, read again at the press: the plan and the screen can be minutes old. */
const freshStatus = (environmentId: EnvironmentId) =>
  hqCall((adapter) => adapter.status(environmentId));

type Confirming = {
  readonly kind: "clear_standby" | "use_as_standby" | "remove_copy";
  readonly machine: string;
};

function HqActions(props: { environmentId: EnvironmentId; status: HqStatus; action: Action }) {
  const { environmentId, status, action } = props;
  const { standby, move, setup } = status;
  const moving = moveActive(move);
  const hqSilent = status.takeover !== null && !status.takeover.hqAlive;
  const locked = action.busy !== null;

  const candidates = useHqRequest<HqCandidates>();
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const swapPlan = useHqRequest<HqSwapPlan>();
  const [swapping, setSwapping] = useState(false);
  const [swapBack, setSwapBack] = useState(false);
  // Kept after it closes, so the dialog does not empty while it fades out.
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const askConfirm = (next: Confirming) => {
    setConfirming(next);
    setConfirmOpen(true);
  };

  const loadCandidates = () =>
    candidates.start(() => hqCall((adapter) => adapter.candidates(environmentId)));
  const openPicker = () => {
    setPicked(null);
    setPicking(true);
    loadCandidates();
  };
  const pick = (machine: string) => setPicked(machine);
  const closePicker = () => {
    setPicking(false);
    setPicked(null);
  };
  const retrySetup = (machine: string) => {
    setPicking(true);
    setPicked(machine);
    loadCandidates();
  };
  // The target is always the standby: after a move it is the old HQ, which is what Swap back names.
  const openSwap = (back: boolean) => {
    if (standby === null) return;
    setSwapBack(back);
    setSwapping(true);
    swapPlan.start(() => hqCall((adapter) => adapter.swapPlan(environmentId, standby.machine)));
  };
  const closeSwap = () => {
    setSwapping(false);
    swapPlan.reset();
  };
  const confirmSwap = (plan: HqSwapPlan) => {
    closeSwap();
    void action.run("swap", async () => {
      const fresh = await freshStatus(environmentId);
      if (swapPlanStale(plan, fresh)) throw new Error(CHANGED);
      await hqCall((adapter) =>
        adapter.swap(environmentId, {
          planId: plan.id,
          to: plan.to,
          ...shownOf(fresh),
        }),
      );
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <TakeoverPanel environmentId={environmentId} status={status} action={action} />
      <FormerHqPanel
        status={status}
        action={action}
        onConfirm={(kind, machine) => askConfirm({ kind, machine })}
        environmentId={environmentId}
      />
      {move === null ? null : (
        <MovePanel
          environmentId={environmentId}
          move={move}
          action={action}
          onSwapBack={() => openSwap(true)}
        />
      )}
      {setup === null ? null : (
        <SetupPanel setup={setup} onTryAgain={() => retrySetup(setup.machine)} busy={locked} />
      )}
      <div className="flex flex-wrap gap-2">
        {standby !== null && !moving && !hqSilent ? (
          <Button
            size="xl"
            disabled={locked || standby.state !== "ready"}
            onClick={() => openSwap(false)}
          >
            Swap HQ and standby
          </Button>
        ) : null}
        {standby === null && !moving ? (
          <Button size="xl" disabled={locked} onClick={openPicker}>
            Choose a standby
          </Button>
        ) : null}
        {standby !== null && !moving && !hqSilent ? (
          <Button
            size="xl"
            variant="outline"
            disabled={locked}
            onClick={() => askConfirm({ kind: "clear_standby", machine: standby.machine })}
          >
            {`Stop using ${standby.machine} as standby`}
          </Button>
        ) : null}
      </div>
      <ZmHqStandbyDialog
        open={picking}
        candidates={{ data: candidates.data?.candidates ?? null, error: candidates.error }}
        picked={picked}
        preview={{
          data:
            picked === null || candidates.data === null
              ? null
              : standbyPreviewFor(candidates.data, picked),
          error: null,
          pending: false,
        }}
        formatAt={formatAt}
        busy={locked}
        onPick={pick}
        onBack={() => {
          setPicked(null);
          loadCandidates();
        }}
        onConfirm={(machine) => {
          closePicker();
          void action.run("standby", () =>
            hqCall((adapter) => adapter.setStandby(environmentId, machine, shownOf(status))),
          );
        }}
        onClose={closePicker}
      />
      <ZmHqSwapDialog
        open={swapping}
        plan={swapPlan}
        servedByHq={status.servedBy.machine === status.hq.machine}
        back={swapBack}
        busy={locked}
        onConfirm={confirmSwap}
        onClose={closeSwap}
      />
      <ZmHqConfirmDialog
        open={confirmOpen}
        confirm={confirming === null ? null : confirmCopy(confirming)}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => {
          const picked = confirming;
          setConfirmOpen(false);
          if (picked === null) return;
          void action.run(picked.kind, () =>
            hqCall((adapter) =>
              picked.kind === "clear_standby"
                ? adapter.clearStandby(environmentId, picked.machine, shownOf(status))
                : adapter.formerHqAction(
                    environmentId,
                    picked.kind,
                    picked.machine,
                    shownOf(status),
                  ),
            ),
          );
        }}
      />
    </div>
  );
}

function SetupPanel(props: { setup: HqSetup; onTryAgain: () => void; busy: boolean }) {
  const { setup } = props;
  if (setup.failure !== null) {
    return (
      <Alert variant="warning">
        <AlertTitle>{`Could not set up ${setup.machine} as the standby`}</AlertTitle>
        <AlertDescription>
          <p className={WARN_TEXT}>
            It stopped at "{SETUP_LABELS[setup.failure.step]}". {setup.failure.reason}{" "}
            {setup.machine} is as it was.
          </p>
          <Button size="xl" variant="outline" disabled={props.busy} onClick={props.onTryAgain}>
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  const at = SETUP_STEPS.indexOf(setup.step);
  return (
    <ol
      className="flex flex-wrap gap-x-3 gap-y-1 text-sm"
      aria-label={`Setting up ${setup.machine}`}
    >
      {SETUP_STEPS.map((step, index) => (
        <li
          key={step}
          className={cn(index === at ? "font-medium" : "text-muted-foreground")}
          aria-current={index === at ? "step" : undefined}
        >
          {SETUP_LABELS[step]}
        </li>
      ))}
    </ol>
  );
}

function MovePanel(props: {
  environmentId: EnvironmentId;
  move: HqMove;
  action: Action;
  onSwapBack: () => void;
}) {
  const { environmentId, move, action } = props;
  const outcome = moveOutcome(move);
  const stragglers = stragglerLine(move);
  const control = (name: HqMoveControl) =>
    void action.run(name, () =>
      hqCall((adapter) => adapter.moveControl(environmentId, name, move.id)),
    );
  return (
    <section className="flex flex-col gap-2" aria-label="HQ move">
      <ol className="flex flex-col gap-1">
        {moveRows(move).map((row) => {
          const icon = ROW_ICON[row.state];
          return (
            <li
              key={row.id}
              className={cn(
                "flex items-center gap-2 text-sm",
                row.state === "pending" && "text-muted-foreground",
              )}
              aria-current={row.state === "current" ? "step" : undefined}
            >
              <icon.Icon
                className={cn("size-3.5 shrink-0", icon.className)}
                aria-label={icon.label}
              />
              {row.label}
            </li>
          );
        })}
      </ol>
      <Alert
        variant={outcome.tone === "warn" ? "warning" : outcome.tone === "ok" ? "success" : "info"}
      >
        <AlertDescription>
          <p className={outcome.tone === "warn" ? WARN_TEXT : undefined}>{outcome.text}</p>
          {stragglers === null ? null : <p>{stragglers}</p>}
          {outcome.actions.length === 0 ? null : (
            <div className="flex flex-wrap gap-2">
              {outcome.actions.map((name) =>
                name === "swap_back" ? (
                  <Button
                    key={name}
                    size="xl"
                    variant="outline"
                    disabled={action.busy !== null}
                    onClick={props.onSwapBack}
                  >
                    Swap back
                  </Button>
                ) : (
                  <Button
                    key={name}
                    size="xl"
                    variant="outline"
                    disabled={action.busy !== null}
                    onClick={() => control(name)}
                  >
                    {name === "cancel"
                      ? "Cancel the move"
                      : name === "retry"
                        ? "Try again"
                        : "Resume"}
                  </Button>
                ),
              )}
            </div>
          )}
        </AlertDescription>
      </Alert>
    </section>
  );
}

function TakeoverPanel(props: { environmentId: EnvironmentId; status: HqStatus; action: Action }) {
  const { status } = props;
  const now = useNowMinuteMs();
  const view = takeoverView(status, formatAt, now);
  if (view === null || status.takeover === null || status.standby === null) return null;
  if (view.mode === "use_swap") {
    return (
      <section aria-label="Take over">
        <Alert variant="info">
          <CircleAlert />
          <AlertTitle>{view.headline}</AlertTitle>
          <AlertDescription>
            {view.lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
            <p>{view.residual}</p>
          </AlertDescription>
        </Alert>
      </section>
    );
  }
  // Keyed by the outage: the ticks never carry over to a later one, or past HQ coming back.
  return (
    <TakeoverCard
      key={`${status.takeover.hqLastAnsweredAt ?? "never"}|${status.standby.machine}`}
      {...props}
      view={view}
    />
  );
}

function TakeoverCard(props: {
  environmentId: EnvironmentId;
  status: HqStatus;
  action: Action;
  view: TakeoverView;
}) {
  const { environmentId, status, action, view } = props;
  const [checked, setChecked] = useState(false);
  const [withoutSecrets, setWithoutSecrets] = useState(false);
  const [asking, setAsking] = useState(false);
  const hintId = useId();
  const standby = status.standby?.machine;
  const confirm = takeoverConfirm(status, formatAt, withoutSecrets);
  const ready = takeoverReady(view, checked, withoutSecrets);
  const hint = takeoverHint(view, checked, withoutSecrets);
  const takeOver = () => {
    setAsking(false);
    if (standby === undefined) return;
    void action.run("takeover", async () => {
      const fresh = await freshStatus(environmentId);
      if (fresh.takeover === null || fresh.takeover.hqAlive || fresh.standby?.machine !== standby) {
        throw new Error(CHANGED);
      }
      await hqCall((adapter) =>
        adapter.takeOver(environmentId, {
          standby,
          oldHomeIsDown: true,
          withoutSecrets,
          ...shownOf(fresh),
        }),
      );
    });
  };
  return (
    <section aria-label="Take over" className="flex flex-col gap-2">
      <Alert variant="warning">
        <CircleAlert />
        <AlertTitle>{view.headline}</AlertTitle>
        <AlertDescription>
          {view.lines.map((line) => (
            <p key={line} className={WARN_TEXT}>
              {line}
            </p>
          ))}
          {view.blockedReason === null ? null : (
            <p className={cn("font-medium", WARN_TEXT)}>{view.blockedReason}</p>
          )}
          {view.secretsLine === null ? null : (
            <>
              <p className={WARN_TEXT}>{view.secretsLine}</p>
              <label className={cn("flex items-start gap-2", WARN_TEXT)}>
                <Checkbox
                  checked={withoutSecrets}
                  onCheckedChange={(next) => setWithoutSecrets(next === true)}
                />
                I will enter the keys and passwords again.
              </label>
            </>
          )}
          <label className={cn("flex items-start gap-2", WARN_TEXT)}>
            <Checkbox checked={checked} onCheckedChange={(next) => setChecked(next === true)} />
            {`I checked: ${status.hq.machine} is off or cut off for everyone, not only for me.`}
          </label>
          <p className={WARN_TEXT}>{view.residual}</p>
          {hint === null ? null : (
            <p id={hintId} className={cn("font-medium", WARN_TEXT)}>
              {hint}
            </p>
          )}
          <Button
            size="xl"
            variant="destructive-outline"
            disabled={!ready || action.busy !== null}
            aria-describedby={hint === null ? undefined : hintId}
            onClick={() => setAsking(true)}
          >
            {view.confirmLabel}
          </Button>
        </AlertDescription>
      </Alert>
      <ZmHqConfirmDialog
        open={asking}
        confirm={confirm}
        onClose={() => setAsking(false)}
        onConfirm={takeOver}
      />
    </section>
  );
}

function FormerHqPanel(props: {
  environmentId: EnvironmentId;
  status: HqStatus;
  action: Action;
  onConfirm: (kind: "use_as_standby" | "remove_copy", machine: string) => void;
}) {
  const { status, action } = props;
  const line = formerHqLine(status);
  const former = status.formerHq;
  if (line === null || former === null) return null;
  return (
    <section aria-label="Old HQ" className="flex flex-col gap-2 text-sm">
      <p>{`HQ is ${status.hq.machine}. No standby.`}</p>
      <p className="text-muted-foreground">{line}</p>
      {former.fence === "fenced" ? (
        <div className="flex flex-wrap gap-2">
          <Button
            size="xl"
            disabled={action.busy !== null}
            onClick={() => props.onConfirm("use_as_standby", former.machine)}
          >
            {`Use ${former.machine} as the standby`}
          </Button>
          <Button
            size="xl"
            variant="outline"
            disabled={action.busy !== null}
            onClick={() => props.onConfirm("remove_copy", former.machine)}
          >
            {`Remove ${former.machine}'s old copy`}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

export const zmHqSurface: RightPanelExtension = {
  id: "zm-hq",
  label: "HQ",
  icon: ArrowLeftRight,
  // No shortcut: the owners ruled the menu's rows; HQ opens from the palette and its banners.
  Content: ZmHqContent,
};
