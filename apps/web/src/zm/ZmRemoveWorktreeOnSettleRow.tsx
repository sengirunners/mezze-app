import { Link } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { ChevronRightIcon } from "lucide-react";

import { SettingsRow } from "~/components/settings/settingsLayout";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import {
  useScopedSettings,
  useUpdateScopedSettings,
} from "~/components/settings/useScopedSettings";
import { Switch } from "~/components/ui/switch";
import { environmentAtomList, environmentIdsKey } from "~/state/environmentAtomList";
import { serverEnvironment } from "~/state/server";

const keptWorktreeReportsAtom = environmentAtomList("zm-kept-worktree-reports", (environmentId) =>
  serverEnvironment.storageCleanupReport({ environmentId, input: {} }),
);

/** Counts the last cleanup report's kept worktrees whose thread the server marked settled. */
function useKeptWorktreeCount(environmentIds: ReadonlyArray<EnvironmentId>) {
  const reports = useAtomValue(keptWorktreeReportsAtom(environmentIdsKey(environmentIds)));
  return reports.reduce(
    (count, query) =>
      query._tag === "Success" && query.value
        ? count +
          query.value.entries.filter(
            (entry) =>
              entry.kind === "worktree" && entry.outcome === "kept" && entry.threadSettled === true,
          ).length
        : count,
    0,
  );
}

/**
 * Settings > Threads > Auto-settle: on removes a settled thread's worktree at the next cleanup
 * (storageCleanup.worktreeSettledAfterDays = 0), off keeps it (null). A stored number of days
 * shows on and is left alone.
 */
export function ZmRemoveWorktreeOnSettleRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { scope, targets, connectedEnvironments } = useSettingsScope();
  const supported = connectedEnvironments.filter(
    (environment) =>
      environment.serverConfig?.environment.capabilities.settledWorktreeCleanup === true,
  );
  const kept = useKeptWorktreeCount(supported.map(({ environmentId }) => environmentId));
  // A project keeps its own cleanup rules; this row writes the machine's.
  if (scope.kind === "project" || scope.kind === "checkout") return null;
  if (supported.length === 0 || supported.length !== connectedEnvironments.length) return null;

  const isOn = (days: number | null) => days !== null;
  const mixed = targets.some(
    (target) =>
      isOn(target.settings.storageCleanup.worktreeSettledAfterDays) !==
      isOn(settings.storageCleanup.worktreeSettledAfterDays),
  );
  const on = isOn(settings.storageCleanup.worktreeSettledAfterDays);

  return (
    <>
      <SettingsRow
        serverScoped
        managedPaths={["storageCleanup.worktreeSettledAfterDays"]}
        mixed={mixed}
        title="Remove worktree on settle"
        control={
          <Switch
            aria-label="Remove worktree on settle"
            mixed={mixed}
            checked={mixed ? false : on}
            onCheckedChange={(checked) => {
              updateSettings({ storageCleanup: { worktreeSettledAfterDays: checked ? 0 : null } });
            }}
          />
        }
      />
      {on && !mixed && kept > 0 ? (
        <SettingsRow
          className="relative transition-colors hover:bg-accent/40"
          title={
            <Link
              to="/settings/maintenance"
              className="rounded-sm outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
            >
              Kept worktrees · {kept}
              <ChevronRightIcon
                aria-hidden
                className="absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground sm:right-4"
              />
            </Link>
          }
        />
      ) : null}
    </>
  );
}
