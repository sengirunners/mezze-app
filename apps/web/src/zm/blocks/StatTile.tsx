import { type StatBlock, statChange } from "@t3tools/zm-client/deskBlocks";

import { cn } from "~/lib/utils";

import { formatNumber, withUnit } from "./format";
import { Sparkline } from "./Sparkline";

/** The big number, its change since the last reading, and its history as a sparkline. */
export function StatTile(props: { block: StatBlock; prominent?: boolean }) {
  const { block } = props;
  const change = statChange(block);
  return (
    <div className="flex items-end justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span
          className={cn(
            "truncate font-semibold tabular-nums leading-none",
            props.prominent ? "text-5xl" : "text-3xl",
          )}
        >
          {formatNumber(block.value)}
          {block.unit === undefined ? null : (
            <span className="ml-1 font-normal text-base text-muted-foreground">{block.unit}</span>
          )}
        </span>
        <span
          className={cn(
            "flex gap-2 text-muted-foreground tabular-nums",
            props.prominent ? "text-sm" : "text-xs",
          )}
        >
          {change === null || change === 0 ? null : (
            <span>
              {change > 0 ? "+" : "−"}
              {formatNumber(Math.abs(change))} since last
            </span>
          )}
          {block.target === undefined ? null : (
            <span>Target {withUnit(block.target, block.unit)}</span>
          )}
        </span>
      </div>
      <Sparkline
        points={block.points ?? []}
        label={`${block.title}, last ${block.points?.length ?? 0} readings`}
      />
    </div>
  );
}
