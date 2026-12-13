// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- a git-only CLI run by zm-ci.
// Fails when visible "T3" text or a T3 hosted mark reaches Z3 outside the brand layer:
//   node packages/zm-brand/src/brand-drift.ts
// JS and TS source is rebranded at build time (src/text.ts), so the first check covers everything
// else the web, desktop and phone apps ship (HTML, manifests, plists, native code, resources), and
// that every file src/text.ts keeps as T3 still exists, so a rename upstream cannot lapse a keep.
// The second covers T3's sites and Apple team in any shipped file, "T3 Connect" outside JS, and
// pins the JS and TS files whose visible text says "T3 Connect" (src/connect-text.ts).
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

import { publishPlan } from "../../zm-fork/src/publish-paths.ts";
import { CONNECT_TEXT_FILES } from "./connect-text.ts";
import { hasText } from "./source.ts";
import { isBrandedFile, KEPT_FILE_PATHS } from "./text.ts";

/** Files outside the build-time rewrite that may say T3, and why that is fine. */
const ALLOWED: ReadonlyArray<readonly [prefix: string, reason: string]> = [
  ["apps/web/index.html", "z3BrandVitePlugin rewrites its title and splash labels"],
  ["apps/web/public/manifest.webmanifest", "Z3_WEB_ASSETS serves a rebranded copy"],
  ["apps/web/src/index.css", "comments"],
  ["apps/desktop/package.json", "applyZ3DesktopBuild sets the packaged productName"],
  ["apps/desktop/resources/dmg/", "applyZ3DesktopBuild points the DMG at zm-brand's background"],
  ["apps/desktop/resources/installer.nsh", "Windows installer; Z3 ships no Windows build"],
  ["apps/desktop/resources/linux/", "Linux packaging; Z3 ships no Linux build"],
  ["apps/desktop/gnome-extension/", "GNOME capture helper, Linux only"],
  ["apps/desktop/scripts/", "dev-only Electron launcher and build scripts"],
  [
    "apps/desktop/src/i18n/translations/",
    "GT catalogs keyed by the English source text, which the build rebrands, so a T3 entry no longer matches",
  ],
  [
    "apps/web/src/i18n/translations/",
    "GT catalogs keyed by the English source text, which the build rebrands, so a T3 entry no longer matches",
  ],
  ["apps/mobile/src/i18n/translations/", "localized T3 Account names for T3's hosted service"],
  ["apps/mobile/modules/", "native module names, log tags and Android-only strings"],
  ["apps/mobile/scripts/", "dev tooling"],
];

/**
 * Shipped files that may name T3's sites (`t3.codes`) or Apple team, or say "T3 Connect" outside
 * JS, and why. Files the public tree drops (packages/zm-fork/src/publish-paths.ts) need no row.
 * zm-eakh.53.24 points the visible ones at ours; delete a row when its file stops matching.
 */
const HOSTED_ALLOWED: ReadonlyArray<readonly [prefix: string, reason: string]> = [
  ["apps/desktop/gnome-extension/", "the GNOME helper's extension id; Linux only"],
  ["apps/desktop/resources/linux/", "Linux store listing; Z3 ships no Linux build"],
  [
    "apps/desktop/src/window/DesktopFrontendPages.ts",
    "the custom-frontend picker links T3's guide and terms for that feature; Z3 has no pages of its own yet",
  ],
  [
    "apps/mobile-nitro/",
    "upstream's Nitro rewrite of the phone app; Z3 builds and ships only apps/mobile, so no one sees it",
  ],
  [
    "apps/mobile/app.config.ts",
    "applyZ3MobileConfig replaces the team id and drops the associated domains; the Clerk passkey domain is unused with T3's hosted services off",
  ],
  ["apps/mobile/modules/t3-composer-editor/", "recognises pasted app.t3.codes thread links"],
  [
    "apps/mobile/src/i18n/translations/",
    "translations of source strings; each shows only where its source string does, and those files are rows here or in src/connect-text.ts",
  ],
  ["apps/server/scripts/", "dev tooling"],
  [
    "apps/server/src/auth/McpOAuth.ts",
    "a log line; with T3's hosted app off, outside MCP clients get in-app thread links (shared/src/threadLinks.ts)",
  ],
  [
    "apps/server/src/cli/install.ts",
    "T3's CLI install script; Z3 has no CLI release of its own yet",
  ],
  ["apps/server/src/cloud/publicConfig.ts", "T3 Connect's hosted app; off (src/hosted.ts)"],
  [
    "apps/server/src/cloud/servicePreflight.ts",
    "T3's CLI install script in `t3 service` repair text; Z3 has no CLI release of its own yet",
  ],
  ["apps/server/src/telemetry/AnalyticsService.ts", "T3's analytics; off (desktop.ts, server.ts)"],
  ["apps/server/src/triage/", "text for agents (KEPT_FILES in src/text.ts)"],
  [
    "apps/web/public/.well-known/apple-app-site-association.json",
    "T3's app-link claim; src/web-assets.ts removes it from Z3's web builds",
  ],
  [
    "apps/web/src/components/InstallT3Commands.tsx",
    "T3's CLI install script, shown only on a static hosted web app, which Z3 does not deploy",
  ],
  [
    "apps/web/src/i18n/translations/",
    "translations of source strings; each shows only where its source string does, and those files are rows here or in src/connect-text.ts",
  ],
  ["packages/contracts/src/t3ProjectFile.ts", "the t3.json schema id project files name"],
  [
    "packages/shared/src/connectAuth.ts",
    "T3's hosted app, for T3 Connect, which is off; thread and prompt links skip it (threadLinks.ts, promptLinks.ts)",
  ],
  ["packages/shared/src/providerAuthReturnUrl.ts", "accepts app.t3.codes as a return origin"],
  ["packages/shared/src/readAloud.ts", "a code comment's example of a URL read aloud"],
  ["packages/source-control-github/src/server/githubStackRebase.ts", "git author address"],
  [
    "packages/ssh/src/tunnel.ts",
    "SSH hosts get T3's t3 release of the same version; Z3 has no CLI release of its own yet",
  ],
  ["packages/zm-brand/src/brand-drift.ts", "this check's own patterns"],
  ["packages/zm-fork/src/publish-paths.ts", "names what the public tree drops"],
];

const HOSTED_MARK = "t3\\.codes|ARK85ZXQ4Z";
const CONNECT_MARK = "\\bT3 Connect\\b";

/** Rewritten at build time by the Vite, Babel and bundle passes. */
const REWRITTEN = /\.[cm]?[jt]sx?$/;
const SKIPPED = /\.md$|\.ndjson$|(?:^|\/)(?:test|tests|__tests__|fixtures)\//;
const TEST_FILE = /\.(?:test|fixture|testkit)\.[cm]?[jt]sx?$|\.test\.(?:cjs|py)$/;
const SURFACES = ["apps/web", "apps/desktop", "apps/mobile"];
const SHIPPED = ["apps", "packages", ":!apps/marketing"];

const allowedBy = (rows: ReadonlyArray<readonly [string, string]>, file: string) =>
  rows.some(([prefix]) => file.startsWith(prefix));

export interface HostedDrift {
  /** Shipped files naming a T3 hosted mark without a row. */
  readonly escaped: ReadonlyArray<string>;
  /** Rows and pinned files that no longer name one. */
  readonly stale: ReadonlyArray<string>;
}

export function hostedDrift(input: {
  /** Files naming T3's sites or team, or saying "T3 Connect" outside JS and TS. */
  readonly markedFiles: ReadonlyArray<string>;
  /** Branded JS and TS files whose visible text says "T3 Connect". */
  readonly connectTextFiles: ReadonlyArray<string>;
  readonly dropped: ReadonlySet<string>;
}): HostedDrift {
  const shipped = (file: string) =>
    !SKIPPED.test(file) && !TEST_FILE.test(file) && !input.dropped.has(file);
  const marked = input.markedFiles.filter(shipped);
  const connectText = new Set(input.connectTextFiles.filter(shipped));
  return {
    escaped: [
      ...marked.filter((file) => !allowedBy(HOSTED_ALLOWED, file)),
      ...[...connectText].filter((file) => !CONNECT_TEXT_FILES.includes(file)),
    ].toSorted(),
    stale: [
      ...HOSTED_ALLOWED.filter(([prefix]) => !marked.some((file) => file.startsWith(prefix))).map(
        ([prefix]) => prefix,
      ),
      ...CONNECT_TEXT_FILES.filter((file) => !connectText.has(file)),
    ],
  };
}

const git = (...args: string[]) =>
  NodeChildProcess.execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** Files matching `pattern`; git grep exits 1 when nothing matches. */
const grepFiles = (pattern: string, paths: ReadonlyArray<string>) => {
  try {
    return git("grep", "-IlP", pattern, "--", ...paths)
      .split("\n")
      .filter((file) => file !== "");
  } catch {
    return [];
  }
};

if (process.argv[1] === NodeURL.fileURLToPath(import.meta.url)) {
  const trackedFiles = git("ls-files")
    .split("\n")
    .filter((file) => file !== "");

  const escaped = grepFiles("\\bT3\\b", SURFACES)
    .filter((file) => !REWRITTEN.test(file) && !SKIPPED.test(file))
    .filter((file) => !/(?:^|\/)src\/zm\//.test(file))
    .filter((file) => !allowedBy(ALLOWED, file));

  const lapsed = KEPT_FILE_PATHS.filter(
    (path) => !trackedFiles.some((file) => file === path || file.startsWith(path)),
  );

  const hosted = hostedDrift({
    markedFiles: [
      ...grepFiles(HOSTED_MARK, SHIPPED),
      ...grepFiles(CONNECT_MARK, SHIPPED).filter((file) => !REWRITTEN.test(file)),
    ],
    connectTextFiles: grepFiles(CONNECT_MARK, SHIPPED).filter(
      (file) =>
        REWRITTEN.test(file) &&
        isBrandedFile(file) &&
        hasText(NodeFS.readFileSync(file, "utf8"), file, /\bT3 Connect\b/),
    ),
    dropped: new Set(publishPlan(trackedFiles).dropped),
  });

  for (const file of escaped) {
    console.error(
      `brand-drift: ${file} says T3 outside the brand layer. Route it through packages/zm-brand, or add it to ALLOWED in packages/zm-brand/src/brand-drift.ts with the reason.`,
    );
  }
  for (const path of lapsed) {
    console.error(
      `brand-drift: ${path} is kept as T3 in packages/zm-brand/src/text.ts but no longer exists. Find where upstream moved it and update KEPT_FILES.`,
    );
  }
  for (const file of hosted.escaped) {
    console.error(
      `brand-drift: ${file} names a T3 site, T3's Apple team or T3 Connect. Use a value from packages/zm-brand; if a person never sees it with T3's hosted services off, add it to HOSTED_ALLOWED in packages/zm-brand/src/brand-drift.ts (or, for "T3 Connect" in JS or TS, to src/connect-text.ts) with the reason.`,
    );
  }
  for (const prefix of hosted.stale) {
    console.error(
      `brand-drift: ${prefix} no longer names a T3 site, team or T3 Connect. Delete it from HOSTED_ALLOWED in packages/zm-brand/src/brand-drift.ts or from src/connect-text.ts.`,
    );
  }
  if (escaped.length + lapsed.length + hosted.escaped.length + hosted.stale.length > 0) {
    process.exit(1);
  }
  console.log(
    "brand-drift: every visible T3 and T3 hosted mark outside the brand layer is accounted for.",
  );
}
