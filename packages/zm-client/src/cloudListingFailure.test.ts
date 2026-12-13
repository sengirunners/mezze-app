import { describe, expect, it } from "vite-plus/test";

import {
  CLOUD_ENVIRONMENT_NAME,
  CLOUD_SCREEN_MARKER,
  cloudEnvironmentSlug,
  cloudListingFailure,
  cloudRunSendFailureWords,
} from "./automations.ts";

describe("cloudListingFailure", () => {
  it("separates the reason from the screen and drops rule lines from it", () => {
    const message = `Claude Code did not show its list. Claude Code version: 2.1.327. ${CLOUD_SCREEN_MARKER}────────\n Remote environment\n╭──────╮\n│ Team │\n\n  env_01\n────────`;
    expect(cloudListingFailure(message)).toEqual({
      reason: "Claude Code did not show its list. Claude Code version: 2.1.327.",
      screen: "Remote environment\n│ Team │\n\n  env_01",
    });
  });

  it("leaves a message without a screen whole", () => {
    expect(cloudListingFailure("Claude Code has not been told to trust /x.")).toEqual({
      reason: "Claude Code has not been told to trust /x.",
      screen: null,
    });
  });
});

describe("cloudEnvironmentSlug", () => {
  it("makes a name the server accepts from what a person typed", () => {
    expect(CLOUD_ENVIRONMENT_NAME.test("Z3 test")).toBe(false);
    expect(cloudEnvironmentSlug("Z3 test")).toBe("z3-test");
    expect(CLOUD_ENVIRONMENT_NAME.test(cloudEnvironmentSlug("  Team pool!! "))).toBe(true);
    expect(cloudEnvironmentSlug("!!!")).toBe("");
  });
});

describe("cloudRunSendFailureWords", () => {
  it("keeps Claude Code's own words for a session it cannot take a message for", () => {
    expect(cloudRunSendFailureWords("Session session_01A is archived.")).toBe(
      "Session session_01A is archived.",
    );
  });

  it("names a missing sign-in and a dropped connection", () => {
    expect(cloudRunSendFailureWords("claude exited 1: Not logged in. Run /login.")).toContain(
      "isn't signed in",
    );
    expect(cloudRunSendFailureWords("whatever", true)).toContain("may have gone");
  });
});
