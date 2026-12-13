import { describe, expect, it } from "@effect/vitest";

import { compileSchedule, parseDuration } from "./schedule.ts";

const NOVEMBER = Date.parse("2026-11-05T12:00:00Z");
const JULY = Date.parse("2026-07-05T12:00:00Z");

describe("compileSchedule", () => {
  it.each([
    ["every 2h", "UTC", NOVEMBER, { type: "interval", everyMs: 7_200_000 }],
    ["every 15 minutes", "UTC", NOVEMBER, { type: "interval", everyMs: 900_000 }],
    ["hourly", "UTC", NOVEMBER, { type: "interval", everyMs: 3_600_000 }],
    ["*/30 * * * *", "UTC", NOVEMBER, { type: "interval", everyMs: 1_800_000 }],
    ["17 9 * * *", "UTC", NOVEMBER, { type: "fixed_time", timeOfDay: "09:17" }],
    ["37 11 * * 1 UTC", "UTC", NOVEMBER, { type: "fixed_time", timeOfDay: "11:37", weekdays: [1] }],
    [
      "0 5 * * mon-fri America/Los_Angeles",
      "America/Los_Angeles",
      NOVEMBER,
      { type: "fixed_time", timeOfDay: "05:00", weekdays: [1, 2, 3, 4, 5] },
    ],
    [
      "daily at 05:00 America/Los_Angeles",
      "UTC",
      NOVEMBER,
      { type: "fixed_time", timeOfDay: "13:00" },
    ],
    ["daily at 05:00 America/Los_Angeles", "UTC", JULY, { type: "fixed_time", timeOfDay: "12:00" }],
    ["daily at 9am utc-5", "UTC", NOVEMBER, { type: "fixed_time", timeOfDay: "14:00" }],
    [
      "weekly on monday at 23:30 America/Los_Angeles",
      "UTC",
      NOVEMBER,
      { type: "fixed_time", timeOfDay: "07:30", weekdays: [2] },
    ],
    [
      "weekdays at 6:45pm",
      "UTC",
      NOVEMBER,
      { type: "fixed_time", timeOfDay: "18:45", weekdays: [1, 2, 3, 4, 5] },
    ],
    [
      "weekly on monday, thursday at 09:00",
      "UTC",
      NOVEMBER,
      { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 4] },
    ],
  ])("%s in %s", (text, localZone, nowMs, schedule) => {
    expect(compileSchedule(text, { name: "job", localZone, nowMs })).toMatchObject({
      ok: true,
      schedule,
    });
  });

  it("spreads `around` within 15 minutes, the same way each time for a task", () => {
    const at = (name: string) => {
      const result = compileSchedule("daily around 05:00 UTC", {
        name,
        localZone: "UTC",
        nowMs: NOVEMBER,
      });
      return result.ok && result.schedule.type === "fixed_time" ? result.schedule.timeOfDay : "";
    };
    const times = ["sentry-triage", "night-triage", "daily-summary", "test-prune"].map(at);
    for (const time of times) expect(time >= "04:45" && time <= "05:15").toBe(true);
    expect(new Set(times).size).toBeGreaterThan(1);
    expect(at("sentry-triage")).toBe(times[0]);
  });

  it.each(["7,37 * * * *", "sometimes", "daily at 25:00", "weekly on funday"])(
    "refuses %s",
    (text) => {
      expect(compileSchedule(text, { name: "job", localZone: "UTC", nowMs: NOVEMBER }).ok).toBe(
        false,
      );
    },
  );
});

describe("parseDuration", () => {
  it.each([
    ["12h", 43_200_000],
    ["90 minutes", 5_400_000],
    ["1d", 86_400_000],
    [" 30M ", 1_800_000],
    ["12", undefined],
    ["h", undefined],
    ["12 fortnights", undefined],
  ])("%s", (text, ms) => {
    expect(parseDuration(text)).toBe(ms);
  });
});
