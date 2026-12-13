import { useEffect } from "react";

import type { ComposerPlugin, ComposerPluginProps } from "../types";
import { WALK_PLUGIN_ID, deliverWalkSend, useWalkSend } from "./walkSends";

/** No button: the browser's Walk panel starts it, and this composer fills its draft. */
function WalkDelivery(props: ComposerPluginProps) {
  const { targetKey, maxFileBytes, deliver } = props;
  const send = useWalkSend(targetKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a walk sent from the browser panel lands when this thread's composer is showing
  useEffect(() => {
    if (send) void deliverWalkSend(targetKey, send, maxFileBytes, deliver);
  }, [send, targetKey, maxFileBytes, deliver]);
  return null;
}

export const walkComposerPlugin: ComposerPlugin = {
  id: WALK_PLUGIN_ID,
  Control: WalkDelivery,
};
