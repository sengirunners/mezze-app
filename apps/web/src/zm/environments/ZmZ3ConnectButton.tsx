import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";

import { Button } from "~/components/ui/button";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { connectPairing } from "~/connection/onboarding";
import { useAtomCommand } from "~/state/use-atom-command";

import { zmEnvironmentEnsure } from "../state";
import { ZM_Z3_ENABLE_COMMAND, type ZmZ3State, isZmZ3Action } from "./zmMachineEnvironment.logic";

const LABEL = { start: "Start Mezze here", connect: "Connect", "re-pair": "Re-pair" } as const;

/**
 * Start Z3 here (no Z3 running), Connect (running, not saved here) or Re-pair (saved, not
 * connected); nothing for other states or a session that may not ensure. zm mints a one-time code
 * on the machine; T3's own pairing spends it on each of the machine's addresses in turn, checking
 * the environment id first, so a wrong address never gets it and nothing is saved unless one answers.
 */
export function ZmZ3ConnectButton(props: {
  /** The environment whose zm asks. */
  environmentId: EnvironmentId;
  machine: string;
  state: ZmZ3State;
  size: "xs" | "sm";
  onConnected?: () => void;
}) {
  const { machine, state } = props;
  const canEnsure = useAtomValue(zmEnvironmentEnsure.permissionAtom(props.environmentId));
  const ensure = useAtomCommand(zmEnvironmentEnsure, { reportFailure: false });
  const pair = useAtomCommand(connectPairing, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  if (state.kind === "not-enabled") return <ZmZ3EnableCopy machine={machine} size={props.size} />;
  if (!canEnsure || !isZmZ3Action(state)) return null;

  const fail = (title: string, description: string) =>
    toastManager.add(stackedThreadToast({ type: "error", title, description }));
  const start = async () => {
    setBusy(true);
    const ensured = await ensure({
      environmentId: props.environmentId,
      input: { machine, project: state.project },
    });
    if (ensured._tag === "Failure") {
      setBusy(false);
      if (!isAtomCommandInterrupted(ensured)) {
        fail(`Could not start Mezze on ${machine}`, String(squashAtomCommandFailure(ensured)));
      }
      return;
    }
    const environment = ensured.value;
    let lastError: unknown;
    for (const url of environment.urls) {
      const paired = await pair({
        host: url,
        pairingCode: environment.credential,
        expectedEnvironmentId: EnvironmentId.make(environment.environmentId),
      });
      if (paired._tag === "Success") {
        setBusy(false);
        toastManager.add({
          type: "success",
          title: `${machine} connected`,
          description: "It is saved in Settings > Environments.",
        });
        props.onConnected?.();
        return;
      }
      if (isAtomCommandInterrupted(paired)) {
        setBusy(false);
        return;
      }
      lastError = squashAtomCommandFailure(paired);
    }
    setBusy(false);
    const tried =
      environment.urls.length === 0
        ? "zm found no private or tailnet address there."
        : `Tried ${environment.urls.join(", ")}.`;
    const why = lastError instanceof Error ? ` ${lastError.message}` : "";
    fail(
      `${environment.started ? "Started Mezze on" : "Mezze runs on"} ${machine}, not reachable from this device`,
      `${tried}${why} Nothing was saved.`,
    );
  };

  return (
    <Button size={props.size} variant="outline" disabled={busy} onClick={start}>
      {busy ? (state.kind === "start" ? "Starting…" : "Connecting…") : LABEL[state.kind]}
    </Button>
  );
}

/** zm cannot turn Z3 on from elsewhere; this copies the one command to run on the machine. */
function ZmZ3EnableCopy(props: { machine: string; size: "xs" | "sm" }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <Button
      size={props.size}
      variant="outline"
      aria-label={`Copy the command that enables Mezze, to run on ${props.machine}`}
      onClick={() => copyToClipboard(ZM_Z3_ENABLE_COMMAND, undefined)}
    >
      {isCopied ? "Copied" : "Copy command"}
    </Button>
  );
}
