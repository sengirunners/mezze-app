import { ZM_ORCHESTRATION_SECTIONS } from "@t3tools/provider-core/server/orchestrationInstructions";
import { THEME_TOKEN_NAMES } from "@t3tools/shared/themePalettes";

import { HANDOFF_TOOL_NOTE } from "./handoff/threadHandoff.ts";

const sectionBytes = ZM_ORCHESTRATION_SECTIONS.map((section) => Buffer.byteLength(section, "utf8"));
const total = sectionBytes.reduce((sum, bytes) => sum + bytes, 0);

// Upstream's `t3_theme_set` takes its theme file, which carries Z3's `tokens` (ZM-SEAMS.md).
const themeTokensToolBytes = Buffer.byteLength(
  `,"tokens":${JSON.stringify({
    type: "object",
    properties: Object.fromEntries(THEME_TOKEN_NAMES.map((name) => [name, { type: "string" }])),
  })}`,
  "utf8",
);

// Upstream's `t3_thread_transfer` carries Z3's hand-off note and `seedText` (docs/zm/thread-handoff.md).
const handoffToolBytes =
  Buffer.byteLength(JSON.stringify(HANDOFF_TOOL_NOTE), "utf8") -
  2 +
  Buffer.byteLength(`,"seedText":{"type":"string"}`, "utf8");

/**
 * Upstream's budget plus Z3's orchestration sections, theme tokens and hand-off, so the committed upstream
 * file stays upstream's. Claude joins sections with a blank line; Codex sends each as its own entry.
 */
export const withZmContext = <
  Budget extends {
    readonly claudeSystemAppendBytes: number;
    readonly codexAdditionalContextBytes: number;
    readonly mcpToolListJsonBytes: number;
  },
>(
  budget: Budget,
): Budget => ({
  ...budget,
  claudeSystemAppendBytes: budget.claudeSystemAppendBytes + total + 2 * sectionBytes.length,
  codexAdditionalContextBytes: budget.codexAdditionalContextBytes + total,
  mcpToolListJsonBytes: budget.mcpToolListJsonBytes + themeTokensToolBytes + handoffToolBytes,
});
