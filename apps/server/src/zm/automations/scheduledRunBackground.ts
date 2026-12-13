/**
 * Claude Code prompts the agent again when a background command, agent or Monitor it started
 * ends, even after the turn did. Nobody watches a scheduled run's second turn, so the Claude
 * process that runs one starts no background work (ClaudeAdapterV2's seams, ZM-SEAMS.md).
 */
import type { ProviderAdapterV2TurnMessage } from "@t3tools/provider-core/server/ProviderAdapter";

/**
 * A scheduled run's turn, or an agent-sent one (a delegated task's result, another thread's
 * message) on the process a run opened. A person's message gets background tasks back.
 */
export const zmTurnWantsNoBackgroundTasks = (
  message: Pick<ProviderAdapterV2TurnMessage, "scheduledTaskId" | "createdBy">,
  liveProcessHasNone: boolean | undefined,
): boolean =>
  message.scheduledTaskId !== undefined ||
  (liveProcessHasNone === true && message.createdBy !== "user");

export const zmQueryWithoutBackgroundTasks = <
  Options extends {
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly disallowedTools?: ReadonlyArray<string>;
  },
>(
  withoutBackgroundTasks: boolean,
  options: Options,
): Options =>
  withoutBackgroundTasks
    ? {
        ...options,
        env: { ...options.env, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" },
        // The environment switch leaves Monitor on, and its events wake the agent the same way.
        disallowedTools: [...(options.disallowedTools ?? []), "Monitor"],
      }
    : options;
