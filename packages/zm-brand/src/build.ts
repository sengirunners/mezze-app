import * as NodeURL from "node:url";

import { loadRepoEnv } from "../../../scripts/lib/public-config.ts";
import { type BrandIdentity, encodeCompiledIdentity, resolveIdentity } from "./identity.ts";
import { Z3, Z3_DEFAULT_IDENTITY } from "./index.ts";

type Mutable = Record<string, unknown>;

const asRecord = (value: unknown): Mutable | undefined =>
  typeof value === "object" && value !== null ? (value as Mutable) : undefined;

/** Icon sources for the desktop build, relative to the repo root. */
export const Z3_DESKTOP_ICON_ASSETS = {
  macIconPng: "packages/zm-brand/assets/z3-macos-1024.png",
  linuxIconPng: "packages/zm-brand/assets/z3-universal-1024.png",
  windowsIconIco: "packages/zm-brand/assets/z3-windows.ico",
} as const;

/** electron-builder finds the @2x image beside it. */
const DMG_BACKGROUND = NodeURL.fileURLToPath(
  new URL("../assets/dmg/z3-dmg-background.png", import.meta.url),
);

type Env = Readonly<Record<string, string | undefined>>;

/** This build's identity: its settings from the environment over the repo `.env`, else the defaults. */
export const buildIdentity = (env: Env = loadRepoEnv()): BrandIdentity =>
  resolveIdentity(env, Z3_DEFAULT_IDENTITY);

/**
 * The GitHub repository (`owner/repo`) this build's updater reads nightly releases from
 * (`Z3_UPDATE_REPOSITORY`; docs/zm/nightly.md), so a fresh install needs no setup to update.
 */
export const updateRepository = (env: Env = loadRepoEnv()): string | undefined => {
  const value = env.Z3_UPDATE_REPOSITORY?.trim();
  return value !== undefined && /^[\w.-]+\/[\w.-]+$/.test(value) ? value : undefined;
};

/** Compiles this build's identity into a bundle (`compiledIdentity` in index.ts). */
export const identityDefine = (env: Env) => ({
  __Z3_BRAND_IDENTITY__: JSON.stringify(encodeCompiledIdentity(buildIdentity(env))),
});

/**
 * Rebrands the staged desktop package.json and its electron-builder config in place:
 * name, app id, artifact names, deep-link scheme, and no publish feed, so Z3 never
 * reads T3's update channel.
 */
export function applyZ3DesktopBuild(
  stage: object,
  identity = buildIdentity(),
  repository = updateRepository(),
): void {
  const stagePackageJson = stage as Mutable;
  stagePackageJson.name = identity.packageName;
  stagePackageJson.productName = identity.productName;
  stagePackageJson.description = Z3.description;
  stagePackageJson.homepage = Z3.homepage;
  if (repository !== undefined) stagePackageJson.z3UpdateRepository = repository;
  const build = asRecord(stagePackageJson.build);
  if (!build) return;
  build.appId = identity.appId;
  build.productName = identity.productName;
  build.artifactName = `${Z3.artifactPrefix}-\${version}-\${arch}.\${ext}`;
  build.publish = null;
  const mac = asRecord(build.mac);
  if (mac && Array.isArray(mac.protocols)) {
    mac.protocols = mac.protocols.map((protocol: unknown) => {
      const entry = asRecord(protocol);
      return entry && Array.isArray(entry.schemes) && entry.schemes.includes("t3code")
        ? { ...entry, name: identity.productName, schemes: [identity.urlScheme] }
        : protocol;
    });
  }
  const dmg = asRecord(build.dmg);
  if (dmg && typeof dmg.title === "string") {
    dmg.title = dmg.title.replace(/^T3 Code( \([^)]*\))?/, identity.productName);
  }
  if (dmg) dmg.background = DMG_BACKGROUND;
  const linux = asRecord(build.linux);
  if (linux) linux.executableName = identity.packageName;
}
