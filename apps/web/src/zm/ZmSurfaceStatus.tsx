import { CARD } from "@t3tools/zm-client/copy";
import type { LucideIcon } from "lucide-react";
import { useId, useState } from "react";

import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";

/**
 * Loading, or why zm data is missing: the caller's one plain sentence, one button, and whatever
 * zm said behind "Details" (docs/zm/ux-principles.md rule 10: no raw error text on the face).
 */
export function ZmSurfaceStatus(props: {
  icon: LucideIcon;
  title: string;
  error: string | null;
  onRetry?: () => void;
  /** What a still-loading surface is waiting for, shown under the spinner. */
  loading?: string;
  /** A surface a thumb must hit (HQ) asks for `xl`, 44px at phone width. */
  buttonSize?: "xs" | "xl";
}) {
  const buttonSize = props.buttonSize ?? "xs";
  // Keyed by the text it opened on, so a different failure starts folded again.
  const [openFor, setOpenFor] = useState<string | null>(null);
  const detailId = useId();
  if (props.error === null) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2">
        <Spinner />
        {props.loading ? <p className="text-muted-foreground text-xs">{props.loading}</p> : null}
      </div>
    );
  }
  const Icon = props.icon;
  const detail = props.error.trim();
  const open = detail !== "" && openFor === detail;
  return (
    <Empty size="compact">
      <EmptyMedia variant="icon">
        <Icon />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>{props.title}</EmptyTitle>
        {detail ? (
          <EmptyDescription id={detailId} hidden={!open}>
            <span className="font-mono text-xs [overflow-wrap:anywhere] select-text">{detail}</span>
          </EmptyDescription>
        ) : null}
      </EmptyHeader>
      {props.onRetry || detail ? (
        <EmptyContent className="flex-row justify-center">
          {props.onRetry ? (
            <Button size={buttonSize} variant="outline" onClick={props.onRetry}>
              {CARD.tryAgain}
            </Button>
          ) : null}
          {detail ? (
            <Button
              size={buttonSize}
              variant="ghost"
              aria-expanded={open}
              aria-controls={detailId}
              onClick={() => setOpenFor(open ? null : detail)}
            >
              {open ? "Hide details" : CARD.details}
            </Button>
          ) : null}
        </EmptyContent>
      ) : null}
    </Empty>
  );
}
