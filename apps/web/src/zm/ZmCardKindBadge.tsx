import type { CardKind } from "@t3tools/zm-client/cardState";
import { CARD_KIND } from "@t3tools/zm-client/copy";
import { Bot, HandHelping, MessageCircleReply } from "lucide-react";

import { Badge } from "~/components/ui/badge";

const LOOK = {
  yours: { Icon: HandHelping, variant: "warning" },
  agent: { Icon: Bot, variant: "info" },
  choice: { Icon: MessageCircleReply, variant: "outline" },
} as const;

/** Who does the work after a yes: the reader, an agent, or nobody (the answer just goes back). */
export function ZmCardKindBadge(props: { kind: CardKind }) {
  const { Icon, variant } = LOOK[props.kind];
  const label = CARD_KIND[`${props.kind}Label`];
  const hint = CARD_KIND[`${props.kind}Hint`];
  return (
    <Badge size="sm" variant={variant} title={hint}>
      <Icon />
      {label}
    </Badge>
  );
}
