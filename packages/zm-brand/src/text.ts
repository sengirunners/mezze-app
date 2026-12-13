/**
 * The one place upstream's visible "T3" text becomes Mezze. Web (Vite), mobile (Babel) and the
 * packaged desktop and server bundles apply these rules to string literals, template text and
 * JSX text at build time, so upstream source stays untouched. Regex literals are never touched.
 * Source transforms record each replacement so generated columns stay in sync.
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

/** Both tiny wordmark slots use the same SVG viewport, cropped to x=15.53…109.93, y=37…93.96. */
const T3_WORDMARK_T = "M33.4509 93V47.56H15.5309V37H64.3309V47.56H46.4109V93H33.4509Z";
const MEZZE_MARK = "M29 93V37H44L63 67L82 37H97V93H84V57L67 84H59L42 57V93Z";
const BRAND =
  /M33\.4509 93V47\.56H15\.5309V37H64\.3309V47\.56H46\.4109V93H33\.4509ZM86\.7253 93\.96C[0-9. CHVMLZ,-]+?86\.7253 93\.96Z|\bT3(?: Code\b)?\b/g;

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

export function rebrandText(
  text: string,
  onEdit?: (start: number, end: number, replacement: string) => void,
): string {
  if (!mayHaveT3Text(text)) return text;
  return text.replace(BRAND, (match, offset: number) => {
    KEPT_T3_NAMES.lastIndex = offset;
    if (KEPT_T3_NAMES.test(text)) return match;
    const replacement = match.startsWith("M") ? MEZZE_MARK : "Mezze";
    onEdit?.(offset, offset + match.length, replacement);
    return replacement;
  });
}
