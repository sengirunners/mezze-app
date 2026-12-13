// T3's hosted services (T3 Connect, the T3 account and T3 Chat pages, their traces) hide when their
// public config is missing, so every build's environment (`loadRepoEnv`) drops it, even when `.env`
// carries T3's production values. True builds with upstream's behaviour again. A value exported in
// the server's own shell is an explicit opt-in and still applies.
export const t3HostedServices = false;

const HOSTED_KEY =
  /^(?!T3CODE_CLERK_PASSKEY_RP_DOMAINS$)(?:(?:T3CODE|VITE|EXPO_PUBLIC)_CLERK_|(?:VITE_)?T3CODE_RELAY_URL$|(?:T3CODE|VITE)_RELAY(?:_CLIENT)?_OTLP_|(?:T3CODE_MOBILE|EXPO_PUBLIC)_OTLP_)/;

/** Whether `key` configures one of T3's hosted services. Signed macOS builds still read an explicit passkey domain. */
export const isT3HostedServiceKey = (key: string): boolean => HOSTED_KEY.test(key);

/** `env` without T3's hosted-service config, unless the switch above is on. */
export function withoutT3HostedServices<Env extends Record<string, string | undefined>>(
  env: Env,
  enabled = t3HostedServices,
): Env {
  if (enabled) return env;
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => !isT3HostedServiceKey(key)),
  ) as Env;
}
