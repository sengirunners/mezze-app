import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { Server } from "lucide-react";
import { useEffect, useRef } from "react";

import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "~/components/settings/itemRows";
import { cn } from "~/lib/utils";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";

import { zmEnvironmentEnsure, zmMachines } from "../state";
import { ZmSurfaceStatus } from "../ZmSurfaceStatus";
import { ZmZ3ConnectButton } from "./ZmZ3ConnectButton";
import { useZmEnvironmentMachines } from "./useZmEnvironmentMachines";
import { ZmEnvironmentsNote } from "./ZmEnvironmentsNote";
import { ZM_Z3_STATUS, type ZmZ3State, zmMachineEnvironments } from "./zmMachineEnvironment.logic";

export const ZM_ENVIRONMENT_SOURCE = "zm" as const;
export type ZmEnvironmentSourceMode = typeof ZM_ENVIRONMENT_SOURCE;

/**
 * Add Environment's zm card, for a session of this client's own environment that may ask zm to
 * start Z3 elsewhere; null otherwise.
 */
export function useZmEnvironmentSourceCard() {
  const environmentId = usePrimaryEnvironmentId();
  const canEnsure = useAtomValue(zmEnvironmentEnsure.permissionAtom(environmentId));
  return environmentId === null || !canEnsure
    ? null
    : {
        mode: ZM_ENVIRONMENT_SOURCE,
        title: "zm machine",
        description: "Start or connect Mezze on a machine zm knows. No host or code to copy.",
        icon: <Server aria-hidden className="size-4" />,
      };
}

/** Add Environment's zm panel: every other machine zm knows, with what this client can do there. */
export function ZmEnvironmentSourcePanel(props: { onConnected: () => void }) {
  const mounted = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a pairing outlives this panel; its late success must not close a dialog the person has since changed
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const environmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const self = useZmEnvironmentMachines(environmentId, environments);
  const machines = useEnvironmentQuery(
    environmentId === null ? null : zmMachines({ environmentId, input: {} }),
  );
  if (environmentId === null) return null;
  if (!machines.data) {
    return (
      <ZmSurfaceStatus
        icon={Server}
        title="Could not reach zm"
        error={machines.error}
        onRetry={machines.refresh}
      />
    );
  }
  if (self.pending) {
    return <p className="text-xs text-muted-foreground">Checking which machines are saved here…</p>;
  }
  const rows = zmMachineEnvironments(
    machines.data.machines,
    environments,
    environmentId,
    self.machines,
  );
  if (rows.length === 0) {
    return <p className="text-xs text-muted-foreground">zm knows no other machines yet.</p>;
  }
  return (
    <ul className="divide-y divide-border/60 rounded-lg border" aria-label="zm machines">
      {rows.map(({ machine, state }) => (
        <li key={machine.machine} className="flex min-w-0 items-center gap-3 px-3 py-2">
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{machine.machine}</span>
            {machine.person ? (
              <span className="block truncate text-xs text-muted-foreground">{machine.person}</span>
            ) : null}
          </span>
          <ZmZ3Status state={state} />
          <ZmZ3ConnectButton
            environmentId={environmentId}
            machine={machine.machine}
            state={state}
            size="xs"
            onConnected={() => {
              if (mounted.current) props.onConnected();
            }}
          />
        </li>
      ))}
    </ul>
  );
}

/**
 * Settings > Environments, under T3 Connect's rows: online zm machines this client has not saved,
 * so a farm box shows up here without a pairing code. zm being unreachable is Compute's to report.
 */
export function ZmMachineEnvironmentRows(props: { environmentId: EnvironmentId | null }) {
  const { environmentId } = props;
  const { environments } = useEnvironments();
  const canEnsure = useAtomValue(zmEnvironmentEnsure.permissionAtom(environmentId));
  const self = useZmEnvironmentMachines(environmentId, canEnsure ? environments : []);
  const machines = useEnvironmentQuery(
    environmentId === null || !canEnsure ? null : zmMachines({ environmentId, input: {} }),
  );
  // Until every connected environment has named its machine, a saved one could look unsaved.
  if (environmentId === null || !machines.data || self.pending) return null;
  const rows = zmMachineEnvironments(
    machines.data.machines,
    environments,
    environmentId,
    self.machines,
    { unsaved: true },
  );
  if (rows.length === 0) return null;
  return (
    <>
      <ZmEnvironmentsNote section="zm-machines" />
      {rows.map(({ machine, state }) => (
        <div key={machine.machine} className={ITEM_ROW_CLASSNAME}>
          <div className={ITEM_ROW_INNER_CLASSNAME}>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{machine.machine}</p>
              <p className="mt-1 truncate text-xs text-muted-foreground">
                zm{machine.person ? ` · ${machine.person}` : ""} · {ZM_Z3_STATUS[state.kind]}
              </p>
            </div>
            <ZmZ3ConnectButton
              environmentId={environmentId}
              machine={machine.machine}
              state={state}
              size="sm"
            />
          </div>
        </div>
      ))}
    </>
  );
}

function ZmZ3Status(props: { state: ZmZ3State }) {
  return (
    <span
      className={cn(
        "shrink-0 text-xs text-muted-foreground",
        props.state.kind === "connected" && "text-success-foreground",
      )}
    >
      {ZM_Z3_STATUS[props.state.kind]}
    </span>
  );
}
