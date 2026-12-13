import { formatDuration } from "@t3tools/shared/usageLimitsCopy";

import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";

export function UsageMeter(props: {
  label: string;
  window: { readonly pct: number; readonly resetsAt?: string } | undefined;
}) {
  const nowMinute = useNowMinute();
  if (props.window === undefined) return null;
  const pct = Math.min(100, Math.max(0, props.window.pct));
  const resetsIn = props.window.resetsAt
    ? Date.parse(props.window.resetsAt) - Date.parse(`${nowMinute}:00Z`)
    : Number.NaN;
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="flex justify-between text-muted-foreground text-xs tabular-nums">
        <span>{props.label}</span>
        <span>{Math.round(pct)}%</span>
      </span>
      <span className="h-1 overflow-hidden rounded-full bg-muted">
        <span
          className={cn(
            "block h-full rounded-full",
            pct >= 90 ? "bg-destructive" : pct >= 70 ? "bg-warning" : "bg-success",
          )}
          style={{ width: `${pct}%` }}
        />
      </span>
      {resetsIn > 0 ? (
        <span className="text-muted-foreground text-xs tabular-nums">
          resets in {formatDuration(resetsIn)}
        </span>
      ) : null}
    </span>
  );
}
