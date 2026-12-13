import { OrchestratorMcpFailure, type OrchestrationV2AppThread } from "@t3tools/contracts";

/**
 * `request_secret` in a task delegated from a linked environment (zm-ds9n). Its person watches the
 * delegating thread there, where a card opened here never shows, so the card could only time out
 * while the task stalls. Refuse before opening one, saying what to do instead. A value the user
 * pasted needs no card and is not refused.
 */
export const delegatedSecretRequestRefusal = (
  thread: Pick<OrchestrationV2AppThread, "delegatedFrom">,
): OrchestratorMcpFailure | undefined =>
  // MCP-launched threads may store `delegatedFrom: null`.
  thread.delegatedFrom == null
    ? undefined
    : new OrchestratorMcpFailure({
        code: "capability_denied",
        message: `No one sees a secret card opened here: this thread is a task delegated from "${thread.delegatedFrom.title}" in another environment. Do not ask again or wait. End the task with a result that names the secret and the step that needs it, so the delegating thread can ask its user.`,
      });
