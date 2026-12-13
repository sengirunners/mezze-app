import type { EnvironmentId } from "@t3tools/contracts";
import type { ZmCloudRunLaunched } from "@t3tools/zm-client/automations";

import {
  cloudLaunchFailureWords,
  cloudRunRefusal,
  type CloudRunComposerContent,
  type CloudRunLaunch,
} from "./cloudRunOn.logic";

export interface CloudRunSendInput {
  readonly prompt: string;
  readonly projectId: string;
  /** The server that runs the launch and keeps the run. */
  readonly environmentId: EnvironmentId;
  readonly environment: { readonly name: string; readonly label: string; readonly target: string };
  readonly listed: boolean;
  readonly isGitRepo: boolean;
  readonly content: CloudRunComposerContent;
}

export interface CloudRunSendEffects {
  readonly refuse: (refusal: { readonly title: string; readonly description: string }) => void;
  readonly launch: (input: {
    readonly projectId: string;
    readonly prompt: string;
    readonly environment: string;
  }) => Promise<
    | { readonly ok: true; readonly value: ZmCloudRunLaunched }
    | { readonly ok: false; readonly message: string }
  >;
  readonly clearPrompt: () => void;
  /** Puts the prompt back unless the person has typed something new meanwhile; true if it did. */
  readonly restorePrompt: (prompt: string) => boolean;
  readonly record: (launch: CloudRunLaunch) => void;
  readonly newKey: () => string;
}

/**
 * Sends the composer's text to a cloud run instead of starting a thread: refuses what the
 * brief cannot carry, clears the composer at once, and on a failed launch puts the prompt
 * back with the reason.
 */
export async function sendToCloudRun(
  input: CloudRunSendInput,
  effects: CloudRunSendEffects,
): Promise<void> {
  const refusal = cloudRunRefusal({
    content: input.content,
    isGitRepo: input.isGitRepo,
    listed: input.listed,
    target: input.environment.target,
  });
  if (refusal !== null) {
    effects.refuse(refusal);
    return;
  }
  const prompt = input.prompt.trim();
  if (prompt.length === 0) return;
  const key = effects.newKey();
  const { environmentId } = input;
  const environmentLabel = input.environment.label;
  const { target } = input.environment;
  effects.record({ key, environmentId, environmentLabel, target, phase: "starting" });
  effects.clearPrompt();
  const result = await effects.launch({
    projectId: input.projectId,
    prompt,
    environment: input.environment.name,
  });
  if (result.ok) {
    effects.record({
      key,
      environmentId,
      environmentLabel,
      target,
      phase: "started",
      runId: result.value.runId,
      sessionUrl: result.value.sessionUrl,
    });
    return;
  }
  const restored = effects.restorePrompt(input.prompt);
  effects.record({
    key,
    environmentId,
    environmentLabel,
    target,
    phase: "failed",
    reason: cloudLaunchFailureWords(result.message),
    prompt: restored ? null : input.prompt,
  });
}
