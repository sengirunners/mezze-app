import { describe, expect, it } from "vite-plus/test";

import { loadRepoEnv } from "../../../scripts/lib/public-config.ts";
import { withoutT3HostedServices } from "./hosted.ts";

// The production values upstream's .env.example ships, which `cp .env.example .env` turns on.
const T3_PRODUCTION = {
  T3CODE_CLERK_PUBLISHABLE_KEY: "pk_live_Y2xlcmsudDMuY29kZXMk",
  T3CODE_CLERK_JWT_TEMPLATE: "t3-relay",
  T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "hzxSgY2cH10sDU2r",
  T3CODE_RELAY_URL: "https://relay.t3.codes",
  T3CODE_MOBILE_OTLP_TRACES_URL: "https://api.axiom.co/v1/traces",
  T3CODE_RELAY_CLIENT_OTLP_TRACES_TOKEN: "xaat-1",
  EXPO_PUBLIC_CLERK_GOOGLE_IOS_CLIENT_ID: "google",
};

describe("withoutT3HostedServices", () => {
  it("leaves no hosted-service config in any build's environment, only a signing domain", () => {
    const env = loadRepoEnv({
      baseEnv: {
        ...T3_PRODUCTION,
        T3CODE_DEV_AUTH_TOKEN: "dev",
        T3CODE_CLERK_PASSKEY_RP_DOMAINS: "clerk.example.com",
      },
      repoRoot: "/nonexistent",
    });
    expect(env).toEqual({
      T3CODE_DEV_AUTH_TOKEN: "dev",
      T3CODE_CLERK_PASSKEY_RP_DOMAINS: "clerk.example.com",
    });
  });

  it("keeps upstream's environment when the switch is on", () => {
    expect(withoutT3HostedServices(T3_PRODUCTION, true)).toBe(T3_PRODUCTION);
  });
});
