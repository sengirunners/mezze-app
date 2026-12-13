import { useState } from "react";

import { cn } from "~/lib/utils";

import type { progressParts } from "./zmIssueBoard.logic";

type Parts = ReturnType<typeof progressParts>;

const SEGMENTS = [
  { key: "earlier", className: "bg-muted-foreground/45" },
  { key: "month", className: "bg-success/35" },
  { key: "week", className: "bg-success/65" },
  { key: "today", className: "bg-success" },
] as const;

export const progressTitle = (parts: Parts) => {
  const done = parts.earlier + parts.month + parts.week + parts.today;
  const recent = parts.month + parts.week + parts.today;
  return [
    `${done} of ${done + parts.open} done`,
    parts.today ? `${parts.today} today` : "",
    parts.week + parts.today ? `${parts.week + parts.today} in 7 days` : "",
    recent ? `${recent} in 30 days` : "",
  ]
    .filter(Boolean)
    .join(" · ");
};

/** Done children by when they closed (older is dimmer, today is solid), then what is left. */
export function ProgressBar({
  parts,
  className,
  ...rest
}: React.ComponentProps<"span"> & { parts: Parts }) {
  const total = parts.earlier + parts.month + parts.week + parts.today + parts.open;
  return (
    <span
      role="img"
      aria-label={progressTitle(parts)}
      {...rest}
      className={cn("flex shrink-0 overflow-hidden rounded-full bg-muted", className)}
    >
      {total === 0
        ? null
        : SEGMENTS.map((segment) =>
            parts[segment.key] > 0 ? (
              <span
                key={segment.key}
                className={segment.className}
                style={{ width: `${(parts[segment.key] / total) * 100}%` }}
              />
            ) : null,
          )}
    </span>
  );
}

const DAY_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

export const formatDay = (date: string) => DAY_FORMAT.format(Date.parse(`${date}T00:00:00Z`));

/** One bar per day, the last one today; hovering a bar puts its day in the caption. */
export function DayChart(props: {
  dates: ReadonlyArray<string>;
  counts: ReadonlyArray<number>;
  caption: React.ReactNode;
  barsClassName?: string;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const max = Math.max(1, ...props.counts);
  const last = props.counts.length - 1;
  const day = hovered === null ? undefined : props.dates[hovered];
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span
        aria-hidden
        className={cn("flex items-end gap-px", props.barsClassName)}
        onMouseLeave={() => setHovered(null)}
      >
        {props.counts.map((count, index) => (
          <span
            key={props.dates[index] ?? index}
            className="flex h-full min-w-0 flex-1 items-end"
            onMouseEnter={() => setHovered(index)}
          >
            <span
              className={cn(
                "w-full rounded-xs",
                count === 0
                  ? "h-px bg-border"
                  : index === last
                    ? "bg-success"
                    : hovered === index
                      ? "bg-foreground/70"
                      : "bg-muted-foreground/40",
              )}
              style={count === 0 ? undefined : { height: `${Math.max((count / max) * 100, 8)}%` }}
            />
          </span>
        ))}
      </span>
      <span className="flex min-w-0 justify-between gap-2 text-muted-foreground text-xs tabular-nums">
        {day === undefined || hovered === null ? (
          props.caption
        ) : (
          <span className="truncate">
            {hovered === last ? "Today" : formatDay(day)} · {props.counts[hovered]} done
          </span>
        )}
      </span>
    </div>
  );
}
