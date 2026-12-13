import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { Button } from "../components/ui/Button";

/** One plain sentence and one action; whatever zm said stays behind "Details". */
export function ZmPlainError(props: {
  readonly sentence: string;
  readonly detail?: string | null;
  readonly actionLabel: string;
  readonly onAction: () => void;
  readonly pending?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <View className="gap-3 rounded-[20px] border border-border bg-card p-4">
      <Text textRole="body" className="font-t3-medium text-foreground">
        {props.sentence}
      </Text>
      <View className="flex-row items-center gap-4">
        <Button
          tone="primary"
          size="compact"
          label={props.actionLabel}
          onPress={props.onAction}
          loading={props.pending}
        />
        {props.detail ? (
          <Pressable accessibilityRole="button" onPress={() => setOpen(!open)} hitSlop={8}>
            <Text textRole="footnote" className="text-foreground-muted">
              {open ? "Hide details" : "Details"}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {open && props.detail ? (
        <Text textRole="caption" selectable className="font-mono text-foreground-muted">
          {props.detail}
        </Text>
      ) : null}
    </View>
  );
}
