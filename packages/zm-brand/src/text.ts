/**
 * The one place upstream's visible "T3" text becomes Z3. Web (Vite), mobile (Babel) and the
 * packaged desktop and server bundles apply these rules to string literals, template text and
 * JSX text at build time, so upstream source stays untouched. Regex literals are never touched.
 * Every rule keeps the length, so source maps stay valid without rewriting them.
 */

/**
 * Names that keep T3's spelling: T3's hosted services and GitHub App, which Z3 still signs in to,
 * and the `T3-Mode-Limit` MCP header.
 */
const KEPT_T3_NAMES = /\bT3(?= (?:Connect|Chat|[Aa]ccounts?|Code for GitHub)\b|-Mode-Limit)/y;

/**
 * Upstream files whose "T3" strings are not what a person reads in Z3: identities sent to third
 * parties (Codex's originator picks its model catalog), markers checked against files earlier
 * builds wrote, git authorship, legacy profile folders, text for agents rather than people (MCP
 * tools, agent instructions; evals/ measures those), and Z3's own bricks, which say what they mean.
 */
const KEPT_FILES: ReadonlyArray<string | RegExp> = [
  /(?:^|\/)node_modules\//,
  /\.(?:test|fixture|testkit)\.[cm]?[jt]sx?$/,
  /(?:^|\/)packages\/zm-[^/]+\//,
  /(?:^|\/)apps\/[^/]+\/src\/zm\//,
  "packages/provider-testing/",
  "apps/server/src/mcp/",
  "apps/server/src/triage/",
  "apps/server/src/provider/CodexProvider.ts",
  "apps/server/src/provider/CodexChatGptAuth.ts",
  "apps/server/src/vcs/GitVcsDriver.ts",
  "apps/server/src/device/AgentDeviceShim.ts",
  "apps/server/src/orchestration-v2/pullRequestWatch.ts",
  "apps/server/src/orchestration-v2/PullRequestWatchReactor.ts",
  "apps/server/src/orchestration-v2/RestartBackgroundNote.ts",
  "apps/server/src/orchestration-v2/ContextHandoffService.ts",
  "apps/desktop/src/app/DesktopCliShim.ts",
  "apps/desktop/src/app/DesktopUserData.ts",
  "apps/desktop/src/app/DesktopLegacyLocalStorage.ts",
  "apps/mobile/src/features/pull-requests/pullRequestAgentTasks.ts",
  // Upstream's Nitro phone app; Z3 builds and ships only apps/mobile.
  "apps/mobile-nitro/",
  "packages/source-control-github/src/server/githubStackRebase.ts",
  /packages\/provider-core\/src\/[^/]*(?:Instructions|Prompts)\.ts$/,
  "packages/provider-pi/src/server/mcpExtensionSource.ts",
  "packages/shared/src/htmlRender.ts",
  "packages/contracts/src/orchestratorMcp.ts",
];

/** The repo paths in KEPT_FILES, which brand-drift checks still exist. */
export const KEPT_FILE_PATHS = KEPT_FILES.filter((kept) => typeof kept === "string");

/** The T of upstream's "T3" wordmark path, and a Z of the same weight padded to its length. */
const T3_WORDMARK_T = "M33.4509 93V47.56H15.5309V37H64.3309V47.56H46.4109V93H33.4509Z";
const Z3_WORDMARK_Z = "M15.53 37H64.33V48L32.5 82H64.33V93H15.53V82L47.36 48H15.53Z".padEnd(
  T3_WORDMARK_T.length,
);

const T3_WORD = /\bT3\b/g;

/** Whether a source file's strings are rebranded. Paths may be absolute or repo-relative. */
export function isBrandedFile(path: string): boolean {
  const file = path.replaceAll("\\", "/");
  return !KEPT_FILES.some((kept) =>
    typeof kept === "string" ? file.includes(kept) : kept.test(file),
  );
}

/** Cheap pre-check for a whole file: everything `rebrandText` changes contains "T3" or the T path. */
export const mayHaveT3Text = (code: string): boolean =>
  code.includes("T3") || code.includes(T3_WORDMARK_T);

export function rebrandText(text: string): string {
  const marked = text.includes(T3_WORDMARK_T)
    ? text.replaceAll(T3_WORDMARK_T, Z3_WORDMARK_Z)
    : text;
  if (!marked.includes("T3")) return marked;
  return marked.replace(T3_WORD, (match, offset: number) => {
    KEPT_T3_NAMES.lastIndex = offset;
    return KEPT_T3_NAMES.test(marked) ? match : "Z3";
  });
}
