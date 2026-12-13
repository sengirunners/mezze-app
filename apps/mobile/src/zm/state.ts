import type { EnvironmentId } from "@t3tools/contracts";
import type { AnswerVia } from "@t3tools/zm-client/decisions";
import { ZM_WS_METHODS } from "@t3tools/zm-client/rpc";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./harness/rpc";
import { environmentPresentations } from "../state/presentation";

// The same zm RPCs the desktop's Decisions and Agents surfaces read; each poll runs a zm command
// on the Mac, so screens pass a null atom while hidden.
/** Bumped when a held answer has been sent, so open Decisions lists read zm again at once. */
export const zmDecisionsChanged = Atom.make(0).pipe(
  Atom.keepAlive,
  Atom.withLabel("zm:decisions-changed"),
);

export const zmDecisions = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:decisions",
  tag: ZM_WS_METHODS.decisions,
  staleTimeMs: 10_000,
  refreshIntervalMs: 30_000,
  idleTtlMs: 30_000,
  refreshTrigger: () => zmDecisionsChanged,
});

export const zmOwner = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:owner",
  tag: ZM_WS_METHODS.owner,
  staleTimeMs: 30_000,
  refreshIntervalMs: 5 * 60_000,
  idleTtlMs: 60_000,
});

export const zmSessions = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:sessions",
  tag: ZM_WS_METHODS.sessions,
  staleTimeMs: 5_000,
  refreshIntervalMs: 15_000,
  idleTtlMs: 30_000,
});

export const zmChoose = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:choose",
  tag: ZM_WS_METHODS.choose,
});

/** The Mac's Z3 key approver: a choice that runs something is answered with its signature. */
export const zmApprover = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:approver",
  tag: ZM_WS_METHODS.approver,
  staleTimeMs: 10_000,
  idleTtlMs: 60_000,
});

export const zmDecide = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:decide",
  tag: ZM_WS_METHODS.decide,
});

/** An owner's word on work that ran unchecked: Looks right or Something's wrong. */
export const zmAskOutcome = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:ask-outcome",
  tag: ZM_WS_METHODS.askOutcome,
});

export const zmUndoDefault = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:undo-default",
  tag: ZM_WS_METHODS.undoDefault,
});

export const zmPushRegister = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:push-register",
  tag: ZM_WS_METHODS.pushRegister,
});

// Three small bd reads per project and one `zm inflight` on the Mac, so a minute apart.
export const zmIssueBoard = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:issue-board",
  tag: ZM_WS_METHODS.issueBoard,
  staleTimeMs: 30_000,
  refreshIntervalMs: 60_000,
  idleTtlMs: 60_000,
});

export const zmIssue = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:issue",
  tag: ZM_WS_METHODS.issue,
  staleTimeMs: 10_000,
  refreshIntervalMs: 30_000,
  idleTtlMs: 30_000,
});

// The server signs each image link for an hour; refreshing at half that keeps the screen loading.
export const zmIssueAttachmentUrls = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:issue-attachment-urls",
  tag: ZM_WS_METHODS.issueAttachmentUrls,
  staleTimeMs: 20 * 60_000,
  refreshIntervalMs: 30 * 60_000,
  idleTtlMs: 30 * 60_000,
});

export const zmWorkComment = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:work-comment",
  tag: ZM_WS_METHODS.workComment,
});

// Team chat: the room polls while the Chat part of Today is open, like the desktop's panel.
export const zmMail = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:mail",
  tag: ZM_WS_METHODS.mail,
  staleTimeMs: 5_000,
  refreshIntervalMs: 15_000,
  idleTtlMs: 30_000,
});

export const zmProjects = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:projects",
  tag: ZM_WS_METHODS.projects,
  staleTimeMs: 5 * 60_000,
  idleTtlMs: 10 * 60_000,
});

export const zmTeamPost = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:team-post",
  tag: ZM_WS_METHODS.teamPost,
});

export const zmMailReply = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:mail-reply",
  tag: ZM_WS_METHODS.mailReply,
});

export const zmMailGotIt = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:mail-got-it",
  tag: ZM_WS_METHODS.mailGotIt,
});

// Where the person has read each conversation, kept by zm so every device agrees.
export const zmMailMarkRead = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:mail-mark-read",
  tag: ZM_WS_METHODS.mailMarkRead,
});

// The automations list's health and last runs, read from the server's own run rows (no zm
// command), so the Today row and the list can poll like the desktop's surface.
export const zmAutomations = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:automations",
  tag: ZM_WS_METHODS.automations,
  staleTimeMs: 5_000,
  refreshIntervalMs: 15_000,
  idleTtlMs: 30_000,
});

// Every job in zm across homes (the Team list): one socket read per project, so it polls slower.
export const zmAutomationTeam = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:automation-team",
  tag: ZM_WS_METHODS.automationTeam,
  staleTimeMs: 15_000,
  refreshIntervalMs: 60_000,
  idleTtlMs: 30_000,
});

// This machine's claim on each zm project it publishes into: local reads, so it polls with the list.
export const zmAutomationRecords = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:automation-records",
  tag: ZM_WS_METHODS.automationRecords,
  staleTimeMs: 5_000,
  refreshIntervalMs: 15_000,
  idleTtlMs: 30_000,
});

// One desk's jobs with their newest runs and blocks, read only while a desk page is open.
export const zmAutomationDesk = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:automation-desk",
  tag: ZM_WS_METHODS.automationDesk,
  staleTimeMs: 15_000,
  refreshIntervalMs: 60_000,
  idleTtlMs: 30_000,
});

// Each read asks GitHub about every run shown, so it is read only while its section is open.
export const zmCloudRuns = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:cloud-runs",
  tag: ZM_WS_METHODS.cloudRuns,
  staleTimeMs: 30_000,
  refreshIntervalMs: 60_000,
  idleTtlMs: 30_000,
});

// Read once when a turn ends (the row mounts its query then), never on a timer.
export const zmOwed = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:owed",
  tag: ZM_WS_METHODS.owed,
  staleTimeMs: 1_000,
  idleTtlMs: 60_000,
});

/** Stops a helper session this thread's agent started (the still-running row's Stop). */
export const zmSessionStop = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:session-stop",
  tag: ZM_WS_METHODS.sessionStop,
});

/** One more message to a Claude cloud run's session, from its row under Cloud runs. */
export const zmCloudRunSend = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:cloud-run-send",
  tag: ZM_WS_METHODS.cloudRunSend,
});

/** Read exact draft copy only while its decision is visible. */
export const zmWorkRead = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:work-read",
  tag: ZM_WS_METHODS.workRead,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

/**
 * zm's owner read for `projects` (a JSON array) on every connected environment, so a card can
 * answer through the one whose zm is the owner, whichever environment listed it (zm-khzu). The
 * phone connects to few environments; each read is the owner atom above, shared and cached.
 */
export const zmOwnersAcross = Atom.family((projectsKey: string) =>
  Atom.make((get): ReadonlyArray<AnswerVia<EnvironmentId>> => {
    const projects = JSON.parse(projectsKey) as ReadonlyArray<string>;
    if (projects.length === 0) return [];
    const reads: Array<AnswerVia<EnvironmentId>> = [];
    for (const [environmentId, presentation] of get(environmentPresentations.presentationsAtom)) {
      if (presentation.connection.phase !== "connected" || presentation.serverConfig === null) {
        continue;
      }
      const result = get(zmOwner({ environmentId, input: { projects } }));
      reads.push({
        environmentId,
        label: presentation.entry.target.label,
        owners:
          result._tag === "Failure"
            ? null
            : (AsyncResult.getOrElse(result, () => null)?.projects ?? undefined),
      });
    }
    return reads;
  }).pipe(Atom.withLabel(`environment-data:zm:owners-across:${projectsKey}`)),
);
