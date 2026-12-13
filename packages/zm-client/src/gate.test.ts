import { assert, describe, it } from "@effect/vitest";

import {
  ZM_CLIENT_GUARDED_RPC_SCOPES,
  ZM_RPC_GATES,
  ZM_RPC_SCOPES,
  ZM_WS_METHODS,
  zmGateAllows,
} from "./rpc.ts";

const READ = "orchestration:read";
const OPERATE = "orchestration:operate";
const ACCESS = "access:write";
const ACCESS_READ = "access:read";

const reads = [
  ZM_WS_METHODS.sessions,
  ZM_WS_METHODS.projects,
  ZM_WS_METHODS.inbox,
  ZM_WS_METHODS.decisions,
  ZM_WS_METHODS.inflight,
  ZM_WS_METHODS.issues,
  ZM_WS_METHODS.issue,
  ZM_WS_METHODS.workRead,
  ZM_WS_METHODS.issueAttachmentUrls,
  ZM_WS_METHODS.issueThemes,
  ZM_WS_METHODS.mail,
  ZM_WS_METHODS.thread,
  ZM_WS_METHODS.machines,
  ZM_WS_METHODS.boxes,
  ZM_WS_METHODS.approver,
  ZM_WS_METHODS.askHandThreads,
  ZM_WS_METHODS.agentDecisions,
  ZM_WS_METHODS.owner,
  ZM_WS_METHODS.agents,
  ZM_WS_METHODS.issueBoard,
  ZM_WS_METHODS.workRollup,
  ZM_WS_METHODS.cswapAccounts,
  ZM_WS_METHODS.codexAccounts,
  ZM_WS_METHODS.automations,
  ZM_WS_METHODS.automationRuns,
  ZM_WS_METHODS.automationFile,
  ZM_WS_METHODS.automationRecords,
  ZM_WS_METHODS.automationRecordVersions,
  ZM_WS_METHODS.automationTeam,
  ZM_WS_METHODS.automationPublishPlan,
  ZM_WS_METHODS.automationDesk,
  ZM_WS_METHODS.cloudRuns,
  ZM_WS_METHODS.cloudRunStatus,
  ZM_WS_METHODS.cloudRunDiff,
  ZM_WS_METHODS.cloudEnvironments,
  ZM_WS_METHODS.cloudReach,
  ZM_WS_METHODS.usageBreakdown,
  ZM_WS_METHODS.compactionStatus,
  ZM_WS_METHODS.threadTokens,
  ZM_WS_METHODS.mainCi,
  ZM_WS_METHODS.rank,
  ZM_WS_METHODS.owed,
  ZM_WS_METHODS.keptWorktrees,
  ZM_WS_METHODS.secretRequests,
  ZM_WS_METHODS.secretKey,
  ZM_WS_METHODS.connections,
  ZM_WS_METHODS.hostDoctor,
];
const writes = [
  ZM_WS_METHODS.mailReply,
  ZM_WS_METHODS.teamPost,
  ZM_WS_METHODS.mailAck,
  ZM_WS_METHODS.mailGotIt,
  ZM_WS_METHODS.mailMarkRead,
  ZM_WS_METHODS.workComment,
  ZM_WS_METHODS.issueEdit,
  ZM_WS_METHODS.decide,
  ZM_WS_METHODS.pushRegister,
  ZM_WS_METHODS.choose,
  ZM_WS_METHODS.undoDefault,
  ZM_WS_METHODS.cswapSwitch,
  ZM_WS_METHODS.cswapAutoSwitchSet,
  ZM_WS_METHODS.cswapRotationSet,
  ZM_WS_METHODS.codexAccountSwitch,
  ZM_WS_METHODS.automationFilePut,
  ZM_WS_METHODS.automationDescribe,
  ZM_WS_METHODS.automationTeamSet,
  ZM_WS_METHODS.automationProjectsSet,
  ZM_WS_METHODS.automationStoreSet,
  ZM_WS_METHODS.automationSecretSet,
  ZM_WS_METHODS.automationRecordResolve,
  ZM_WS_METHODS.cloudRunLaunch,
  ZM_WS_METHODS.cloudRunSend,
  ZM_WS_METHODS.cloudEnvironmentAdd,
  ZM_WS_METHODS.cloudEnvironmentCapture,
  ZM_WS_METHODS.cloudEnvironmentDiscover,
  ZM_WS_METHODS.cloudEnvironmentRelabel,
  ZM_WS_METHODS.cloudEnvironmentRemove,
  ZM_WS_METHODS.sessionStop,
  ZM_WS_METHODS.sessionSend,
  ZM_WS_METHODS.sessionOpenThread,
  ZM_WS_METHODS.askWithdraw,
  ZM_WS_METHODS.askOutcome,
  ZM_WS_METHODS.laneSuggest,
  ZM_WS_METHODS.laneStart,
  ZM_WS_METHODS.askHandStart,
  ZM_WS_METHODS.secretSend,
  // Door URLs start agents, so even the door's reads need operate scope.
  ZM_WS_METHODS.doorStatus,
  ZM_WS_METHODS.doorDeliveries,
  ZM_WS_METHODS.doorSetOn,
  ZM_WS_METHODS.doorRotate,
];
const credentials = [
  ZM_WS_METHODS.approverForget,
  ZM_WS_METHODS.githubStart,
  ZM_WS_METHODS.githubWait,
  ZM_WS_METHODS.environmentEnsure,
  ZM_WS_METHODS.hostShare,
  ZM_WS_METHODS.accessRevoke,
  ZM_WS_METHODS.approverPairMe,
  ZM_WS_METHODS.keyGroupAdd,
  ZM_WS_METHODS.keyGroupRemove,
  ZM_WS_METHODS.keyGroupSetEnabled,
  ZM_WS_METHODS.keyGroupReorder,
  ZM_WS_METHODS.keyGroupImport,
  ZM_WS_METHODS.keyGroupClientKey,
  ZM_WS_METHODS.keyGroupSetOneShot,
  ZM_WS_METHODS.codexAccountAdd,
  ZM_WS_METHODS.codexAccountRemove,
];
// Who can reach the machine: listed like Authorized clients, with access:read.
const accessReads = [ZM_WS_METHODS.access, ZM_WS_METHODS.keyGroups];

describe("zm access gate", () => {
  it("gives every zm RPC exactly one scope", () => {
    const all = Object.values(ZM_WS_METHODS);
    assert.deepStrictEqual(new Set(Object.keys(ZM_RPC_GATES)), new Set(all));
    for (const method of Object.keys(ZM_RPC_SCOPES)) {
      assert.notProperty(ZM_CLIENT_GUARDED_RPC_SCOPES, method, `${method} has two scopes`);
    }
    assert.deepStrictEqual(
      new Set([...reads, ...writes, ...credentials, ...accessReads]),
      new Set(all),
    );
  });

  it("lets a read-only paired client read and refuses every write", () => {
    for (const method of reads) assert.isTrue(zmGateAllows([READ], method), method);
    for (const method of [...writes, ...credentials, ...accessReads]) {
      assert.isFalse(zmGateAllows([READ], method), method);
    }
    for (const method of accessReads) assert.isTrue(zmGateAllows([ACCESS_READ], method), method);
  });

  it("lets an operate client write as this machine's zm identity, but not manage credentials", () => {
    for (const method of [...reads, ...writes]) {
      assert.isTrue(zmGateAllows([READ, OPERATE], method), method);
    }
    for (const method of credentials) assert.isFalse(zmGateAllows([READ, OPERATE], method), method);
    for (const method of credentials) assert.isTrue(zmGateAllows([ACCESS], method), method);
  });

  it("refuses a session with no scopes and any method zm does not define", () => {
    for (const method of Object.values(ZM_WS_METHODS)) assert.isFalse(zmGateAllows([], method));
    assert.isFalse(zmGateAllows([READ, OPERATE, ACCESS], "zm.taskStart"));
    assert.isFalse(zmGateAllows([READ, OPERATE, ACCESS], "constructor"));
  });
});
