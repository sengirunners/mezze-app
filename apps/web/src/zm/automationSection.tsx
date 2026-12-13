import { CARD } from "@t3tools/zm-client/copy";
import { ChevronRight } from "lucide-react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

/** A folding group of the Automations panel: title, count, and a roll-up while folded. */
export function Section(props: {
  title: string;
  count?: number;
  rollup: string;
  tone?: "warning";
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col px-2 pb-1">
      <button
        type="button"
        aria-expanded={props.open}
        className="flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left outline-none hover:bg-accent/60 focus-visible:bg-accent/60"
        onClick={props.onToggle}
      >
        <ChevronRight
          className={cn("size-3.5 shrink-0 text-muted-foreground", props.open && "rotate-90")}
        />
        <span
          className={cn(
            "shrink-0 font-medium text-sm",
            props.tone === "warning" && "text-warning-foreground",
          )}
        >
          {props.title}
        </span>
        {props.count === undefined ? null : (
          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{props.count}</span>
        )}
        {props.open ? null : (
          <span className="min-w-0 truncate text-muted-foreground text-xs">{props.rollup}</span>
        )}
      </button>
      {props.open ? <ul className="flex flex-col pl-3">{props.children}</ul> : null}
    </section>
  );
}

/** One plain sentence and Try again; zm's own words stay one click away under Details. */
export function PlainLoadError(props: { sentence: string; detail: string; onRetry: () => void }) {
  return (
    <div className="flex flex-col gap-1 px-3.5 py-1 text-xs" role="status">
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground">{props.sentence}</span>
        <Button size="xs" variant="ghost" onClick={props.onRetry}>
          {CARD.tryAgain}
        </Button>
      </div>
      <details className="text-muted-foreground">
        <summary className="cursor-pointer select-none">{CARD.details}</summary>
        <p className="mt-1 font-mono [overflow-wrap:anywhere] select-text">{props.detail}</p>
      </details>
    </div>
  );
}
