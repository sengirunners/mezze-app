import { assert, describe, it } from "@effect/vitest";

import {
  t3AcpPromptWithInstructions,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
} from "../orchestrationInstructions.ts";
import { ZM_OWNER_QUESTION_RULE } from "./orchestrationSections.ts";

describe("Z3 owner-question rule", () => {
  it("reaches every way an adapter takes T3's instructions", () => {
    assert.include(ZM_OWNER_QUESTION_RULE, "`decision_ask`");
    // Claude, OpenCode, Cursor and Pi take it as system text; Codex per section (its own test).
    assert.include(t3OrchestrationSystemPrompt(true, false, false), ZM_OWNER_QUESTION_RULE);
    // Providers whose instructions ride on the first prompt.
    assert.include(
      t3OrchestrationPrompt({
        prompt: "Fix the bug.",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
        browserInstructionsDelivered: false,
      }),
      ZM_OWNER_QUESTION_RULE,
    );
    // Grok, Kiro, Antigravity and other ACP agents.
    assert.include(
      t3AcpPromptWithInstructions({
        prompt: "Fix the bug.",
        state: {
          interactionMode: "default",
          hasT3Mcp: true,
          hasDeviceTools: false,
          hasBrowserTools: false,
        },
      }),
      ZM_OWNER_QUESTION_RULE,
    );
  });
});
