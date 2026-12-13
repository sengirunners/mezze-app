import type { OneShotRoute } from "./KeyGroups.ts";

// Claude Code picks its credential in this order: a cloud provider flag, ANTHROPIC_AUTH_TOKEN,
// then ANTHROPIC_API_KEY, then a long-lived OAuth token, then the /login subscription. So the
// pool's key only wins once the three above it are gone from the child's environment.
const OUTRANKING_CREDENTIALS = [
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
];

/**
 * The environment for a one-shot `claude -p`. With a route, the call goes through the key pool's
 * proxy on this server; without one it is `base` untouched (the person's subscription).
 */
export const oneShotEnvironment = (
  base: NodeJS.ProcessEnv,
  route: OneShotRoute | undefined,
): NodeJS.ProcessEnv => {
  if (route === undefined) return base;
  const env: NodeJS.ProcessEnv = { ...base };
  for (const name of OUTRANKING_CREDENTIALS) delete env[name];
  env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${route.port}/api/zm/key-groups/${route.group}`;
  env.ANTHROPIC_API_KEY = route.clientKey;
  return env;
};

const SKIP_USER_SETTINGS = ["--setting-sources", "project,local"] as const;

/** Pooled calls also skip user settings, whose `env` block could point Claude back at another base URL or key. */
export const oneShotPoolArgs = (route: OneShotRoute | undefined): ReadonlyArray<string> =>
  route === undefined ? [] : SKIP_USER_SETTINGS;

// A long-lived OAuth token is a subscription credential, so it is not on this list.
const API_ROUTES = [
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_BASE_URL",
];

/** `base` without the API keys, proxies and cloud routes that outrank the /login subscription. */
export const subscriptionEnvironment = (base: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const name of API_ROUTES) delete env[name];
  return env;
};

/** User settings can set an API key, base URL or key helper, so subscription calls skip them too. */
export const subscriptionArgs: ReadonlyArray<string> = SKIP_USER_SETTINGS;

// What a no-tools `claude -p` needs to start and sign in, and nothing else: no GitHub, cloud or
// provider tokens of the person's other tools ride along into a child that reads untrusted text.
const MINIMAL_NAMES = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LANGUAGE",
  "TERM",
  "TZ",
  "TMPDIR",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "SYSTEMROOT",
  "COMSPEC",
  "PATHEXT",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
]);
const MINIMAL_PREFIXES = [
  "LC_",
  "XDG_",
  // Claude's own settings and credentials, and the Bedrock, Vertex and Foundry routes it can sign in through.
  "CLAUDE_",
  "ANTHROPIC_",
  "AWS_",
  "GOOGLE_",
  "CLOUD_ML_",
  "AZURE_",
];
const PROXY_NAMES = new Set(["http_proxy", "https_proxy", "no_proxy", "all_proxy"]);

/** `env` cut down to the variables a one-shot `claude -p` needs. */
export const minimalChildEnvironment = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const kept: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (
      MINIMAL_NAMES.has(name) ||
      PROXY_NAMES.has(name.toLowerCase()) ||
      MINIMAL_PREFIXES.some((prefix) => name.startsWith(prefix))
    ) {
      kept[name] = value;
    }
  }
  return kept;
};
