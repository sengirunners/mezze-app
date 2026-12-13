import { describe, expect, it } from "@effect/vitest";
import type { ScheduledTaskSchedule } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { lateAgainst, offlineRetryAt } from "./offline.ts";

const at = (day: number, hour: number, minute: number) =>
  DateTime.makeZonedUnsafe(
    { year: 2026, month: 7, day, hour, minute, second: 0, millisecond: 0 },
    { timeZone: "America/Los_Angeles", adjustForTimeZone: true },
  );
const iso = (day: number, hour: number, minute: number) =>
  DateTime.formatIso(at(day, hour, minute));
const daily: ScheduledTaskSchedule = { type: "fixed_time", timeOfDay: "09:00" };
const offline = "API Error: Can't reach the API server (ENOTFOUND)";

describe("offline scheduled-run retries", () => {
  it.each([
    {
      name: "first failure waits five minutes",
      now: at(1, 9, 3),
      due: iso(1, 9, 0),
      want: iso(1, 9, 8),
    },
    {
      name: "a retry waits as long as the outage",
      now: at(1, 9, 25),
      due: iso(1, 9, 8),
      want: iso(1, 9, 50),
    },
    { name: "waits at most an hour", now: at(1, 12, 0), due: iso(1, 11, 0), want: iso(1, 13, 0) },
    { name: "gives up after twelve hours", now: at(1, 21, 0), due: iso(1, 20, 0), want: null },
    {
      name: "a one-time run backs off from its time",
      schedule: { type: "once", runAt: iso(1, 9, 0) },
      now: at(1, 9, 40),
      due: iso(1, 9, 20),
      want: iso(1, 10, 20),
    },
    {
      name: "an interval does not retry",
      schedule: { type: "interval", everyMs: 3_600_000 },
      now: at(1, 9, 3),
      due: iso(1, 9, 0),
      want: null,
    },
    {
      name: "a manual run does not retry",
      trigger: "manual",
      now: at(1, 9, 3),
      due: iso(1, 9, 0),
      want: null,
    },
    {
      name: "another error does not retry",
      error: "Weekly usage limit reached",
      now: at(1, 9, 3),
      due: iso(1, 9, 0),
      want: null,
    },
    {
      name: "a paused task does not retry",
      enabled: false,
      now: at(1, 9, 3),
      due: iso(1, 9, 0),
      want: null,
    },
  ] as const)("$name", (row) => {
    const schedule: ScheduledTaskSchedule = "schedule" in row ? row.schedule : daily;
    expect(
      offlineRetryAt({
        task: { enabled: "enabled" in row ? row.enabled : true, schedule },
        trigger: "trigger" in row ? row.trigger : "scheduled",
        dueAt: row.due,
        error: "error" in row ? row.error : offline,
        now: row.now,
      }),
    ).toBe(row.want);
  });

  it.each([
    {
      name: "a regular due time is judged as itself",
      due: at(1, 9, 0),
      now: at(1, 9, 30),
      want: iso(1, 9, 0),
    },
    { name: "a retry runs late", due: at(1, 9, 20), now: at(1, 10, 30), want: null },
    {
      name: "a retry a later occurrence overtook is judged by it",
      due: at(1, 9, 20),
      now: at(2, 9, 30),
      want: iso(2, 9, 0),
    },
    {
      name: "a retry still pending when retries gave up is judged by its own time",
      due: at(1, 20, 49),
      now: at(2, 8, 55),
      want: iso(1, 20, 49),
    },
  ])("$name", (row) => {
    const late = lateAgainst(daily, row.due, row.now);
    expect(late === null ? null : DateTime.formatIso(late)).toBe(row.want);
  });
});
