/**
 * What makes an install one app to the OS and itself: changing a value makes another app, with its
 * own folders, keychain key, links and command. A build takes each from its settings, else the
 * brand table (index.ts); the desktop updater passes the running app's own to every build it makes,
 * then checks the built app for every key: rename or drop none.
 */
export interface BrandIdentity {
  /** Bundle id on macOS and iOS, and the Android package. */
  readonly appId: string;
  /** The packaged app's name: the `.app` folder and the Dock. */
  readonly productName: string;
  /** Window titles and menus; Electron names the keychain item that encrypts saved state after it. */
  readonly baseName: string;
  /** OS deep-link scheme; dev and preview builds add `-dev` and `-preview`. */
  readonly urlScheme: string;
  /** Package name, Linux executable and Expo slug. */
  readonly packageName: string;
  /** Folder under the user's home: state, database, secrets. */
  readonly homeDirName: string;
  /** Folder under the OS app-data folder: the Electron profile. */
  readonly appDataSubdirectory: string;
  /** The terminal command the desktop app installs. */
  readonly cliName: string;
}

type Key = keyof BrandIdentity;
type Env = Readonly<Record<string, string | undefined>>;

/** The build setting for each value. */
export const IDENTITY_SETTINGS = {
  appId: "Z3_APP_ID",
  productName: "Z3_PRODUCT_NAME",
  baseName: "Z3_BASE_NAME",
  urlScheme: "Z3_URL_SCHEME",
  packageName: "Z3_PACKAGE_NAME",
  homeDirName: "Z3_HOME_DIR_NAME",
  appDataSubdirectory: "Z3_APP_DATA_FOLDER",
  cliName: "Z3_CLI_NAME",
} as const satisfies Record<Key, string>;

/** Set to `1` by a build that must keep an existing identity: every setting must then be given. */
export const IDENTITY_REQUIRED_SETTING = "Z3_IDENTITY_REQUIRED";

const KEYS = Object.keys(IDENTITY_SETTINGS) as ReadonlyArray<Key>;

const FOLDER_NAME = /^(?!\.{1,2}$)[^/\\:\p{Cc}]+$/u;
const RULES: Record<Key, readonly [pattern: RegExp, shape: string]> = {
  appId: [/^[A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)+$/, "a reverse-DNS id like com.example.app"],
  productName: [FOLDER_NAME, "a name usable as a folder name"],
  baseName: [FOLDER_NAME, "a name usable as a folder name"],
  urlScheme: [/^[a-z][a-z0-9-]*$/, "lowercase letters, digits and hyphens"],
  packageName: [/^[a-z0-9][a-z0-9._-]*$/, "lowercase letters, digits, dots, hyphens, underscores"],
  homeDirName: [FOLDER_NAME, "one folder name"],
  appDataSubdirectory: [FOLDER_NAME, "one folder name"],
  cliName: [/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "letters, digits, dots, hyphens, underscores"],
};

/**
 * The identity a build takes: each setting in `env`, else its default. Without defaults, or with
 * `Z3_IDENTITY_REQUIRED=1`, every setting must be given. Throws one error naming every missing or
 * malformed setting.
 */
export function resolveIdentity(env: Env, defaults: BrandIdentity | null): BrandIdentity {
  const required = defaults === null || env[IDENTITY_REQUIRED_SETTING]?.trim() === "1";
  const problems: Array<string> = [];
  const identity = {} as Record<Key, string>;
  for (const key of KEYS) {
    const setting = IDENTITY_SETTINGS[key];
    const given = env[setting]?.trim() || undefined;
    if (given === undefined && required) {
      problems.push(`${setting} is not set`);
      continue;
    }
    const value = given ?? defaults?.[key] ?? "";
    const [pattern, shape] = RULES[key];
    if (!pattern.test(value)) problems.push(`${setting} is ${JSON.stringify(value)}, not ${shape}`);
    identity[key] = value;
  }
  if (problems.length > 0) {
    throw new Error(`The app identity settings are unusable: ${problems.join("; ")}.`);
  }
  return identity;
}

/** The settings that make a build take exactly `identity`, ignoring every default. */
export function pinnedIdentitySettings(identity: BrandIdentity): Record<string, string> {
  const settings: Record<string, string> = { [IDENTITY_REQUIRED_SETTING]: "1" };
  for (const key of KEYS) settings[IDENTITY_SETTINGS[key]] = identity[key];
  return settings;
}

/**
 * How a bundle carries its identity: this prefix, then the JSON URI-encoded, so no quote style or
 * minifier changes it and the updater finds it in any built bundle. Installed updaters read this
 * exact form from every later build: never change it.
 */
export const COMPILED_IDENTITY_PREFIX = "z3-brand-identity:";

export const encodeCompiledIdentity = (identity: BrandIdentity) =>
  COMPILED_IDENTITY_PREFIX + encodeURIComponent(JSON.stringify(identity)).replaceAll("'", "%27");

/** Reads the identity a bundle was compiled with (`identityDefine` in build.ts). Throws when unusable. */
export function readCompiledIdentity(text: string): BrandIdentity {
  if (!text.startsWith(COMPILED_IDENTITY_PREFIX)) throw new Error("Not a compiled identity.");
  const parsed: unknown = JSON.parse(
    decodeURIComponent(text.slice(COMPILED_IDENTITY_PREFIX.length)),
  );
  const record =
    typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  const env: Record<string, string | undefined> = {};
  for (const key of KEYS) {
    const value = record[key];
    env[IDENTITY_SETTINGS[key]] = typeof value === "string" ? value : undefined;
  }
  return resolveIdentity(env, null);
}

/** Upstream's scheme, this fork's, and the public release's; each install also reads its own. */
const KNOWN_URL_SCHEMES = ["t3code", "z3code", "mezze"];

/** Matches a URL protocol (`scheme:`) on any known scheme or `own`, and their dev and preview variants. */
export function appLinkProtocol(own: string): RegExp {
  const schemes = [...new Set([...KNOWN_URL_SCHEMES, own])].map((scheme) =>
    scheme.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&"),
  );
  return new RegExp(`^(?:${schemes.join("|")})(?:-dev|-preview)?:$`);
}
