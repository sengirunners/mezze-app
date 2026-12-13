import type { CardKind } from "@t3tools/zm-client/cardState";
import { CARD_KIND } from "@t3tools/zm-client/copy";
import { View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";

const LOOK = {
  yours: { box: "border-warning-border bg-warning", text: "text-warning-foreground" },
  agent: { box: "border-transparent bg-subtle-strong", text: "text-foreground" },
  choice: { box: "border-border bg-transparent", text: "text-foreground-muted" },
} as const;

/** Who does the work after a yes: the reader, an agent, or nobody (the answer just goes back). */
export function ZmCardKindChip(props: { readonly kind: CardKind }) {
  const look = LOOK[props.kind];
  const label = CARD_KIND[`${props.kind}Label`];
  const hint = CARD_KIND[`${props.kind}Hint`];
  return (
    <View
      accessible
      accessibilityLabel={`${label}. ${hint}`}
      className={`self-start rounded-full border px-2.5 py-0.5 ${look.box}`}
    >
      <Text textRole="caption" className={`font-t3-medium ${look.text}`}>
        {label}
      </Text>
    </View>
  );
}
