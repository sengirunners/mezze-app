import { useState } from "react";

import { AboutVersionTitle } from "~/components/settings/AboutVersionTitle";
import { CliCommandSettingsRow } from "~/components/settings/CliCommandSettingsRow";
import { SettingsRow } from "~/components/settings/settingsLayout";
import { useSearchableSetting } from "~/components/settings/settingsSearch";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";

import { ZmOpenAtLoginRow } from "./ZmOpenAtLoginRow";
import {
  type ZmUpdaterState,
  canRestartToUpdate,
  restartToUpdate,
  runUpdaterAction,
  useZmUpdater,
} from "./zmUpdater";

function statusLine(state: ZmUpdaterState): string {
  const version = state.commit ? `Build ${state.commit}.` : "";
  const lastCheck =
    state.lastCheckAt === null
      ? "Not checked yet."
      : `Last checked ${new Date(state.lastCheckAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.`;
  switch (state.phase) {
    case "checking":
      return `${version} Checking for updates…`;
    case "building":
      return `${version} ${state.message ?? "Building the update"} This takes a few minutes.`;
    case "ready":
      return `${version} Update ready${state.readyCommit ? ` (${state.readyCommit})` : ""}: restart to install it.`;
    case "installing":
      return "Installing the update…";
    case "failed":
      return `${version} ${state.message ?? "The update failed."} ${lastCheck}`;
    default:
      return `${version} ${state.message ? `${state.message} ` : ""}${lastCheck}`;
  }
}

const failToast = (title: string) => (error: unknown) => {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: error instanceof Error ? error.message : "Something went wrong.",
    }),
  );
};

/**
 * Settings > About in the desktop app, in place of upstream's update rows: Z3's own updater
 * (`apps/desktop/src/zm/updater`) replaces T3's feed, which Z3 builds turn off.
 */
export function ZmAboutSection() {
  const searchableSetting = useSearchableSetting();
  const state = useZmUpdater();
  const [pending, setPending] = useState(false);
  if (!state?.supported) {
    return (
      <>
        <SettingsRow
          id={searchableSetting("app-version").id}
          title={<AboutVersionTitle />}
          description={
            state
              ? "This build is not updated automatically."
              : "Current version of the application."
          }
        />
        <CliCommandSettingsRow />
        <ZmOpenAtLoginRow />
      </>
    );
  }

  const act = (run: () => Promise<void>, title: string) => {
    setPending(true);
    void run()
      .catch(failToast(title))
      .finally(() => setPending(false));
  };
  const busy =
    pending ||
    state.phase === "checking" ||
    state.phase === "building" ||
    state.phase === "installing";

  return (
    <>
      <SettingsRow
        id={searchableSetting("app-version").id}
        title={<AboutVersionTitle />}
        description={statusLine(state)}
        control={
          // A failed check keeps its retry here; the sidebar still offers the staged build.
          canRestartToUpdate(state) && state.phase !== "failed" ? (
            <Button
              size="sm"
              disabled={pending}
              onClick={() => act(restartToUpdate, "Could not restart")}
            >
              Restart to Update
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                act(
                  () => runUpdaterAction((bridge) => bridge.check()),
                  "Could not check for updates",
                )
              }
            >
              Check for Updates
            </Button>
          )
        }
      />
      <SettingsRow
        title="Update Mezze automatically"
        description="Checks for a newer Mezze every few hours and builds it in the background. Mezze asks before it restarts."
        control={
          <Switch
            checked={state.auto}
            disabled={pending}
            onCheckedChange={(checked) =>
              act(
                () => runUpdaterAction((bridge) => bridge.setAuto(Boolean(checked))),
                "Could not change automatic updates",
              )
            }
            aria-label="Update Mezze automatically"
          />
        }
      />
      <CliCommandSettingsRow />
      <ZmOpenAtLoginRow />
    </>
  );
}
