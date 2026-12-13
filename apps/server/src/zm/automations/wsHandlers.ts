import type {
  ZmAutomationFileInput,
  ZmAutomationDescribeInput,
  ZmAutomationFilePutInput,
  ZmAutomationProjectsSetInput,
  ZmAutomationPublishPlanInput,
  ZmAutomationRunsInput,
  ZmAutomationStoreSetInput,
  ZmAutomationTeamSetInput,
} from "@t3tools/zm-client/automations";
import type { ZmDeskInput } from "@t3tools/zm-client/deskPage";
import {
  ZM_WS_METHODS,
  type ZmAutomationRecordResolveInput,
  type ZmAutomationRecordVersionsInput,
  type ZmAutomationSecretSetInput,
} from "@t3tools/zm-client/rpc";
import { ZmError } from "@t3tools/zm-client/schema";
import * as Effect from "effect/Effect";

import { makeZmCloudRunWsHandlers } from "../cloudRuns/wsHandlers.ts";
import * as Automations from "./Automations.ts";
import { readDesk } from "./desk.ts";
import { setStoreMode } from "./storeSet.ts";
import { readTeamAutomations } from "./team.ts";
import {
  recordState,
  recordVersions,
  resolveRecord,
  setRecordSecret,
} from "./ZmStoreScheduledTasks.ts";

const toZmError = (cause: unknown) =>
  new ZmError({
    reason: "command_failed",
    message:
      typeof cause === "object" && cause !== null && "message" in cause
        ? String(cause.message)
        : String(cause),
  });

/** The `zm.automation*` and `zm.cloud*` RPCs, which the server answers itself (spread beside makeZmWsHandlers). */
export const makeZmAutomationWsHandlers = Effect.fn("zm.automations.makeWsHandlers")(function* () {
  const automations = yield* Automations.make;
  return {
    [ZM_WS_METHODS.automations]: (_input: {}) =>
      automations.list().pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.automationRuns]: (input: ZmAutomationRunsInput) =>
      automations.runs(input.taskId, input.limit ?? 50).pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.automationFile]: (input: ZmAutomationFileInput) =>
      automations.getFile(input.taskId).pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.automationFilePut]: (input: ZmAutomationFilePutInput) =>
      automations.putFile(input).pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.automationDescribe]: (input: ZmAutomationDescribeInput) =>
      automations.describe(input.taskId, input.description).pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.automationPublishPlan]: (input: ZmAutomationPublishPlanInput) =>
      automations.plan(input.taskIds).pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.automationTeamSet]: (input: ZmAutomationTeamSetInput) =>
      automations.setTeam(input.taskIds, input.team, input.share).pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.automationProjectsSet]: (input: ZmAutomationProjectsSetInput) =>
      automations.setProjects(input).pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.automationStoreSet]: (input: ZmAutomationStoreSetInput) =>
      setStoreMode(input.mode).pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.automationRecords]: (_input: {}) =>
      recordState().pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.automationTeam]: (_input: {}) =>
      readTeamAutomations().pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.automationDesk]: (input: ZmDeskInput) =>
      readDesk(input).pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.automationSecretSet]: (input: ZmAutomationSecretSetInput) =>
      setRecordSecret(input).pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.automationRecordVersions]: (input: ZmAutomationRecordVersionsInput) =>
      recordVersions(input).pipe(Effect.mapError(toZmError)),
    [ZM_WS_METHODS.automationRecordResolve]: (input: ZmAutomationRecordResolveInput) =>
      resolveRecord(input).pipe(Effect.mapError(toZmError)),
    ...(yield* makeZmCloudRunWsHandlers()),
  };
});
