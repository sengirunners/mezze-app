import { describe, expect, it, vi } from "vite-plus/test";

// Upstream's real Expo config, so an identifier upstream adds later fails here.
vi.mock("../../../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({ APP_VARIANT: process.env.APP_VARIANT }),
}));

const T3_IDENTITY = ["t3tools", "t3.codes", "pingdotgg", "d763fcb8", "ARK85ZXQ4Z", "T3 Code"];

async function loadConfig(variant: string) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("../../app.config.ts")).default;
}

describe("Mezze app config", () => {
  it.each([
    ["development", "run.sengi.mezze.dev", "Mezze Dev", "mezze-dev"],
    ["preview", "run.sengi.mezze.preview", "Mezze Preview", "mezze-preview"],
    ["production", "run.sengi.mezze", "Mezze", "mezze"],
  ])("gives the %s app its own identity and nothing of T3's", async (variant, id, name, scheme) => {
    const config = await loadConfig(variant);
    expect(config).toMatchObject({
      name,
      scheme,
      ios: { bundleIdentifier: id },
      android: { package: id },
      updates: { enabled: false },
    });
    const text = JSON.stringify(config);
    for (const value of T3_IDENTITY) expect(text).not.toContain(value);
    vi.unstubAllEnvs();
  });

  it("takes the Apple team and Expo project from the environment", async () => {
    vi.stubEnv("Z3_APPLE_TEAM_ID", "TEAM123456");
    vi.stubEnv("Z3_EAS_PROJECT_ID", "11111111-2222-3333-4444-555555555555");
    vi.stubEnv("Z3_EXPO_OWNER", "example-org");
    const config = await loadConfig("production");
    expect(config.ios?.appleTeamId).toBe("TEAM123456");
    expect(config.extra?.eas?.projectId).toBe("11111111-2222-3333-4444-555555555555");
    expect(config.owner).toBe("example-org");
    vi.unstubAllEnvs();
  });
});
