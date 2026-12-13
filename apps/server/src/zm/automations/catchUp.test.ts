import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import {
  catchUpMs,
  isMissedUnderCatchUp,
  newestSlot,
  placeRecompiledRun,
  recompiledSchedule,
} from "./catchUp.ts";

const HOUR = 3_600_000;
const daily = (timeOfDay: string) => ({ type: "fixed_time", timeOfDay }) as const;
const DAILY = daily("09:00");
const zone = DateTime.zoneMakeNamedUnsafe("UTC");
const at = (iso: string) => DateTime.makeZonedUnsafe(Date.parse(iso), { timeZone: zone });
const iso = (value: DateTime.DateTime | null) =>
  value === null ? null : DateTime.formatIso(value);

describe("catch-up window", () => {
  it("reads the window from the meta, never shorter than upstream's 10 minutes", () => {
    expect(catchUpMs({ catchUp: "12h" })).toBe(12 * HOUR);
    expect(catchUpMs({ catchUp: "5m" })).toBe(10 * 60_000);
    expect(catchUpMs({ catchUp: null })).toBeNull();
  });

  it("finds the newest slot in the window, in the server's zone and across DST", () => {
    const now = at("2026-11-05T12:00:00Z");
    expect(iso(newestSlot(DAILY, at("2026-11-02T00:00:00Z"), now))).toBe(
      "2026-11-05T09:00:00.000Z",
    );
    expect(iso(newestSlot(DAILY, at("2026-11-05T10:00:00Z"), now))).toBeNull();
    // A stored slot older than a week walks from a week ago.
    expect(iso(newestSlot(DAILY, at("2026-09-01T00:00:00Z"), now))).toBe(
      "2026-11-05T09:00:00.000Z",
    );
    const ny = DateTime.zoneMakeNamedUnsafe("America/New_York");
    const inNy = (text: string) => DateTime.makeZonedUnsafe(Date.parse(text), { timeZone: ny });
    // 09:00 New York is 13:00Z on 2026-10-31 (EDT) and 14:00Z on 2026-11-02 (EST).
    expect(iso(newestSlot(DAILY, inNy("2026-10-31T12:00:00Z"), inNy("2026-11-02T17:00:00Z")))).toBe(
      "2026-11-02T14:00:00.000Z",
    );
  });

  it("respects weekdays", () => {
    const mondays = { type: "fixed_time", timeOfDay: "09:00", weekdays: [1] } as const;
    // 2026-11-04 is a Wednesday.
    const now = at("2026-11-04T12:00:00Z");
    expect(iso(newestSlot(mondays, at("2026-11-01T12:00:00Z"), now))).toBe(
      "2026-11-02T09:00:00.000Z",
    );
    expect(
      isMissedUnderCatchUp({
        schedule: mondays,
        dueAt: at("2026-11-02T09:00:00Z"),
        now,
        windowMs: 3 * 86_400_000,
      }),
    ).toBe(false);
    expect(
      isMissedUnderCatchUp({
        schedule: mondays,
        dueAt: at("2026-11-02T09:00:00Z"),
        now,
        windowMs: 12 * HOUR,
      }),
    ).toBe(true);
  });
});

describe("a late firing", () => {
  const late = (now: string, windowMs = 12 * HOUR, due = "2026-11-05T09:00:00Z") =>
    isMissedUnderCatchUp({ schedule: DAILY, dueAt: at(due), now: at(now), windowMs });

  it("runs 3h late inside 12h, skips 13h late, and leaves on time to upstream", () => {
    expect(late("2026-11-05T12:00:00Z")).toBe(false);
    expect(late("2026-11-05T22:00:00Z")).toBe(true);
    expect(late("2026-11-05T09:05:00Z", 10 * 60_000)).toBe(false);
  });

  it("judges several missed slots by the newest", () => {
    expect(late("2026-11-05T12:00:00Z", 12 * HOUR, "2026-11-02T09:00:00Z")).toBe(false);
    expect(late("2026-11-05T08:00:00Z", 12 * HOUR, "2026-11-02T09:00:00Z")).toBe(true);
  });

  it("leaves other schedules to upstream", () => {
    expect(
      isMissedUnderCatchUp({
        schedule: { type: "interval", everyMs: HOUR },
        dueAt: at("2026-11-05T09:00:00Z"),
        now: at("2026-11-06T12:00:00Z"),
        windowMs: 12 * HOUR,
      }),
    ).toBe(false);
  });
});

describe("a zoned schedule an offset off", () => {
  it("knows a stored schedule is out of date only when it still follows the file's text", () => {
    const meta = {
      scheduleText: "daily at 05:00 America/New_York",
      scheduleTimezone: "America/New_York",
      compiledSchedule: daily("09:00"),
    };
    const task = { title: "zoned", schedule: daily("09:00") };
    const nov = Date.parse("2026-11-05T12:00:00Z");
    expect(recompiledSchedule(task, meta, "UTC", nov)).toEqual(daily("10:00"));
    expect(recompiledSchedule(task, meta, "UTC", Date.parse("2026-10-20T12:00:00Z"))).toBeNull();
    // Edited outside the file: the text no longer describes it.
    expect(recompiledSchedule({ ...task, schedule: daily("07:00") }, meta, "UTC", nov)).toBeNull();
    expect(recompiledSchedule(task, { ...meta, scheduleTimezone: null }, "UTC", nov)).toBeNull();
  });

  // The re-save after the change, on a UTC server (zm-eakh.16.38).
  const place = (text: string, lastRun: string, now: string, windowMs = 10 * 60_000) => {
    const placed = placeRecompiledRun({
      text,
      name: "zoned",
      localZone: "UTC",
      nowMs: Date.parse(now),
      lastRunAtMs: Date.parse(lastRun),
      createdAtMs: Date.parse("2026-01-01T00:00:00Z"),
      windowMs,
    });
    return placed === null ? null : DateTime.formatIso(DateTime.makeUnsafe(placed));
  };

  it.each([
    // 23:30 New York ran 03:30Z (EDT) on Nov 1; the re-save at its midnight is not due at 04:30Z.
    [
      "daily at 23:30 America/New_York",
      "2026-11-01T03:30:00Z",
      "2026-11-01T04:00:00Z",
      "2026-11-02T04:30:00.000Z",
    ],
    // 00:30 New York ran 04:30Z, an hour early, on Nov 2: that is the day's run.
    [
      "daily at 00:30 America/New_York",
      "2026-11-02T04:30:00Z",
      "2026-11-02T05:00:00Z",
      "2026-11-03T05:30:00.000Z",
    ],
    // Spring forward: 09:00 New York moves from 14:00Z to 13:00Z on Mar 8.
    [
      "daily at 09:00 America/New_York",
      "2026-03-07T14:00:00Z",
      "2026-03-08T05:00:00Z",
      "2026-03-08T13:00:00.000Z",
    ],
    [
      "weekly on sunday at 09:00 America/New_York",
      "2026-03-01T14:00:00Z",
      "2026-03-08T05:00:00Z",
      "2026-03-08T13:00:00.000Z",
    ],
  ] as const)("runs %s once on its changeover day", (text, lastRun, now, next) => {
    expect(place(text, lastRun, now)).toBe(next);
  });

  it("keeps an outage's missed slot inside the window, and skips it past the window", () => {
    // Down from before 09:00 New York on Nov 1 (14:00Z, EST) until 16:00Z.
    const text = "daily at 09:00 America/New_York";
    expect(place(text, "2026-10-31T13:00:00Z", "2026-11-01T16:00:00Z", 12 * HOUR)).toBe(
      "2026-11-01T14:00:00.000Z",
    );
    expect(place(text, "2026-10-31T13:00:00Z", "2026-11-01T16:00:00Z")).toBe(
      "2026-11-02T14:00:00.000Z",
    );
    // The old offset already ran it at 13:05Z: not again.
    expect(place(text, "2026-11-01T13:05:00Z", "2026-11-01T16:00:00Z", 12 * HOUR)).toBe(
      "2026-11-02T14:00:00.000Z",
    );
  });
});
