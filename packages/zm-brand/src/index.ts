import {
  appLinkProtocol,
  type BrandIdentity,
  readCompiledIdentity,
  resolveIdentity,
} from "./identity.ts";

export type { BrandIdentity } from "./identity.ts";

/** The public repository (zm-eakh.53's plan: sengirunners/mezze-app). */
const homepage = "https://github.com/sengirunners/mezze-app";

/**
 * The identity a build takes when its settings name none (src/identity.ts). The fork ships as
 * Mezze so it installs and runs beside T3 Code without sharing state, sessions, deep links or the
 * update channel. See ZM-SEAMS.md.
 */
export const Z3_DEFAULT_IDENTITY: BrandIdentity = {
  productName: "Mezze",
  baseName: "Mezze",
  appId: "run.sengi.mezze",
  packageName: "mezze",
  urlScheme: "mezze",
  homeDirName: ".mezze",
  appDataSubdirectory: "Mezze",
  cliName: "mezze",
};

declare const __Z3_BRAND_IDENTITY__: string | undefined;

/**
 * The identity this bundle was built with: the desktop main, server and web bundles carry it
 * (`identityDefine` in build.ts). Null in source runs and tests, which read the environment.
 */
export const compiledIdentity: BrandIdentity | null =
  typeof __Z3_BRAND_IDENTITY__ === "undefined" ? null : readCompiledIdentity(__Z3_BRAND_IDENTITY__);

const runtimeEnv = (globalThis as { process?: { env?: Record<string, string | undefined> } })
  .process?.env;

const identity = compiledIdentity ?? resolveIdentity(runtimeEnv ?? {}, Z3_DEFAULT_IDENTITY);

/** Every Z3 branding value: this build's identity, plus values every build shares. */
export const Z3 = {
  ...identity,
  artifactPrefix: "Mezze",
  /** Desktop backend port. T3 Code scans from 3773. */
  port: 3783,
  homepage,
  /**
   * Where a person gets the desktop or phone app. There are no signed builds or store listings
   * yet, so it is the repository, whose README says how to build the app.
   */
  downloadUrl: homepage,
  /** Where a person files a bug, where release notes live, and the user guide the repository carries. */
  issuesUrl: `${homepage}/issues/new`,
  releasesUrl: `${homepage}/releases`,
  docsUrl: `${homepage}/blob/main/docs/user`,
  /** The phone app's store listings; none yet, so Settings hides its Mobile app row. */
  appStoreUrl: undefined as string | undefined,
  playStoreUrl: undefined as string | undefined,
  /** The repository the app asks people to star; none yet, so the prompt never shows. */
  starRepository: undefined as string | undefined,
  /** Our privacy policy and legal pages; none yet, so the apps hide those links (zm-eakh.53.24). */
  legalUrl: undefined as string | undefined,
  description: "Mezze, a desktop, web and phone client for coding agents.",
} as const;

/** Pairing and app links this install opens: its own scheme and every scheme the app has shipped under. */
export const Z3_APP_LINK_PROTOCOL = appLinkProtocol(Z3.urlScheme);
