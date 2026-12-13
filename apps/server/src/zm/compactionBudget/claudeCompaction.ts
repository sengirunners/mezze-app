/**
 * Z3's compaction budget for the Claude sessions the adapter opens: threads, delegated children
 * and automation runs (docs/zm/compaction-budget.md). ClaudeAdapterV2's seams call these.
 */
import type { ClaudeSettings } from "@t3tools/contracts";
import { zmCompactionSetting } from "@t3tools/zm-client/compactionBudget";

export const CLAUDE_AUTO_COMPACT_WINDOW_ENV = "CLAUDE_CODE_AUTO_COMPACT_WINDOW";

/** `--autocompact <size>` in the instance's launch arguments is the person's window for every launch. */
export const hasAutocompactLaunchArg = (launchArgs: string): boolean =>
  /(?:^|\s)--autocompact(?:[=\s]|$)/.test(launchArgs);

/**
 * Upstream reads the value as a window or empty (Claude's own), so `off` reaches it as empty, and
 * the budget travels beside it: only for an empty value with no window in the launch arguments.
 */
export function zmClaudeCompactionOptions<
  Settings extends Pick<ClaudeSettings, "autoCompactWindow" | "launchArgs">,
>(settings: Settings): { readonly settings: Settings; readonly zmCompactionBudget?: string } {
  const setting = zmCompactionSetting(settings.autoCompactWindow);
  if (setting.kind === "set") return { settings };
  const upstreamSettings = { ...settings, autoCompactWindow: "" };
  return setting.kind === "budget" && !hasAutocompactLaunchArg(settings.launchArgs)
    ? { settings: upstreamSettings, zmCompactionBudget: String(setting.tokens) }
    : { settings: upstreamSettings };
}

/**
 * The window Z3 gives a new process: the budget, when the resolver fell back to it (nothing of the
 * person's set a window) and no variable is passed already. The process environment is the lowest
 * place Claude reads the variable, so a settings file's `env` still replaces it.
 */
export function zmCompactionWindowFor(
  environment: NodeJS.ProcessEnv,
  budget: string | undefined,
  resolvedWindow: string,
): string | undefined {
  return budget !== undefined &&
    resolvedWindow === budget &&
    environment[CLAUDE_AUTO_COMPACT_WINDOW_ENV] === undefined
    ? budget
    : undefined;
}

export const zmWithCompactionWindow = (
  environment: NodeJS.ProcessEnv,
  window: string | undefined,
): NodeJS.ProcessEnv =>
  window === undefined ? environment : { ...environment, [CLAUDE_AUTO_COMPACT_WINDOW_ENV]: window };
