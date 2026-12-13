import { RefreshCwIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";

import { canRestartToUpdate, restartToUpdate, useZmUpdater } from "./zmUpdater";

/**
 * The sidebar's Restart to update, shown while a built Z3 update waits: the ready toast shows
 * once, and a person who never quits Z3 would otherwise stay on the old build.
 */
export function ZmUpdateReady() {
  return canRestartToUpdate(useZmUpdater()) ? <RestartRow /> : null;
}

function RestartRow() {
  return (
    <div className="flex flex-col gap-1">
      <Button
        size="sm"
        className="w-full"
        onClick={() =>
          void restartToUpdate().catch((error: unknown) =>
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: "Could not restart",
                description: error instanceof Error ? error.message : "Something went wrong.",
              }),
            ),
          )
        }
      >
        <RefreshCwIcon />
        Restart to update
      </Button>
    </div>
  );
}
