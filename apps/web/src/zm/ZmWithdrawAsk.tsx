import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type { ZmDecision } from "@t3tools/zm-client/schema";
import { Undo2 } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { useAtomCommand } from "~/state/use-atom-command";

import { zmAskWithdraw } from "./state";

/**
 * Takes back an open ask and the asks that joined it, through `zm ask withdraw`; a second click
 * confirms. Hidden without operate scope or a project to withdraw it in. `onWithdrawn` gets what
 * happened once the first ask is gone ("Withdrawn", or "Withdrew 1 of 2"; each failure toasts
 * why); when only a joined ask went, the count shows here and `onRefresh` drops it.
 */
export function ZmWithdrawAsk(props: {
  environmentId: EnvironmentId;
  asks: ReadonlyArray<ZmDecision>;
  compact?: boolean;
  onWithdrawn: (done: string) => void;
  onRefresh?: () => void;
}) {
  const withdraw = useAtomCommand(zmAskWithdraw, "withdraw ask");
  const allowed = useAtomValue(zmAskWithdraw.permissionAtom(props.environmentId));
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const targets = props.asks.flatMap((entry) =>
    entry.ask && entry.project_slug ? [{ id: entry.ask.id, project: entry.project_slug }] : [],
  );
  if (!allowed || targets.length === 0) return null;

  const run = async () => {
    setSending(true);
    setNote(null);
    const withdrawn: Array<boolean> = [];
    let firstWithdrawn = false;
    for (const input of targets) {
      const result = await withdraw({ environmentId: props.environmentId, input });
      withdrawn.push(result._tag === "Success");
      if (input.id === props.asks[0]?.ask?.id) firstWithdrawn = result._tag === "Success";
    }
    setSending(false);
    setConfirming(false);
    const done = withdrawn.filter(Boolean).length;
    const count = `Withdrew ${done} of ${withdrawn.length}`;
    // The row is the group's first ask: it settles only when that one is gone.
    if (firstWithdrawn) props.onWithdrawn(done === withdrawn.length ? "Withdrawn" : count);
    else if (done > 0) {
      setNote(`${count}.`);
      props.onRefresh?.();
    }
  };

  if (!confirming) {
    const button = props.compact ? (
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label="Withdraw question"
        title="Withdraw question"
        onClick={() => setConfirming(true)}
      >
        <Undo2 />
      </Button>
    ) : (
      <Button size="xs" variant="ghost" onClick={() => setConfirming(true)}>
        <Undo2 />
        Withdraw
      </Button>
    );
    return note ? (
      <div className="flex shrink-0 items-center gap-1">
        <span className="text-muted-foreground text-xs">{note}</span>
        {button}
      </div>
    ) : (
      button
    );
  }
  return (
    <div className="flex shrink-0 gap-1">
      <Button size="xs" variant="destructive-outline" disabled={sending} onClick={() => void run()}>
        {targets.length > 1 ? `Withdraw all ${targets.length}` : "Withdraw"}
      </Button>
      <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>
        Keep
      </Button>
    </div>
  );
}
