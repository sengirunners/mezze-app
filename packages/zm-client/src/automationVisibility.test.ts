import { describe, expect, it } from "vite-plus/test";

import {
  visibleChoiceKey,
  visibleToChoices,
  visibleToLabel,
  visibleToOf,
  visibleToSetting,
} from "./automationVisibility.ts";

describe("visibleToOf", () => {
  it("reads no team as this machine, share off as health only, and a team as results", () => {
    expect(visibleToOf({})).toEqual({ level: "machine", team: null });
    expect(visibleToOf({ team: "  ", share: "on" })).toEqual({ level: "machine", team: null });
    // Without a team there is nothing to share, so `share: off` changes nothing.
    expect(visibleToOf({ team: null, share: "off" }).level).toBe("machine");
    expect(visibleToOf({ team: "harbor", share: "off" })).toEqual({
      level: "health",
      team: "harbor",
    });
    expect(visibleToOf({ team: "harbor" })).toEqual({ level: "results", team: "harbor" });
    expect(visibleToOf({ team: "harbor", share: "on" }).level).toBe("results");
  });

  it("round-trips through the setting a level asks for", () => {
    for (const level of ["machine", "health", "results"] as const) {
      const setting = visibleToSetting(level, level === "machine" ? null : "harbor");
      expect(visibleToOf(setting).level).toBe(level);
    }
    expect(visibleToSetting("health", "harbor")).toEqual({ team: "harbor", share: "off" });
    expect(visibleToSetting("results", "harbor")).toEqual({ team: "harbor", share: "on" });
    expect(visibleToSetting("results", null)).toEqual({ team: null });
  });
});

describe("visibleToChoices", () => {
  it("offers this machine and each listed project twice, and keeps an unlisted current team", () => {
    expect(visibleToChoices(["harbor"], {}).map((choice) => choice.label)).toEqual([
      "Only this machine",
      "harbor: job and health only",
      "harbor: job, health and run results",
    ]);
    const choices = visibleToChoices(["harbor"], { team: "ghost", share: "off" });
    expect(choices.map((choice) => choice.key)).toContain(
      visibleChoiceKey({ team: "ghost", share: "off" }),
    );
    expect(visibleToLabel("health", "ghost")).toBe("ghost: job and health only");
  });
});
