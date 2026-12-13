import type { DeskNeed } from "@t3tools/zm-client/deskBlocks";
import {
  CircleAlertIcon,
  CirclePauseIcon,
  ClockIcon,
  MessageCircleQuestionIcon,
} from "lucide-react";

import { Button } from "~/components/ui/button";

const KIND = {
  failing: { Icon: CircleAlertIcon, tone: "text-destructive-foreground" },
  paused: { Icon: CirclePauseIcon, tone: "text-muted-foreground" },
  ask: { Icon: MessageCircleQuestionIcon, tone: "text-info-foreground" },
  alert: { Icon: CircleAlertIcon, tone: "text-warning-foreground" },
  stale: { Icon: ClockIcon, tone: "text-muted-foreground" },
} as const;

/**
 * The desk's exceptions: failing or paused jobs, open asks, alerts, stale blocks. A decision is a
 * link to its zm ask; nothing here decides.
 */
export function NeedsYou(props: {
  needs: ReadonlyArray<DeskNeed>;
  onOpenAsk?: (askId: string) => void;
}) {
  if (props.needs.length === 0) {
    return <p className="text-muted-foreground text-sm">Nothing needs you.</p>;
  }
  return (
    <ul className="flex flex-col divide-y rounded-lg border">
      {props.needs.map((need) => {
        const { Icon, tone } = KIND[need.kind];
        const { askId } = need;
        return (
          <li key={need.id} className="flex items-start gap-2 px-3 py-2 text-sm">
            <Icon className={`mt-0.5 size-4 shrink-0 ${tone}`} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="[overflow-wrap:anywhere]">{need.text}</span>
              <span className="truncate text-muted-foreground text-xs">{need.jobName}</span>
            </span>
            {askId === undefined || props.onOpenAsk === undefined ? null : (
              <Button size="xs" variant="outline" onClick={() => props.onOpenAsk?.(askId)}>
                Open decision
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
