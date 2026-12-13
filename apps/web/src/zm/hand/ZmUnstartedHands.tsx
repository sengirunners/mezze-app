import type { EnvironmentId } from "@t3tools/contracts";
import { type ApprovedHand, approvedHands } from "@t3tools/zm-client/hand";
import type { ZmDecision } from "@t3tools/zm-client/schema";
import type { ReactNode } from "react";

import { useEnvironmentQuery } from "~/state/query";

import { zmApprover } from "../state";
import { useHandStartOf } from "./handStarts";
import { checkableHands, handThreadsQuery, unstartedAt } from "./unstartedHands";

/**
 * Decided hand asks whose agent never started, given to `children` once per environment that
 * would start them, so Decisions shows them open instead of in its Decided fold.
 */
export function ZmUnstartedHands(props: {
  decisions: ReadonlyArray<ZmDecision>;
  /** The environment whose key answers for a project: its hands start there. */
  via: (project: string | undefined) => EnvironmentId;
  children: (entries: ReadonlyArray<ApprovedHand>) => ReactNode;
}) {
  const byEnvironment = new Map<EnvironmentId, Array<ZmDecision>>();
  for (const entry of props.decisions) {
    if (entry.ask?.card?.action?.kind !== "hand") continue;
    const environmentId = props.via(entry.project_slug);
    byEnvironment.set(environmentId, [...(byEnvironment.get(environmentId) ?? []), entry]);
  }
  return [...byEnvironment].map(([environmentId, decisions]) => (
    <UnstartedAt key={environmentId} environmentId={environmentId} decisions={decisions}>
      {props.children}
    </UnstartedAt>
  ));
}

function UnstartedAt(props: {
  environmentId: EnvironmentId;
  decisions: ReadonlyArray<ZmDecision>;
  children: (entries: ReadonlyArray<ApprovedHand>) => ReactNode;
}) {
  const approver = useEnvironmentQuery(
    zmApprover({ environmentId: props.environmentId, input: {} }),
  );
  const approved = approver.data
    ? checkableHands(approvedHands(props.decisions, approver.data))
    : [];
  const threads = useEnvironmentQuery(
    approved.length > 0 ? handThreadsQuery(props.environmentId, approved) : null,
  );
  const startOf = useHandStartOf();
  if (!threads.data) return null;
  // A start that found its thread already there is done too; one still starting shows its progress.
  const entries = unstartedAt(
    approved,
    threads.data,
    (askId) => startOf(props.environmentId, askId)?.kind === "started",
  );
  return entries.length > 0 ? props.children(entries) : null;
}
