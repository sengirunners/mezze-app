import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import {
  BdIssueList,
  CswapAccountList,
  CswapSwitchInput,
  CswapAutoSwitchSetInput,
  CswapRotationSetInput,
  ZmAgentDecisionList,
  ZmAgentList,
  ZmApproverStatus,
  ZmChooseInput,
  ZmChooseResult,
  ZmUndoDefaultInput,
  ZmUndoDefaultResult,
  ZmAskOutcomeInput,
  ZmAskOutcomeResult,
  ZmGitHubOutcome,
  ZmGitHubStart,
  ZmGitHubStartInput,
  ZmGitHubWaitInput,
  ZmOwnerInput,
  ZmOwnerList,
  ZmDecideInput,
  ZmDecideResult,
  ZmDecisionList,
  ZmDoorDeliveries,
  ZmDoorDeliveriesInput,
  ZmDoorSetOnInput,
  ZmDoorStatus,
  ZmDoorTaskInput,
  ZmError,
  ZmInbox,
  ZmInflightList,
  ZmIssueAttachmentUrls,
  ZmIssueAttachmentUrlsInput,
  ZmIssueDetail,
  ZmIssueEditInput,
  ZmIssueInput,
  ZmWorkReadInput,
  ZmWorkRecord,
  ZmIssuesInput,
  ZmIssueThemeList,
  ZmIssueThemesInput,
  ZmMailAckInput,
  ZmMailMarkReadInput,
  ZmBoxes,
  ZmMachines,
  ZmMailReplyInput,
  ZmTeamPostInput,
  ZmTeamRoom,
  ZmThreadInput,
  ZmProjectList,
  ZmPushRegisterInput,
  ZmSessionList,
  ZmWorkCommentInput,
  ZmAskWithdrawInput,
  ZmSessionOpenThreadInput,
  ZmSessionSendInput,
  ZmSessionThread,
  ZmSessionStopInput,
  ZmIssueBoard,
  ZmIssueBoardInput,
  ZmWorkRollup,
  ZmWorkRollupInput,
} from "./schema.ts";
import {
  ZmAutomationDescribeInput,
  ZmAutomationProjectsSetInput,
  ZmAutomationProjectsSetResult,
  ZmAutomationPublishPlan,
  ZmAutomationPublishPlanInput,
  ZmAutomationStoreSetInput,
  ZmAutomationStoreSetResult,
  ZmAutomationTeamSetInput,
  ZmAutomationTeamSetResult,
  ZmAutomationFile,
  ZmAutomationFileInput,
  ZmAutomationFilePutInput,
  ZmAutomationList,
  ZmCloudEnvironment,
  ZmCloudEnvironmentCaptured,
  ZmCloudEnvironmentDiscovered,
  ZmCloudEnvironmentCaptureInput,
  ZmCloudEnvironmentList,
  ZmCloudReach,
  ZmCloudEnvironmentRelabelInput,
  ZmCloudEnvironmentRemoveInput,
  ZmCloudRunLaunched,
  ZmCloudRunLaunchInput,
  ZmCloudRunList,
  ZmCloudRunSendInput,
  ZmCloudRunSent,
  ZmCloudRunDiff,
  ZmCloudRunDiffInput,
  ZmCloudRunsInput,
  ZmCloudRun,
  ZmCloudRunStatusInput,
  ZmAutomationRuns,
  ZmAutomationRunsInput,
} from "./automations.ts";
import { ZmDesk, ZmDeskInput } from "./deskPage.ts";
import { ZmTeamAutomations } from "./teamAutomations.ts";
import { ZmUsageBreakdown, ZmUsageInput } from "./usage.ts";
import { ZmCompactionStatus, ZmCompactionStatusInput } from "./compactionBudget.ts";
import { ZmThreadTokensInput, ZmThreadTokensList } from "./threadTokens.ts";
import { CodexAccountInput, CodexAccountList, CodexAccountLogin } from "./codexAccounts.ts";
import {
  ZmAskHandStart,
  ZmAskHandStartInput,
  ZmAskHandThreads,
  ZmAskHandThreadsInput,
} from "./hand.ts";
import { ZmLaneAsked, ZmLaneStarted, ZmLaneStartInput, ZmLaneSuggestInput } from "./lanes.ts";
import { ZmMainCi } from "./ci.ts";
import { ZmRank, ZmRankInput } from "./rank.ts";
import { ZmKeptWorktrees, ZmKeptWorktreesInput } from "./keptWorktrees.ts";
import { ZmOwed, ZmOwedInput } from "./owed.ts";
import { ZmSecretRequestList } from "./secretRequests.ts";
import {
  ZmSecretKeyInput,
  ZmSecretKeyList,
  ZmSecretSendInput,
  ZmSecretSendResult,
} from "./secretDrop.ts";
import { ZmConnections } from "./connections.ts";
import { ZmEnvironment, ZmEnvironmentEnsureInput } from "./environments.ts";
import { ZmHostReport, ZmHostShareInput, ZmHostShareResult } from "./host.ts";
import { ZmAccess, ZmAccessRevokeInput, ZmPairMe, ZmPairMeInput } from "./access.ts";
import {
  ZmKeyGroupAddInput,
  ZmKeyGroupClientKey,
  ZmKeyGroupGroupInput,
  ZmKeyGroupImportResult,
  ZmKeyGroupKeyInput,
  ZmKeyGroupList,
  ZmKeyGroupReorderInput,
  ZmKeyGroupSetEnabledInput,
  ZmKeyGroupSetOneShotInput,
  ZmKeyView,
} from "./keyGroups.ts";

export const ZM_WS_METHODS = {
  sessions: "zm.sessions",
  projects: "zm.projects",
  inbox: "zm.inbox",
  decisions: "zm.decisions",
  inflight: "zm.inflight",
  issues: "zm.issues",
  issue: "zm.issue",
  workRead: "zm.workRead",
  issueAttachmentUrls: "zm.issueAttachmentUrls",
  issueThemes: "zm.issueThemes",
  issueEdit: "zm.issueEdit",
  mail: "zm.mail",
  thread: "zm.thread",
  machines: "zm.machines",
  boxes: "zm.boxes",
  mailReply: "zm.mailReply",
  teamPost: "zm.teamPost",
  mailAck: "zm.mailAck",
  mailGotIt: "zm.mailGotIt",
  mailMarkRead: "zm.mailMarkRead",
  workComment: "zm.workComment",
  approver: "zm.approver",
  approverForget: "zm.approverForget",
  decide: "zm.decide",
  agentDecisions: "zm.agentDecisions",
  owner: "zm.owner",
  choose: "zm.choose",
  undoDefault: "zm.undoDefault",
  askOutcome: "zm.askOutcome",
  githubStart: "zm.githubStart",
  githubWait: "zm.githubWait",
  pushRegister: "zm.pushRegister",
  agents: "zm.agents",
  issueBoard: "zm.issueBoard",
  workRollup: "zm.workRollup",
  cswapAccounts: "zm.cswapAccounts",
  cswapSwitch: "zm.cswapSwitch",
  cswapAutoSwitchSet: "zm.cswapAutoSwitchSet",
  cswapRotationSet: "zm.cswapRotationSet",
  codexAccounts: "zm.codexAccounts",
  codexAccountSwitch: "zm.codexAccountSwitch",
  codexAccountAdd: "zm.codexAccountAdd",
  codexAccountRemove: "zm.codexAccountRemove",
  automations: "zm.automations",
  automationRuns: "zm.automationRuns",
  automationFile: "zm.automationFile",
  automationFilePut: "zm.automationFilePut",
  automationDescribe: "zm.automationDescribe",
  automationPublishPlan: "zm.automationPublishPlan",
  automationTeamSet: "zm.automationTeamSet",
  automationProjectsSet: "zm.automationProjectsSet",
  automationStoreSet: "zm.automationStoreSet",
  automationRecords: "zm.automationRecords",
  automationTeam: "zm.automationTeam",
  automationDesk: "zm.automationDesk",
  automationSecretSet: "zm.automationSecretSet",
  automationRecordVersions: "zm.automationRecordVersions",
  automationRecordResolve: "zm.automationRecordResolve",
  cloudRuns: "zm.cloudRuns",
  cloudRunStatus: "zm.cloudRunStatus",
  cloudRunLaunch: "zm.cloudRunLaunch",
  cloudRunSend: "zm.cloudRunSend",
  cloudRunDiff: "zm.cloudRunDiff",
  cloudEnvironments: "zm.cloudEnvironments",
  cloudReach: "zm.cloudReach",
  cloudEnvironmentAdd: "zm.cloudEnvironmentAdd",
  cloudEnvironmentCapture: "zm.cloudEnvironmentCapture",
  cloudEnvironmentDiscover: "zm.cloudEnvironmentDiscover",
  cloudEnvironmentRelabel: "zm.cloudEnvironmentRelabel",
  cloudEnvironmentRemove: "zm.cloudEnvironmentRemove",
  usageBreakdown: "zm.usageBreakdown",
  compactionStatus: "zm.compactionStatus",
  threadTokens: "zm.threadTokens",
  sessionStop: "zm.sessionStop",
  sessionSend: "zm.sessionSend",
  sessionOpenThread: "zm.sessionOpenThread",
  askWithdraw: "zm.askWithdraw",
  mainCi: "zm.mainCi",
  rank: "zm.rank",
  owed: "zm.owed",
  secretRequests: "zm.secretRequests",
  secretKey: "zm.secretKey",
  secretSend: "zm.secretSend",
  connections: "zm.connections",
  environmentEnsure: "zm.environmentEnsure",
  laneSuggest: "zm.laneSuggest",
  laneStart: "zm.laneStart",
  askHandStart: "zm.askHandStart",
  askHandThreads: "zm.askHandThreads",
  hostDoctor: "zm.hostDoctor",
  hostShare: "zm.hostShare",
  access: "zm.access",
  accessRevoke: "zm.accessRevoke",
  approverPairMe: "zm.approverPairMe",
  keyGroups: "zm.keyGroups",
  keyGroupAdd: "zm.keyGroupAdd",
  keyGroupRemove: "zm.keyGroupRemove",
  keyGroupSetEnabled: "zm.keyGroupSetEnabled",
  keyGroupReorder: "zm.keyGroupReorder",
  keyGroupImport: "zm.keyGroupImport",
  keyGroupClientKey: "zm.keyGroupClientKey",
  keyGroupSetOneShot: "zm.keyGroupSetOneShot",
  doorStatus: "zm.doorStatus",
  doorSetOn: "zm.doorSetOn",
  doorRotate: "zm.doorRotate",
  doorDeliveries: "zm.doorDeliveries",
  keptWorktrees: "zm.keptWorktrees",
} as const;

/** How this home's tasks stand against its zm records (`Z3_AUTOMATION_STORE`). */
export const ZmAutomationRecordState = Schema.Struct({
  mode: Schema.Literals(["zm", "z3"]),
  /** The first project in `Z3_AUTOMATION_PROJECTS`, the list this home publishes into. */
  project: Schema.NullOr(Schema.String),
  /** Over every listed project: `holds` only when it holds them all, the first reason if not. */
  claim: Schema.Struct({
    install: Schema.String,
    home: Schema.NullOr(Schema.String),
    holds: Schema.Boolean,
    /** Why this install does not fire, project or write the door, or null. */
    reason: Schema.NullOr(Schema.String),
    refused: Schema.NullOr(Schema.String),
  }),
  /** One per listed project, in list order: its own claim and import (none from an older server). */
  claims: Schema.Array(
    Schema.Struct({
      project: Schema.String,
      holds: Schema.Boolean,
      reason: Schema.NullOr(Schema.String),
      refused: Schema.NullOr(Schema.String),
      importDone: Schema.Boolean,
    }),
  ).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** When zm last answered a look: tasks are definitions as of then. */
  asOf: Schema.NullOr(Schema.String),
  zmError: Schema.NullOr(Schema.String),
  importDone: Schema.Boolean,
  links: Schema.Array(
    Schema.Struct({
      taskId: Schema.String,
      recordId: Schema.String,
      /** The zm project the record is in; null for a link from before links kept it. */
      zmProject: Schema.NullOr(Schema.String).pipe(
        Schema.withDecodingDefault(Effect.succeed(null)),
      ),
      appliedRev: Schema.Number,
      listedRev: Schema.NullOr(Schema.Number),
      hold: Schema.NullOr(Schema.Literals(["auto", "stop", "conflict"])),
      /** Why the record's last rev was not applied here (a missing secret, say). */
      unapplied: Schema.NullOr(Schema.String),
      stale: Schema.Boolean,
      /** A stop, delete or move zm has not heard yet. */
      held: Schema.Boolean,
      /** Whether the task is on this machine (a signed webhook waits for its secret). */
      present: Schema.Boolean,
    }),
  ),
  /** Tasks naming a listed team that have no record yet. */
  unlinked: Schema.Array(Schema.String),
  /** Jobs that name a team this install does not publish into, and why they stay here. */
  kept: Schema.Array(Schema.Struct({ taskId: Schema.String, reason: Schema.String })).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});
export type ZmAutomationRecordState = typeof ZmAutomationRecordState.Type;

/** `unapplied` for a signed webhook record that waits for `zm.automationSecretSet`. */
export const AUTOMATION_SECRET_MISSING =
  "This signed webhook needs its signing secret on this machine.";

export const ZmAutomationSecretSetInput = Schema.Struct({
  recordId: Schema.String,
  secret: Schema.optional(Schema.String),
  secretRef: Schema.optional(Schema.String),
});
export type ZmAutomationSecretSetInput = typeof ZmAutomationSecretSetInput.Type;

export const ZmAutomationSecretSetResult = Schema.Struct({
  taskId: Schema.String,
  applied: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

export const ZmAutomationRecordVersionsInput = Schema.Struct({ taskId: Schema.String });
export type ZmAutomationRecordVersionsInput = typeof ZmAutomationRecordVersionsInput.Type;

/** A conflicted task's two files: this machine's and zm's (null once zm deleted the record). */
export const ZmAutomationRecordVersions = Schema.Struct({
  taskId: Schema.String,
  recordId: Schema.String,
  local: Schema.NullOr(Schema.String),
  zm: Schema.NullOr(Schema.String),
  zmRev: Schema.NullOr(Schema.Number),
});
export type ZmAutomationRecordVersions = typeof ZmAutomationRecordVersions.Type;

export const ZmAutomationRecordResolveInput = Schema.Struct({
  taskId: Schema.String,
  action: Schema.Literals(["keepLocal", "takeZm", "sendToZm"]),
});
export type ZmAutomationRecordResolveInput = typeof ZmAutomationRecordResolveInput.Type;

const read = <Tag extends string, S extends Schema.Top>(tag: Tag, success: S) =>
  Rpc.make(tag, { payload: Schema.Struct({}), success, error: ZmError });

const write = <Tag extends string, P extends Schema.Struct.Fields>(
  tag: Tag,
  payload: Schema.Struct<P>,
) => Rpc.make(tag, { payload, success: Schema.Struct({}), error: ZmError });

/** Spread into T3's `WsRpcGroup`; its scope middleware adds the authorization error. */
export const ZM_WS_RPCS = [
  read(ZM_WS_METHODS.sessions, ZmSessionList),
  read(ZM_WS_METHODS.projects, ZmProjectList),
  read(ZM_WS_METHODS.inbox, ZmInbox),
  read(ZM_WS_METHODS.decisions, ZmDecisionList),
  read(ZM_WS_METHODS.inflight, ZmInflightList),
  Rpc.make(ZM_WS_METHODS.issues, { payload: ZmIssuesInput, success: BdIssueList, error: ZmError }),
  Rpc.make(ZM_WS_METHODS.workRead, {
    payload: ZmWorkReadInput,
    success: ZmWorkRecord,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.issue, { payload: ZmIssueInput, success: ZmIssueDetail, error: ZmError }),
  Rpc.make(ZM_WS_METHODS.issueAttachmentUrls, {
    payload: ZmIssueAttachmentUrlsInput,
    success: ZmIssueAttachmentUrls,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.issueThemes, {
    payload: ZmIssueThemesInput,
    success: ZmIssueThemeList,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.issueEdit, {
    payload: ZmIssueEditInput,
    success: Schema.Struct({}),
    error: ZmError,
  }),
  read(ZM_WS_METHODS.mail, ZmTeamRoom),
  read(ZM_WS_METHODS.machines, ZmMachines),
  read(ZM_WS_METHODS.boxes, ZmBoxes),
  Rpc.make(ZM_WS_METHODS.thread, { payload: ZmThreadInput, success: ZmInbox, error: ZmError }),
  write(ZM_WS_METHODS.mailReply, ZmMailReplyInput),
  write(ZM_WS_METHODS.teamPost, ZmTeamPostInput),
  write(ZM_WS_METHODS.mailAck, ZmMailAckInput),
  write(ZM_WS_METHODS.mailGotIt, ZmMailAckInput),
  write(ZM_WS_METHODS.mailMarkRead, ZmMailMarkReadInput),
  write(ZM_WS_METHODS.workComment, ZmWorkCommentInput),
  read(ZM_WS_METHODS.approver, ZmApproverStatus),
  read(ZM_WS_METHODS.agentDecisions, ZmAgentDecisionList),
  write(ZM_WS_METHODS.approverForget, Schema.Struct({})),
  Rpc.make(ZM_WS_METHODS.decide, {
    payload: ZmDecideInput,
    success: ZmDecideResult,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.owner, { payload: ZmOwnerInput, success: ZmOwnerList, error: ZmError }),
  Rpc.make(ZM_WS_METHODS.choose, {
    payload: ZmChooseInput,
    success: ZmChooseResult,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.undoDefault, {
    payload: ZmUndoDefaultInput,
    success: ZmUndoDefaultResult,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.askOutcome, {
    payload: ZmAskOutcomeInput,
    success: ZmAskOutcomeResult,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.githubStart, {
    payload: ZmGitHubStartInput,
    success: ZmGitHubStart,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.githubWait, {
    payload: ZmGitHubWaitInput,
    success: ZmGitHubOutcome,
    error: ZmError,
  }),
  write(ZM_WS_METHODS.pushRegister, ZmPushRegisterInput),
  read(ZM_WS_METHODS.agents, ZmAgentList),
  Rpc.make(ZM_WS_METHODS.issueBoard, {
    payload: ZmIssueBoardInput,
    success: ZmIssueBoard,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.workRollup, {
    payload: ZmWorkRollupInput,
    success: ZmWorkRollup,
    error: ZmError,
  }),
  read(ZM_WS_METHODS.cswapAccounts, CswapAccountList),
  write(ZM_WS_METHODS.cswapSwitch, CswapSwitchInput),
  write(ZM_WS_METHODS.cswapAutoSwitchSet, CswapAutoSwitchSetInput),
  write(ZM_WS_METHODS.cswapRotationSet, CswapRotationSetInput),
  read(ZM_WS_METHODS.codexAccounts, CodexAccountList),
  write(ZM_WS_METHODS.codexAccountSwitch, CodexAccountInput),
  Rpc.make(ZM_WS_METHODS.codexAccountAdd, {
    payload: Schema.Struct({}),
    success: CodexAccountLogin,
    error: ZmError,
  }),
  write(ZM_WS_METHODS.codexAccountRemove, CodexAccountInput),
  read(ZM_WS_METHODS.automations, ZmAutomationList),
  Rpc.make(ZM_WS_METHODS.automationRuns, {
    payload: ZmAutomationRunsInput,
    success: ZmAutomationRuns,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.automationFile, {
    payload: ZmAutomationFileInput,
    success: ZmAutomationFile,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.automationFilePut, {
    payload: ZmAutomationFilePutInput,
    success: ZmAutomationFile,
    error: ZmError,
  }),
  write(ZM_WS_METHODS.automationDescribe, ZmAutomationDescribeInput),
  Rpc.make(ZM_WS_METHODS.automationPublishPlan, {
    payload: ZmAutomationPublishPlanInput,
    success: ZmAutomationPublishPlan,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.automationTeamSet, {
    payload: ZmAutomationTeamSetInput,
    success: ZmAutomationTeamSetResult,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.automationProjectsSet, {
    payload: ZmAutomationProjectsSetInput,
    success: ZmAutomationProjectsSetResult,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.automationStoreSet, {
    payload: ZmAutomationStoreSetInput,
    success: ZmAutomationStoreSetResult,
    error: ZmError,
  }),
  read(ZM_WS_METHODS.automationRecords, ZmAutomationRecordState),
  read(ZM_WS_METHODS.automationTeam, ZmTeamAutomations),
  Rpc.make(ZM_WS_METHODS.automationDesk, { payload: ZmDeskInput, success: ZmDesk, error: ZmError }),
  Rpc.make(ZM_WS_METHODS.automationSecretSet, {
    payload: ZmAutomationSecretSetInput,
    success: ZmAutomationSecretSetResult,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.automationRecordVersions, {
    payload: ZmAutomationRecordVersionsInput,
    success: ZmAutomationRecordVersions,
    error: ZmError,
  }),
  write(ZM_WS_METHODS.automationRecordResolve, ZmAutomationRecordResolveInput),
  Rpc.make(ZM_WS_METHODS.cloudRuns, {
    payload: ZmCloudRunsInput,
    success: ZmCloudRunList,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.cloudRunStatus, {
    payload: ZmCloudRunStatusInput,
    success: ZmCloudRun,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.cloudRunLaunch, {
    payload: ZmCloudRunLaunchInput,
    success: ZmCloudRunLaunched,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.cloudRunSend, {
    payload: ZmCloudRunSendInput,
    success: ZmCloudRunSent,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.cloudRunDiff, {
    payload: ZmCloudRunDiffInput,
    success: ZmCloudRunDiff,
    error: ZmError,
  }),
  read(ZM_WS_METHODS.cloudEnvironments, ZmCloudEnvironmentList),
  read(ZM_WS_METHODS.cloudReach, ZmCloudReach),
  write(ZM_WS_METHODS.cloudEnvironmentAdd, ZmCloudEnvironment),
  Rpc.make(ZM_WS_METHODS.cloudEnvironmentCapture, {
    payload: ZmCloudEnvironmentCaptureInput,
    success: ZmCloudEnvironmentCaptured,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.cloudEnvironmentDiscover, {
    payload: ZmCloudEnvironmentCaptureInput,
    success: ZmCloudEnvironmentDiscovered,
    error: ZmError,
  }),
  write(ZM_WS_METHODS.cloudEnvironmentRelabel, ZmCloudEnvironmentRelabelInput),
  write(ZM_WS_METHODS.cloudEnvironmentRemove, ZmCloudEnvironmentRemoveInput),
  Rpc.make(ZM_WS_METHODS.usageBreakdown, {
    payload: ZmUsageInput,
    success: ZmUsageBreakdown,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.compactionStatus, {
    payload: ZmCompactionStatusInput,
    success: ZmCompactionStatus,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.threadTokens, {
    payload: ZmThreadTokensInput,
    success: ZmThreadTokensList,
    error: ZmError,
  }),
  write(ZM_WS_METHODS.sessionStop, ZmSessionStopInput),
  write(ZM_WS_METHODS.sessionSend, ZmSessionSendInput),
  Rpc.make(ZM_WS_METHODS.sessionOpenThread, {
    payload: ZmSessionOpenThreadInput,
    success: ZmSessionThread,
    error: ZmError,
  }),
  write(ZM_WS_METHODS.askWithdraw, ZmAskWithdrawInput),
  read(ZM_WS_METHODS.mainCi, ZmMainCi),
  Rpc.make(ZM_WS_METHODS.rank, { payload: ZmRankInput, success: ZmRank, error: ZmError }),
  Rpc.make(ZM_WS_METHODS.owed, {
    payload: ZmOwedInput,
    success: Schema.NullOr(ZmOwed),
    error: ZmError,
  }),
  read(ZM_WS_METHODS.secretRequests, ZmSecretRequestList),
  Rpc.make(ZM_WS_METHODS.secretKey, {
    payload: ZmSecretKeyInput,
    success: ZmSecretKeyList,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.secretSend, {
    payload: ZmSecretSendInput,
    success: ZmSecretSendResult,
    error: ZmError,
  }),
  read(ZM_WS_METHODS.connections, ZmConnections),
  Rpc.make(ZM_WS_METHODS.environmentEnsure, {
    payload: ZmEnvironmentEnsureInput,
    success: ZmEnvironment,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.laneSuggest, {
    payload: ZmLaneSuggestInput,
    success: ZmLaneAsked,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.laneStart, {
    payload: ZmLaneStartInput,
    success: ZmLaneStarted,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.askHandStart, {
    payload: ZmAskHandStartInput,
    success: ZmAskHandStart,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.askHandThreads, {
    payload: ZmAskHandThreadsInput,
    success: ZmAskHandThreads,
    error: ZmError,
  }),
  read(ZM_WS_METHODS.hostDoctor, ZmHostReport),
  Rpc.make(ZM_WS_METHODS.hostShare, {
    payload: ZmHostShareInput,
    success: ZmHostShareResult,
    error: ZmError,
  }),
  read(ZM_WS_METHODS.access, ZmAccess),
  write(ZM_WS_METHODS.accessRevoke, ZmAccessRevokeInput),
  Rpc.make(ZM_WS_METHODS.approverPairMe, {
    payload: ZmPairMeInput,
    success: ZmPairMe,
    error: ZmError,
  }),
  read(ZM_WS_METHODS.keyGroups, ZmKeyGroupList),
  Rpc.make(ZM_WS_METHODS.keyGroupAdd, {
    payload: ZmKeyGroupAddInput,
    success: ZmKeyView,
    error: ZmError,
  }),
  write(ZM_WS_METHODS.keyGroupRemove, ZmKeyGroupKeyInput),
  write(ZM_WS_METHODS.keyGroupSetEnabled, ZmKeyGroupSetEnabledInput),
  write(ZM_WS_METHODS.keyGroupReorder, ZmKeyGroupReorderInput),
  write(ZM_WS_METHODS.keyGroupSetOneShot, ZmKeyGroupSetOneShotInput),
  Rpc.make(ZM_WS_METHODS.keyGroupImport, {
    payload: ZmKeyGroupGroupInput,
    success: ZmKeyGroupImportResult,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.keyGroupClientKey, {
    payload: ZmKeyGroupGroupInput,
    success: ZmKeyGroupClientKey,
    error: ZmError,
  }),
  read(ZM_WS_METHODS.doorStatus, ZmDoorStatus),
  write(ZM_WS_METHODS.doorSetOn, ZmDoorSetOnInput),
  write(ZM_WS_METHODS.doorRotate, ZmDoorTaskInput),
  Rpc.make(ZM_WS_METHODS.keptWorktrees, {
    payload: ZmKeptWorktreesInput,
    success: ZmKeptWorktrees,
    error: ZmError,
  }),
  Rpc.make(ZM_WS_METHODS.doorDeliveries, {
    payload: ZmDoorDeliveriesInput,
    success: ZmDoorDeliveries,
    error: ZmError,
  }),
] as const;

// Literal copies of T3's scope names keep this package free of @t3tools/contracts,
// which imports it. The server's `satisfies` over every RPC catches a renamed scope.
const ORCHESTRATION_READ = "orchestration:read" as const;
const ORCHESTRATION_OPERATE = "orchestration:operate" as const;
const ACCESS_READ = "access:read" as const;
const ACCESS_WRITE = "access:write" as const;

/** Spread into the server's RPC metrics aggregates. */
export const ZM_RPC_AGGREGATES = {
  [ZM_WS_METHODS.sessions]: "zm",
  [ZM_WS_METHODS.projects]: "zm",
  [ZM_WS_METHODS.inbox]: "zm",
  [ZM_WS_METHODS.decisions]: "zm",
  [ZM_WS_METHODS.inflight]: "zm",
  [ZM_WS_METHODS.issues]: "zm",
  [ZM_WS_METHODS.issue]: "zm",
  [ZM_WS_METHODS.workRead]: "zm",
  [ZM_WS_METHODS.issueAttachmentUrls]: "zm",
  [ZM_WS_METHODS.issueThemes]: "zm",
  [ZM_WS_METHODS.issueEdit]: "zm",
  [ZM_WS_METHODS.mail]: "zm",
  [ZM_WS_METHODS.thread]: "zm",
  [ZM_WS_METHODS.machines]: "zm",
  [ZM_WS_METHODS.boxes]: "zm",
  [ZM_WS_METHODS.mailReply]: "zm",
  [ZM_WS_METHODS.teamPost]: "zm",
  [ZM_WS_METHODS.mailAck]: "zm",
  [ZM_WS_METHODS.mailGotIt]: "zm",
  [ZM_WS_METHODS.mailMarkRead]: "zm",
  [ZM_WS_METHODS.workComment]: "zm",
  [ZM_WS_METHODS.approver]: "zm",
  [ZM_WS_METHODS.approverForget]: "zm",
  [ZM_WS_METHODS.decide]: "zm",
  [ZM_WS_METHODS.agentDecisions]: "zm",
  [ZM_WS_METHODS.owner]: "zm",
  [ZM_WS_METHODS.choose]: "zm",
  [ZM_WS_METHODS.undoDefault]: "zm",
  [ZM_WS_METHODS.askOutcome]: "zm",
  [ZM_WS_METHODS.githubStart]: "zm",
  [ZM_WS_METHODS.githubWait]: "zm",
  [ZM_WS_METHODS.pushRegister]: "zm",
  [ZM_WS_METHODS.agents]: "zm",
  [ZM_WS_METHODS.issueBoard]: "zm",
  [ZM_WS_METHODS.workRollup]: "zm",
  [ZM_WS_METHODS.cswapAccounts]: "zm",
  [ZM_WS_METHODS.cswapSwitch]: "zm",
  [ZM_WS_METHODS.cswapAutoSwitchSet]: "zm",
  [ZM_WS_METHODS.cswapRotationSet]: "zm",
  [ZM_WS_METHODS.codexAccounts]: "zm",
  [ZM_WS_METHODS.codexAccountSwitch]: "zm",
  [ZM_WS_METHODS.codexAccountAdd]: "zm",
  [ZM_WS_METHODS.codexAccountRemove]: "zm",
  [ZM_WS_METHODS.automations]: "zm",
  [ZM_WS_METHODS.automationRuns]: "zm",
  [ZM_WS_METHODS.automationFile]: "zm",
  [ZM_WS_METHODS.automationFilePut]: "zm",
  [ZM_WS_METHODS.automationDescribe]: "zm",
  [ZM_WS_METHODS.automationPublishPlan]: "zm",
  [ZM_WS_METHODS.automationTeamSet]: "zm",
  [ZM_WS_METHODS.automationProjectsSet]: "zm",
  [ZM_WS_METHODS.automationStoreSet]: "zm",
  [ZM_WS_METHODS.automationRecords]: "zm",
  [ZM_WS_METHODS.automationTeam]: "zm",
  [ZM_WS_METHODS.automationDesk]: "zm",
  [ZM_WS_METHODS.automationSecretSet]: "zm",
  [ZM_WS_METHODS.automationRecordVersions]: "zm",
  [ZM_WS_METHODS.automationRecordResolve]: "zm",
  [ZM_WS_METHODS.cloudRuns]: "zm",
  [ZM_WS_METHODS.cloudRunStatus]: "zm",
  [ZM_WS_METHODS.cloudRunLaunch]: "zm",
  [ZM_WS_METHODS.cloudRunSend]: "zm",
  [ZM_WS_METHODS.cloudRunDiff]: "zm",
  [ZM_WS_METHODS.cloudEnvironments]: "zm",
  [ZM_WS_METHODS.cloudReach]: "zm",
  [ZM_WS_METHODS.cloudEnvironmentAdd]: "zm",
  [ZM_WS_METHODS.cloudEnvironmentCapture]: "zm",
  [ZM_WS_METHODS.cloudEnvironmentDiscover]: "zm",
  [ZM_WS_METHODS.cloudEnvironmentRelabel]: "zm",
  [ZM_WS_METHODS.cloudEnvironmentRemove]: "zm",
  [ZM_WS_METHODS.usageBreakdown]: "zm",
  [ZM_WS_METHODS.compactionStatus]: "zm",
  [ZM_WS_METHODS.threadTokens]: "zm",
  [ZM_WS_METHODS.sessionStop]: "zm",
  [ZM_WS_METHODS.sessionSend]: "zm",
  [ZM_WS_METHODS.sessionOpenThread]: "zm",
  [ZM_WS_METHODS.askWithdraw]: "zm",
  [ZM_WS_METHODS.mainCi]: "zm",
  [ZM_WS_METHODS.rank]: "zm",
  [ZM_WS_METHODS.owed]: "zm",
  [ZM_WS_METHODS.secretRequests]: "zm",
  [ZM_WS_METHODS.secretKey]: "zm",
  [ZM_WS_METHODS.secretSend]: "zm",
  [ZM_WS_METHODS.connections]: "zm",
  [ZM_WS_METHODS.environmentEnsure]: "zm",
  [ZM_WS_METHODS.laneSuggest]: "zm",
  [ZM_WS_METHODS.laneStart]: "zm",
  [ZM_WS_METHODS.askHandStart]: "zm",
  [ZM_WS_METHODS.askHandThreads]: "zm",
  [ZM_WS_METHODS.hostDoctor]: "zm",
  [ZM_WS_METHODS.hostShare]: "zm",
  [ZM_WS_METHODS.access]: "zm",
  [ZM_WS_METHODS.accessRevoke]: "zm",
  [ZM_WS_METHODS.approverPairMe]: "zm",
  [ZM_WS_METHODS.keyGroups]: "zm",
  [ZM_WS_METHODS.keyGroupAdd]: "zm",
  [ZM_WS_METHODS.keyGroupRemove]: "zm",
  [ZM_WS_METHODS.keyGroupSetEnabled]: "zm",
  [ZM_WS_METHODS.keyGroupReorder]: "zm",
  [ZM_WS_METHODS.keyGroupImport]: "zm",
  [ZM_WS_METHODS.keyGroupClientKey]: "zm",
  [ZM_WS_METHODS.keyGroupSetOneShot]: "zm",
  [ZM_WS_METHODS.doorStatus]: "zm",
  [ZM_WS_METHODS.doorSetOn]: "zm",
  [ZM_WS_METHODS.doorRotate]: "zm",
  [ZM_WS_METHODS.doorDeliveries]: "zm",
  [ZM_WS_METHODS.keptWorktrees]: "zm",
} as const;

/** Spread into the server's RPC_REQUIRED_SCOPES. Reads only, so client queries may use them. */
export const ZM_RPC_SCOPES = {
  [ZM_WS_METHODS.sessions]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.projects]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.inbox]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.decisions]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.inflight]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.issues]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.issue]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.workRead]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.issueAttachmentUrls]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.issueThemes]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.mail]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.thread]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.machines]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.boxes]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.approver]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.askHandThreads]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.agentDecisions]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.owner]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.agents]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.issueBoard]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.workRollup]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.cswapAccounts]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.codexAccounts]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.automations]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.automationRuns]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.automationFile]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.automationRecords]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.automationRecordVersions]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.automationTeam]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.automationPublishPlan]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.automationDesk]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.cloudRuns]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.cloudRunStatus]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.cloudRunDiff]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.cloudEnvironments]: ORCHESTRATION_READ,
  // Unlike Discover (operate), a read never forces a listing: the server's cache paces them.
  [ZM_WS_METHODS.cloudReach]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.usageBreakdown]: ORCHESTRATION_READ,
  // Like reading the server settings it comes from.
  [ZM_WS_METHODS.compactionStatus]: ORCHESTRATION_READ,
  // Counts from the same turns the thread view shows anyone who can read it.
  [ZM_WS_METHODS.threadTokens]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.mainCi]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.rank]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.owed]: ORCHESTRATION_READ,
  // Counts files in worktrees of threads the caller can already read; never a path or a name.
  [ZM_WS_METHODS.keptWorktrees]: ORCHESTRATION_READ,
  // What a thread already shows anyone who can read it: label and reason, never a value.
  [ZM_WS_METHODS.secretRequests]: ORCHESTRATION_READ,
  // Public keys and this machine's trust in them, as `zm secret keys` shows anyone here.
  [ZM_WS_METHODS.secretKey]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.connections]: ORCHESTRATION_READ,
  [ZM_WS_METHODS.hostDoctor]: ORCHESTRATION_READ,
  // Like Authorized clients: listing who can reach the machine is access:read.
  [ZM_WS_METHODS.access]: ACCESS_READ,
  // Masked keys only, like listing Authorized clients.
  [ZM_WS_METHODS.keyGroups]: ACCESS_READ,
} as const;

/**
 * Spread into CLIENT_GUARDED_RPC_SCOPES (which the server's map includes): writes act as this
 * machine's zm identity, so they need operate scope and the UI hides them without it. Pairing
 * manages a credential, like Authorized clients, and so does linking this Mac's identity to
 * GitHub. None of these are MCP tools: agents never decide.
 */
export const ZM_CLIENT_GUARDED_RPC_SCOPES = {
  [ZM_WS_METHODS.mailReply]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.teamPost]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.mailAck]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.mailGotIt]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.mailMarkRead]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.workComment]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.issueEdit]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.decide]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.choose]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.undoDefault]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.askOutcome]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.githubStart]: ACCESS_WRITE,
  [ZM_WS_METHODS.githubWait]: ACCESS_WRITE,
  // A registered phone is told about every new ask, so registering needs the right to decide.
  [ZM_WS_METHODS.pushRegister]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.approverForget]: ACCESS_WRITE,
  // Reserves an approver for the person's phone at a project's authority.
  [ZM_WS_METHODS.approverPairMe]: ACCESS_WRITE,
  // Changes which Claude login every new session on the machine uses.
  [ZM_WS_METHODS.cswapSwitch]: ORCHESTRATION_OPERATE,
  // Whether claude-swap may change that login on its own, and which logins it may pick.
  [ZM_WS_METHODS.cswapAutoSwitchSet]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.cswapRotationSet]: ORCHESTRATION_OPERATE,
  // Changes which ChatGPT login new Codex sessions Z3 starts use.
  [ZM_WS_METHODS.codexAccountSwitch]: ORCHESTRATION_OPERATE,
  // Signing a login in or deleting one manages a credential.
  [ZM_WS_METHODS.codexAccountAdd]: ACCESS_WRITE,
  [ZM_WS_METHODS.codexAccountRemove]: ACCESS_WRITE,
  // Same scope as upstream's scheduledTasksUpsert: the file is another way to save a task.
  [ZM_WS_METHODS.automationFilePut]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.automationDescribe]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.automationTeamSet]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.automationProjectsSet]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.automationStoreSet]: ORCHESTRATION_OPERATE,
  // Applies a record with a webhook signing secret typed on this machine, as the file save does.
  [ZM_WS_METHODS.automationSecretSet]: ORCHESTRATION_OPERATE,
  // Hands a value typed here to another machine, sealed, as this machine's zm: a decision card's send.
  [ZM_WS_METHODS.secretSend]: ORCHESTRATION_OPERATE,
  // A conflict's answer or an unlinked task sent to zm: a definition write, as the file save is.
  [ZM_WS_METHODS.automationRecordResolve]: ORCHESTRATION_OPERATE,
  // Starts an agent in a cloud sandbox from a project's checkout, as a scheduled task can.
  [ZM_WS_METHODS.cloudRunLaunch]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.cloudRunSend]: ORCHESTRATION_OPERATE,
  // Where automation files and agents may send cloud runs.
  [ZM_WS_METHODS.cloudEnvironmentAdd]: ORCHESTRATION_OPERATE,
  // Reads one key from a Claude login's own settings file, chosen by the server, never a path.
  [ZM_WS_METHODS.cloudEnvironmentCapture]: ORCHESTRATION_OPERATE,
  // Starts claude in a terminal as a login, opens its /remote-env picker, reads it and cancels.
  [ZM_WS_METHODS.cloudEnvironmentDiscover]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.cloudEnvironmentRelabel]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.cloudEnvironmentRemove]: ORCHESTRATION_OPERATE,
  // zm stops the session (TERM, then HUP); nothing here signals a process itself.
  [ZM_WS_METHODS.sessionStop]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.sessionSend]: ORCHESTRATION_OPERATE,
  // Starts a thread whose messages become the session's turns.
  [ZM_WS_METHODS.sessionOpenThread]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.askWithdraw]: ORCHESTRATION_OPERATE,
  // Grants another environment's access, as a pairing link does; scopes stay within the caller's.
  [ZM_WS_METHODS.environmentEnsure]: ACCESS_WRITE,
  // A suggestion is a paid model call that makes zm asks; starting one decides its ask (as
  // `choose` does) and files and dispatches work.
  [ZM_WS_METHODS.laneSuggest]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.laneStart]: ORCHESTRATION_OPERATE,
  // Starts a full-access agent thread on this machine, only for a hand ask this Z3's key approved.
  [ZM_WS_METHODS.askHandStart]: ORCHESTRATION_OPERATE,
  // Pulls images and binds this machine as a box other people's agents run on (the preview
  // only plans, but it is one method): the owner's decision, like pairing, not an operator's.
  [ZM_WS_METHODS.hostShare]: ACCESS_WRITE,
  [ZM_WS_METHODS.accessRevoke]: ACCESS_WRITE,
  // Provider API keys are credentials: adding, removing, ordering, importing and revealing a
  // group's client key all need access:write. Import reads one fixed file, never a client path.
  [ZM_WS_METHODS.keyGroupAdd]: ACCESS_WRITE,
  [ZM_WS_METHODS.keyGroupRemove]: ACCESS_WRITE,
  [ZM_WS_METHODS.keyGroupSetEnabled]: ACCESS_WRITE,
  [ZM_WS_METHODS.keyGroupReorder]: ACCESS_WRITE,
  [ZM_WS_METHODS.keyGroupImport]: ACCESS_WRITE,
  [ZM_WS_METHODS.keyGroupClientKey]: ACCESS_WRITE,
  // Decides whether Z3's own paid one-shot calls spend the pool's keys.
  [ZM_WS_METHODS.keyGroupSetOneShot]: ACCESS_WRITE,
  // Door URLs start agents like webhook URLs, which only operate scope sees: reads included.
  [ZM_WS_METHODS.doorStatus]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.doorSetOn]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.doorRotate]: ORCHESTRATION_OPERATE,
  [ZM_WS_METHODS.doorDeliveries]: ORCHESTRATION_OPERATE,
} as const;

type ZmMethod = (typeof ZM_WS_METHODS)[keyof typeof ZM_WS_METHODS];
type ZmScope =
  | typeof ORCHESTRATION_READ
  | typeof ORCHESTRATION_OPERATE
  | typeof ACCESS_READ
  | typeof ACCESS_WRITE;

/**
 * The zm access gate (zm-eakh.5.1): the brick calls zm as its owner, so T3 scopes decide.
 * A new zm RPC fails typecheck here until it has exactly one scope.
 */
export const ZM_RPC_GATES = {
  ...ZM_RPC_SCOPES,
  ...ZM_CLIENT_GUARDED_RPC_SCOPES,
} as const satisfies Record<ZmMethod, ZmScope>;

/** Whether a T3 session holding `scopes` may call zm RPC `method` (unknown methods: never). */
export const zmGateAllows = (scopes: ReadonlyArray<string>, method: string): boolean => {
  const scope = (ZM_RPC_GATES as Readonly<Record<string, ZmScope>>)[method];
  return scope !== undefined && scopes.includes(scope);
};
