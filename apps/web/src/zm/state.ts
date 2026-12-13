import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./harness/rpc";
import { isSettledCloudRunState } from "@t3tools/zm-client/automations";
import { persistQuery } from "@t3tools/client-runtime/state/query-persistence";
import { ZM_WS_METHODS } from "@t3tools/zm-client/rpc";
import { ZmMachines } from "@t3tools/zm-client/schema";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { cloudRunPollIntervalMs } from "./cloudRunOn/cloudRunOn.logic";

// Each poll runs a zm command on the server; surfaces pass a null atom while hidden.
export const zmProjects = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:projects",
  tag: ZM_WS_METHODS.projects,
  staleTimeMs: 5 * 60_000,
  idleTtlMs: 10 * 60_000,
});

export const zmInbox = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:inbox",
  tag: ZM_WS_METHODS.inbox,
  staleTimeMs: 5_000,
  refreshIntervalMs: 15_000,
  idleTtlMs: 30_000,
});

/** Bumped when Z3 itself made or settled asks (live lanes), so open Decisions lists refetch now. */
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

/** Another machine's list for the merged view (badge, alerts, Home): polled less often than the primary's. */
export const zmDecisionsBackground = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:decisions-background",
  tag: ZM_WS_METHODS.decisions,
  staleTimeMs: 60_000,
  refreshIntervalMs: 120_000,
  idleTtlMs: 30_000,
  refreshTrigger: () => zmDecisionsChanged,
});

export const zmMailReply = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:mail-reply",
  tag: ZM_WS_METHODS.mailReply,
});

// Live sessions (`zm ls`): an update offers "Turn into a decision" only when its agent can still answer.
export const zmSessions = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:sessions",
  tag: ZM_WS_METHODS.sessions,
  staleTimeMs: 30_000,
  refreshIntervalMs: 60_000,
  idleTtlMs: 30_000,
});

export const zmMailGotIt = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:mail-got-it",
  tag: ZM_WS_METHODS.mailGotIt,
});

export const zmMailMarkRead = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:mail-mark-read",
  tag: ZM_WS_METHODS.mailMarkRead,
});

export const zmSessionStop = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:session-stop",
  tag: ZM_WS_METHODS.sessionStop,
});

export const zmSessionSend = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:session-send",
  tag: ZM_WS_METHODS.sessionSend,
});

export const zmSessionOpenThread = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:session-open-thread",
  tag: ZM_WS_METHODS.sessionOpenThread,
});

export const zmAskWithdraw = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:ask-withdraw",
  tag: ZM_WS_METHODS.askWithdraw,
});

export const zmWorkComment = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:work-comment",
  tag: ZM_WS_METHODS.workComment,
});

export const zmIssues = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:issues",
  tag: ZM_WS_METHODS.issues,
  staleTimeMs: 30_000,
  refreshIntervalMs: 60_000,
  idleTtlMs: 60_000,
});

export const zmMail = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:mail",
  tag: ZM_WS_METHODS.mail,
  staleTimeMs: 5_000,
  refreshIntervalMs: 15_000,
  idleTtlMs: 30_000,
});

export const zmThread = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:thread",
  tag: ZM_WS_METHODS.thread,
  staleTimeMs: 5_000,
  refreshIntervalMs: 10_000,
  idleTtlMs: 30_000,
});

// The server caches main's CI for two minutes, so this poll never costs more gh calls.
export const zmMainCi = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:main-ci",
  tag: ZM_WS_METHODS.mainCi,
  staleTimeMs: 60_000,
  refreshIntervalMs: 120_000,
  idleTtlMs: 5 * 60_000,
});

// The server's own git check; the atom is per environment, so every sidebar row shares one poll.
export const zmKeptWorktrees = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:kept-worktrees",
  tag: ZM_WS_METHODS.keptWorktrees,
  staleTimeMs: 10_000,
  refreshIntervalMs: 30_000,
  idleTtlMs: 60_000,
});

// Read once when a turn ends (the row mounts its query then), never on a timer.
export const zmOwed = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:owed",
  tag: ZM_WS_METHODS.owed,
  staleTimeMs: 1_000,
  idleTtlMs: 60_000,
});

// zm fetches each provider at most every 15 seconds, so polling faster gains nothing.
export const zmConnections = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:connections",
  tag: ZM_WS_METHODS.connections,
  staleTimeMs: 10_000,
  refreshIntervalMs: 15_000,
  idleTtlMs: 60_000,
});

// The doctor probes this machine's container tools; it changes when the owner installs
// something, so it is read on open and by "Re-check", never polled.
export const zmHostDoctor = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:host-doctor",
  tag: ZM_WS_METHODS.hostDoctor,
  staleTimeMs: 60_000,
  idleTtlMs: 5 * 60_000,
});

export const zmHostShare = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:host-share",
  tag: ZM_WS_METHODS.hostShare,
});

export const zmMachines = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:machines",
  tag: ZM_WS_METHODS.machines,
  staleTimeMs: 5_000,
  refreshIntervalMs: 10_000,
  idleTtlMs: 30_000,
});

/** The VMs each machine lends and runs; each poll lists every project's targets and sandboxes. */
export const zmBoxes = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:boxes",
  tag: ZM_WS_METHODS.boxes,
  staleTimeMs: 15_000,
  refreshIntervalMs: 30_000,
  idleTtlMs: 30_000,
});

/**
 * `zm.machines` read rarely, for the machine an environment runs on: its `local` row. Kept on
 * disk, so an environment that is down after a reload still names its machine.
 */
export const zmSelfMachine = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:self-machine",
  tag: ZM_WS_METHODS.machines,
  persistence: persistQuery(ZmMachines),
  staleTimeMs: 10 * 60_000,
  idleTtlMs: 10 * 60_000,
});

export const zmOwner = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:owner",
  tag: ZM_WS_METHODS.owner,
  staleTimeMs: 30_000,
  refreshIntervalMs: 5 * 60_000,
  idleTtlMs: 60_000,
});

export const zmChoose = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:choose",
  tag: ZM_WS_METHODS.choose,
});

/** Z3's key approver: a choice that runs something is answered with its signature (zm SPEC 16). */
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

/** Which of a list of hand asks already have their thread here: another client may start one. */
export const zmAskHandThreads = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:ask-hand-threads",
  tag: ZM_WS_METHODS.askHandThreads,
  staleTimeMs: 10_000,
  refreshIntervalMs: 30_000,
  idleTtlMs: 60_000,
  refreshTrigger: () => zmDecisionsChanged,
});

export const zmAskHandStart = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:ask-hand-start",
  tag: ZM_WS_METHODS.askHandStart,
});

export const zmUndoDefault = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:undo-default",
  tag: ZM_WS_METHODS.undoDefault,
});

export const zmAskOutcome = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:ask-outcome",
  tag: ZM_WS_METHODS.askOutcome,
});

export const zmGitHubStart = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:github-start",
  tag: ZM_WS_METHODS.githubStart,
});

export const zmGitHubWait = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:github-wait",
  tag: ZM_WS_METHODS.githubWait,
});

export const zmAgentDecisions = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:agent-decisions",
  tag: ZM_WS_METHODS.agentDecisions,
  staleTimeMs: 60_000,
  refreshIntervalMs: 5 * 60_000,
  idleTtlMs: 60_000,
});

export const zmIssue = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:issue",
  tag: ZM_WS_METHODS.issue,
  staleTimeMs: 5_000,
  refreshIntervalMs: 30_000,
  idleTtlMs: 60_000,
});

// The server signs each image link for an hour; refreshing at half that keeps open views loading.
export const zmIssueAttachmentUrls = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:issue-attachment-urls",
  tag: ZM_WS_METHODS.issueAttachmentUrls,
  staleTimeMs: 20 * 60_000,
  refreshIntervalMs: 30 * 60_000,
  idleTtlMs: 30 * 60_000,
});

export const zmIssueEdit = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:issue-edit",
  tag: ZM_WS_METHODS.issueEdit,
});

export const zmTeamPost = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:team-post",
  tag: ZM_WS_METHODS.teamPost,
});

export const zmAgents = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:agents",
  tag: ZM_WS_METHODS.agents,
  staleTimeMs: 2_000,
  refreshIntervalMs: 5_000,
  idleTtlMs: 30_000,
});

// The same read for the always-on prompt alert (zmAlerts.ts): each look runs four zm commands.
export const zmAgentsWatch = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:agents-watch",
  tag: ZM_WS_METHODS.agents,
  staleTimeMs: 15_000,
  refreshIntervalMs: 30_000,
  idleTtlMs: 30_000,
});

export const zmIssueBoard = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:issue-board",
  tag: ZM_WS_METHODS.issueBoard,
  staleTimeMs: 15_000,
  refreshIntervalMs: 30_000,
  idleTtlMs: 60_000,
});

// One read of zm's own rollup (its themes, epics and claims): stale after 30 s, refreshed every
// minute (the board refreshes every 30 s).
export const zmWorkRollup = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:work-rollup",
  tag: ZM_WS_METHODS.workRollup,
  staleTimeMs: 30_000,
  refreshIntervalMs: 60_000,
  idleTtlMs: 60_000,
});

// `cswap list` reads claude-swap's cached usage, so a minute's poll costs one short process.
export const zmCswapAccounts = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:cswap-accounts",
  tag: ZM_WS_METHODS.cswapAccounts,
  staleTimeMs: 15_000,
  refreshIntervalMs: 60_000,
  idleTtlMs: 5 * 60_000,
});

export const zmCswapSwitch = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:cswap-switch",
  tag: ZM_WS_METHODS.cswapSwitch,
});

export const zmCswapAutoSwitchSet = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:cswap-auto-switch-set",
  tag: ZM_WS_METHODS.cswapAutoSwitchSet,
});

export const zmCswapRotationSet = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:cswap-rotation-set",
  tag: ZM_WS_METHODS.cswapRotationSet,
});

// The server caches each login's usage for five minutes, so polls cost no Codex start.
export const zmCodexAccounts = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:codex-accounts",
  tag: ZM_WS_METHODS.codexAccounts,
  staleTimeMs: 15_000,
  refreshIntervalMs: 60_000,
  idleTtlMs: 5 * 60_000,
});

export const zmCodexAccountSwitch = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:codex-account-switch",
  tag: ZM_WS_METHODS.codexAccountSwitch,
});

export const zmCodexAccountAdd = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:codex-account-add",
  tag: ZM_WS_METHODS.codexAccountAdd,
});

export const zmCodexAccountRemove = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:codex-account-remove",
  tag: ZM_WS_METHODS.codexAccountRemove,
});

// The server answers these from its own database; a 15 s poll keeps run ticks current.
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

// The list read once for one repo (`input.repo`), for a composer to find this project's recent runs
// after a reload: the composer is mounted all the time, so it must not poll what Automations
// polls while open, and the server's newest ten across repos could hold none of this project's.
export const zmCloudRunsRecent = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:cloud-runs-recent",
  tag: ZM_WS_METHODS.cloudRuns,
  staleTimeMs: 5 * 60_000,
  idleTtlMs: 30_000,
});

// One run by id on the server that launched it: the composer's status line. Each read asks
// GitHub for the run's pull request, so it stops once the run settles and slows down for a
// pull request left open.
export const zmCloudRunStatus = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:cloud-run-status",
  tag: ZM_WS_METHODS.cloudRunStatus,
  staleTimeMs: 30_000,
  refreshIntervalMs: (run) => cloudRunPollIntervalMs(run, Date.now()),
  idleTtlMs: 30_000,
  isFinal: (run) => isSettledCloudRunState(run.state),
});

// A Codex cloud run's change, read only while a person has it open (Show the diff), which is
// offered once the run is ready; a ready run's diff does not change, so it is not read again.
export const zmCloudRunDiff = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:cloud-run-diff",
  tag: ZM_WS_METHODS.cloudRunDiff,
  staleTimeMs: 10 * 60_000,
  idleTtlMs: 60_000,
});

/** Automations > Cloud environments: where cloud runs go, edited by a person. */
export const zmCloudEnvironments = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:cloud-environments",
  tag: ZM_WS_METHODS.cloudEnvironments,
  staleTimeMs: 10_000,
  idleTtlMs: 60_000,
});

/**
 * Compute: the cloud environments each login can reach. The server answers from its own cache and
 * lists in the background, so polling is cheap and picks up a listing once it lands.
 */
export const zmCloudReach = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:cloud-reach",
  tag: ZM_WS_METHODS.cloudReach,
  staleTimeMs: 10_000,
  refreshIntervalMs: 20_000,
  idleTtlMs: 30_000,
});

/** Starts a cloud run from a project's checkout (the composer's Run on > Claude cloud). */
export const zmCloudRunLaunch = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:cloud-run-launch",
  tag: ZM_WS_METHODS.cloudRunLaunch,
});

/** One more message to a cloud run's session (its status line and the Cloud runs list). */
export const zmCloudRunSend = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:cloud-run-send",
  tag: ZM_WS_METHODS.cloudRunSend,
});

export const zmCloudEnvironmentAdd = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:cloud-environment-add",
  tag: ZM_WS_METHODS.cloudEnvironmentAdd,
});

export const zmCloudEnvironmentCapture = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:cloud-environment-capture",
  tag: ZM_WS_METHODS.cloudEnvironmentCapture,
});

export const zmCloudEnvironmentDiscover = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:cloud-environment-discover",
  tag: ZM_WS_METHODS.cloudEnvironmentDiscover,
});

export const zmCloudEnvironmentRelabel = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:cloud-environment-relabel",
  tag: ZM_WS_METHODS.cloudEnvironmentRelabel,
});

export const zmCloudEnvironmentRemove = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:cloud-environment-remove",
  tag: ZM_WS_METHODS.cloudEnvironmentRemove,
});

export const zmAutomationRuns = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:automation-runs",
  tag: ZM_WS_METHODS.automationRuns,
  staleTimeMs: 5_000,
  idleTtlMs: 30_000,
});

export const zmAutomationFile = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:automation-file",
  tag: ZM_WS_METHODS.automationFile,
  staleTimeMs: 0,
  idleTtlMs: 10_000,
});

/** The same read, once and fresh: a save that must start from the file as it now stands. */
export const zmAutomationFileRead = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:automation-file-read",
  tag: ZM_WS_METHODS.automationFile,
});

export const zmAutomationFilePut = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:automation-file-put",
  tag: ZM_WS_METHODS.automationFilePut,
});

export const zmAutomationDescribe = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:automation-describe",
  tag: ZM_WS_METHODS.automationDescribe,
});

// What publishing would do; each read asks zm who reads each project, so no polling.
export const zmAutomationPublishPlan = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:automation-publish-plan",
  tag: ZM_WS_METHODS.automationPublishPlan,
  staleTimeMs: 0,
  idleTtlMs: 10_000,
});

export const zmAutomationTeamSet = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:automation-team-set",
  tag: ZM_WS_METHODS.automationTeamSet,
});

export const zmAutomationProjectsSet = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:automation-projects-set",
  tag: ZM_WS_METHODS.automationProjectsSet,
});

export const zmAutomationStoreSet = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:automation-store-set",
  tag: ZM_WS_METHODS.automationStoreSet,
});

// The home's claim and its records that need a person; local reads only, so it polls with the list.
export const zmAutomationRecords = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:automation-records",
  tag: ZM_WS_METHODS.automationRecords,
  staleTimeMs: 5_000,
  refreshIntervalMs: 15_000,
  idleTtlMs: 30_000,
});

// One zm read per open comparison.
export const zmAutomationRecordVersions = createEnvironmentRpcQueryAtomFamily(
  connectionAtomRuntime,
  {
    label: "environment-data:zm:automation-record-versions",
    tag: ZM_WS_METHODS.automationRecordVersions,
    staleTimeMs: 0,
    idleTtlMs: 10_000,
  },
);

export const zmAutomationSecretSet = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:automation-secret-set",
  tag: ZM_WS_METHODS.automationSecretSet,
});

/** A secret card's recipient key and this machine's trust in it; read only while the card is open. */
export const zmSecretKey = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:secret-key",
  tag: ZM_WS_METHODS.secretKey,
  staleTimeMs: 0,
  idleTtlMs: 30_000,
});

export const zmSecretSend = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:secret-send",
  tag: ZM_WS_METHODS.secretSend,
});

export const zmAutomationRecordResolve = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:automation-record-resolve",
  tag: ZM_WS_METHODS.automationRecordResolve,
});

// Each read lists every zm session and stats this machine's transcripts: a few seconds cold,
// under one warm. No polling; the Usage page's refresh and window changes read it again.
export const zmUsageBreakdown = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:usage-breakdown",
  tag: ZM_WS_METHODS.usageBreakdown,
  staleTimeMs: 5 * 60_000,
  idleTtlMs: 10 * 60_000,
});

// The person's own window lives in files and environments the app does not watch.
export const zmCompactionStatus = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:compaction-status",
  tag: ZM_WS_METHODS.compactionStatus,
  staleTimeMs: 15_000,
  idleTtlMs: 5 * 60_000,
});

// One read per environment that every thread row and the header share; it reads only the
// provider turns of threads active this week, so a minute's refresh is cheap.
export const zmThreadTokens = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:thread-tokens",
  tag: ZM_WS_METHODS.threadTokens,
  staleTimeMs: 30_000,
  refreshIntervalMs: 60_000,
  idleTtlMs: 5 * 60_000,
});

export const zmEnvironmentEnsure = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:environment-ensure",
  tag: ZM_WS_METHODS.environmentEnsure,
});

export const zmLaneSuggest = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:lane-suggest",
  tag: ZM_WS_METHODS.laneSuggest,
});

export const zmLaneStart = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:lane-start",
  tag: ZM_WS_METHODS.laneStart,
});

/** Settings > Connections > Access: zm tokens, approvers and invites; read once per visit. */
export const zmAccess = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:access",
  tag: ZM_WS_METHODS.access,
  staleTimeMs: 10_000,
  idleTtlMs: 60_000,
});

export const zmAccessRevoke = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:access-revoke",
  tag: ZM_WS_METHODS.accessRevoke,
});

export const zmApproverPairMe = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:approver-pair-me",
  tag: ZM_WS_METHODS.approverPairMe,
});

/** Settings > Connections > API key pool: masked keys and their cool-down state; read per visit. */
export const zmKeyGroups = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:key-groups",
  tag: ZM_WS_METHODS.keyGroups,
  staleTimeMs: 10_000,
  idleTtlMs: 60_000,
});

export const zmKeyGroupAdd = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:key-group-add",
  tag: ZM_WS_METHODS.keyGroupAdd,
});

export const zmKeyGroupRemove = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:key-group-remove",
  tag: ZM_WS_METHODS.keyGroupRemove,
});

export const zmKeyGroupSetEnabled = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:key-group-set-enabled",
  tag: ZM_WS_METHODS.keyGroupSetEnabled,
});

export const zmKeyGroupReorder = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:key-group-reorder",
  tag: ZM_WS_METHODS.keyGroupReorder,
});

export const zmKeyGroupSetOneShot = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:key-group-set-one-shot",
  tag: ZM_WS_METHODS.keyGroupSetOneShot,
});

export const zmKeyGroupImport = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:key-group-import",
  tag: ZM_WS_METHODS.keyGroupImport,
});

export const zmKeyGroupClientKey = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:key-group-client-key",
  tag: ZM_WS_METHODS.keyGroupClientKey,
});

// Door URLs are credentials, so even the status is an operate-scoped command, not a query.
export const zmDoorStatus = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:door-status",
  tag: ZM_WS_METHODS.doorStatus,
});

export const zmDoorSetOn = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:door-set-on",
  tag: ZM_WS_METHODS.doorSetOn,
});

export const zmDoorRotate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:door-rotate",
  tag: ZM_WS_METHODS.doorRotate,
});

export const zmDoorDeliveries = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:zm:door-deliveries",
  tag: ZM_WS_METHODS.doorDeliveries,
});

/** Read exact draft copy only while its decision is visible. */
export const zmWorkRead = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:work-read",
  tag: ZM_WS_METHODS.workRead,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

// The server keeps closed months on disk and re-reads the rest at most every five minutes.
export const zmRank = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:zm:rank",
  tag: ZM_WS_METHODS.rank,
  staleTimeMs: 5 * 60_000,
  refreshIntervalMs: 5 * 60_000,
  idleTtlMs: 10 * 60_000,
});
