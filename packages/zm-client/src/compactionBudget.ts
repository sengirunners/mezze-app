/**
 * Z3's compaction budget (docs/zm/compaction-budget.md): a long Claude session compacts once
 * its context nears this many tokens, unless the person set a window of their own. It rides on
 * upstream's per-instance "Auto-compact after" value, which Z3 lets say `off` as well.
 */
import * as Schema from "effect/Schema";

export const ZM_COMPACTION_BUDGET_TOKENS = 300_000;

/** Whatever upstream's "Auto-compact after" accepts (100,000 to 1,000,000, or empty), plus `off`. */
export const zmAutoCompactWindowPattern = (upstream: RegExp): RegExp =>
  new RegExp(`^(?:off|${upstream.source.replace(/^\^/, "").replace(/\$$/, "")})$`);

export const ZM_AUTO_COMPACT_WINDOW_DESCRIPTION =
  "Compact after 100,000 to 1,000,000 tokens. Empty uses Mezze's budget of 300,000 unless your own environment or Claude settings set a window; off leaves it to Claude.";

/** What the instance's stored value asks for. */
export type ZmCompactionSetting =
  | { readonly kind: "budget"; readonly tokens: number }
  | { readonly kind: "set"; readonly tokens: number }
  | { readonly kind: "off" };

/** Reads a value the settings schema already validated against the pattern above. */
export function zmCompactionSetting(stored: string): ZmCompactionSetting {
  if (stored === "") return { kind: "budget", tokens: ZM_COMPACTION_BUDGET_TOKENS };
  if (stored === "off") return { kind: "off" };
  return { kind: "set", tokens: Number(stored) };
}

/** Where a window of the person's own, outside Z3's field, is set for every project on an instance. */
const ZmOwnCompactionSource = Schema.Literals([
  "serverEnvironment",
  "instanceEnvironment",
  "claudeSettings",
  "launchArgs",
  "disabled",
]);

export const ZmOwnCompactionWindow = Schema.Struct({
  source: ZmOwnCompactionSource,
  /** The window in tokens, when the value is a plain count. */
  tokens: Schema.optionalKey(Schema.Number),
  /** The file, flag or variable it is in. */
  where: Schema.optionalKey(Schema.String),
  /** Set only for these models (`/autocompact` saves one per model); others get the budget. */
  models: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type ZmOwnCompactionWindow = typeof ZmOwnCompactionWindow.Type;

/** `null`: nothing of the person's own, so an empty field means Z3's budget. */
export const ZmCompactionStatus = Schema.NullOr(ZmOwnCompactionWindow);
export type ZmCompactionStatus = typeof ZmCompactionStatus.Type;

export const ZmCompactionStatusInput = Schema.Struct({ instanceId: Schema.String });
export type ZmCompactionStatusInput = typeof ZmCompactionStatusInput.Type;

/** One decision per provider driver (AGENTS.md "Hit every surface"); Claude's is the budget itself. */
export type ZmCompactionSupport =
  | { readonly supported: true }
  | { readonly supported: false; readonly reason: string };

const noSizeControl = (provider: string): ZmCompactionSupport => ({
  supported: false,
  reason: `${provider} has no documented control for the context size at which it compacts.`,
});

export const ZM_COMPACTION_SUPPORT: Readonly<Record<string, ZmCompactionSupport>> = {
  claudeAgent: { supported: true },
  codex: {
    supported: false,
    reason:
      "Codex's model_auto_compact_token_limit is a fixed token count it does not cap at the model's context window, so 300,000 would make a model with a smaller window compact later, not sooner. Set it in your Codex config to choose your own.",
  },
  cursor: noSizeControl("Grok Build"),
  grok: noSizeControl("Grok Build (legacy ACP)"),
  fx: noSizeControl("fx"),
  opencode: {
    supported: false,
    reason: "OpenCode's compaction setting turns automatic compaction on or off; it has no size.",
  },
  antigravity: noSizeControl("Antigravity"),
  kiro: noSizeControl("Kiro"),
  pi: {
    supported: false,
    reason:
      "Pi compacts by the reserve in its own settings file and takes no per-session control for the size.",
  },
  muse: noSizeControl("Muse Code"),
  acpRegistry: {
    supported: false,
    reason:
      "Registry agents are separate programs with their own controls. A Claude-based agent reads CLAUDE_CODE_AUTO_COMPACT_WINDOW from this instance's environment variables.",
  },
  zm: {
    supported: false,
    reason:
      "The zm daemon starts the agent with its own environment; a zm session's request carries none Mezze could set.",
  },
};
