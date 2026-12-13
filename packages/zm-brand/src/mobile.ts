import { buildIdentity } from "./build.ts";
import type { BrandIdentity } from "./identity.ts";
import { rebrandText as rebrandString } from "./text.ts";

type Mutable = Record<string, unknown>;
type Variant = "development" | "preview" | "production";

const asRecord = (value: unknown): Mutable | undefined =>
  typeof value === "object" && value !== null ? (value as Mutable) : undefined;

const variantNames = (identity: BrandIdentity, variant: Variant) =>
  ({
    development: { name: `${identity.productName} Dev`, suffix: ".dev", label: "-dev" },
    preview: { name: `${identity.productName} Preview`, suffix: ".preview", label: "-preview" },
    production: { name: identity.productName, suffix: "", label: "" },
  })[variant];

/**
 * The phone app's bundle id (also the Android package) and deep-link scheme for one build. A
 * phone keeps its app only while its builds keep these: a new id installs a second app.
 */
export function mobileIdentity(variant: Variant, identity = buildIdentity()) {
  const names = variantNames(identity, variant);
  return {
    name: names.name,
    bundleId: `${identity.appId}${names.suffix}`,
    scheme: `${identity.urlScheme}${names.label}`,
  };
}

/** Relative to apps/mobile, where Expo reads its config. */
const ICON = "../../packages/zm-brand/assets/z3-universal-1024.png";

// Each needs its own App ID, App Group or a T3-owned service; Z3 builds without them, as
// upstream's Personal Team builds do.
const DROPPED_PLUGINS = new Set([
  "expo-widgets",
  "./plugins/withWidgetLogoAsset.cjs",
  "./plugins/withShareExtensionDisplayName.cjs",
]);

const pluginName = (plugin: unknown) => (Array.isArray(plugin) ? plugin[0] : plugin);

const rebrandText = (value: unknown) => (typeof value === "string" ? rebrandString(value) : value);

/**
 * Rebrands upstream's Expo config in place, so Z3 installs beside T3 Code: its own name, bundle
 * id, scheme and icon; no T3 update channel, associated domains, widgets or share extension.
 * Apple and Expo account values (none secret) and the identity settings come from the repository
 * `.env`; see docs/zm/mobile.md.
 */
export function applyZ3MobileConfig(
  config: object,
  variant: Variant,
  identity = buildIdentity(),
): void {
  const expo = config as Mutable;
  const { name, bundleId, scheme } = mobileIdentity(variant, identity);
  const env = (key: string) => process.env[key]?.trim() || undefined;

  expo.name = name;
  expo.slug = identity.packageName;
  expo.scheme = scheme;
  expo.icon = ICON;
  const owner = env("Z3_EXPO_OWNER");
  if (owner) expo.owner = owner;
  else delete expo.owner;
  // OTA updates would come from T3's EAS project.
  expo.updates = { enabled: false };

  const ios = asRecord(expo.ios);
  if (ios) {
    ios.bundleIdentifier = bundleId;
    ios.icon = ICON;
    const team = env("Z3_APPLE_TEAM_ID");
    if (team) ios.appleTeamId = team;
    else delete ios.appleTeamId;
    delete ios.associatedDomains;
    ios.entitlements = { "keychain-access-groups": [`$(AppIdentifierPrefix)${bundleId}`] };
    const plist = asRecord(ios.infoPlist);
    if (plist) for (const key of Object.keys(plist)) plist[key] = rebrandText(plist[key]);
  }

  const android = asRecord(expo.android);
  if (android) {
    android.package = bundleId;
    android.icon = ICON;
    delete android.adaptiveIcon;
    delete android.intentFilters;
  }

  if (Array.isArray(expo.plugins)) {
    expo.plugins = expo.plugins
      .filter((plugin) => !DROPPED_PLUGINS.has(pluginName(plugin)))
      .map((plugin) => {
        if (!Array.isArray(plugin)) return plugin;
        const [name, options] = plugin as [unknown, unknown];
        const settings = asRecord(options);
        if (!settings) return plugin;
        if (name === "expo-sharing") {
          const ios = {
            ...asRecord(settings.ios),
            enabled: false,
            extensionBundleIdentifier: `${bundleId}.sharing`,
            appGroupId: `group.${bundleId}`,
          };
          return [name, { ...settings, ios }];
        }
        if (name === "@clerk/expo") return [name, { ...settings, appleSignIn: false }];
        if (name === "expo-splash-screen") {
          return [
            name,
            { ...settings, image: ICON, dark: { ...asRecord(settings.dark), image: ICON } },
          ];
        }
        return [
          name,
          Object.fromEntries(
            Object.entries(settings).map(([key, value]) => [key, rebrandText(value)]),
          ),
        ];
      });
  }

  const extra = asRecord(expo.extra);
  const eas = asRecord(extra?.eas);
  if (eas) {
    const projectId = env("Z3_EAS_PROJECT_ID");
    if (projectId) eas.projectId = projectId;
    else delete eas.projectId;
  }
}
