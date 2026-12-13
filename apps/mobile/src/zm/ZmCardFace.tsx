import type { CardFace, Clamped } from "@t3tools/zm-client/cardFace";
import { CARD } from "@t3tools/zm-client/copy";
import type { ZmAskCard as ZmAskCardRecord } from "@t3tools/zm-client/schema";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";

/** A face part (`cardFace`); one that was cut ends with Show all, which opens More. */
export function ZmCut(props: { readonly part: Clamped; readonly onShowAll: () => void }) {
  const { part } = props;
  return (
    <>
      {part.text}
      {part.cut ? (
        <>
          {part.text.endsWith("…") ? " " : " … "}
          <Text
            accessibilityRole="button"
            className="font-t3-medium text-primary"
            onPress={props.onShowAll}
          >
            Show all
          </Text>
        </>
      ) : null}
    </>
  );
}

/** A fold with its label as the toggle; `alwaysOpen` has no toggle (an irreversible card). */
function Fold(props: {
  readonly label: string;
  readonly open: boolean;
  readonly alwaysOpen: boolean;
  readonly onToggle: (open: boolean) => void;
  readonly children: React.ReactNode;
}) {
  const open = props.open || props.alwaysOpen;
  return (
    <View className="gap-1.5">
      {props.alwaysOpen ? (
        <Text textRole="footnote" className="font-t3-medium text-foreground">
          {props.label}
        </Text>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          hitSlop={8}
          onPress={() => props.onToggle(!open)}
        >
          <Text textRole="footnote" className="text-primary">
            {open ? "▾ " : "▸ "}
            {props.label}
          </Text>
        </Pressable>
      )}
      {open ? <View className="gap-1.5">{props.children}</View> : null}
    </View>
  );
}

function Part(props: { readonly label?: string; readonly text: string | undefined }) {
  if (!props.text?.trim()) return null;
  return (
    <Text selectable textRole="footnote" className="text-foreground-muted">
      {props.label ? (
        <Text textRole="footnote" className="font-t3-medium text-foreground">
          {props.label}:{" "}
        </Text>
      ) : null}
      {props.text}
    </Text>
  );
}

/** Everything the face left out, whole: cut parts, the background, what was checked, pros and cons. */
export function ZmMore(props: {
  readonly face: CardFace;
  readonly question: string | undefined;
  readonly context: string | undefined;
  readonly background: string | undefined;
  readonly searched: string | undefined;
  readonly why: string | undefined;
  readonly afterPress: string | undefined;
  readonly open: boolean;
  readonly alwaysOpen: boolean;
  readonly onToggle: (open: boolean) => void;
}) {
  const { face } = props;
  return (
    <Fold
      label={CARD.more}
      open={props.open}
      alwaysOpen={props.alwaysOpen}
      onToggle={props.onToggle}
    >
      <Part text={face.question?.cut ? props.question : undefined} />
      <Part text={face.context?.cut ? props.context : undefined} />
      <Part label="Background" text={props.background} />
      <Part label="Checked first" text={props.searched} />
      {face.choicesInMore.map(({ choice, effect, prosCons }) => (
        <Part
          key={choice.key}
          label={choice.label}
          text={[effect, prosCons].filter(Boolean).join("\n")}
        />
      ))}
      <Part label="Why" text={face.why?.cut ? props.why : undefined} />
      <Part label="After you press" text={face.afterPress?.cut ? props.afterPress : undefined} />
    </Fold>
  );
}

/** zm's exact words for what runs and how it is checked: the receipt, never on the face. */
export function ZmDetails(props: {
  readonly actionText: string | undefined;
  readonly verify: ZmAskCardRecord["verify"] | undefined;
  readonly open: boolean;
  readonly alwaysOpen: boolean;
  readonly onToggle: (open: boolean) => void;
}) {
  return (
    <Fold
      label={CARD.details}
      open={props.open}
      alwaysOpen={props.alwaysOpen}
      onToggle={props.onToggle}
    >
      <Part text={props.actionText} />
      <Part label="Its check" text={props.verify?.command} />
    </Fold>
  );
}
