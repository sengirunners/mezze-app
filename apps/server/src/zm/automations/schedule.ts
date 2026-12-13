/**
 * Compiles an automation's `on.schedule` (gh aw's shorthand, or cron, each with an optional
 * IANA zone) into the interval or time-of-day schedule upstream's scheduler runs. Upstream reads
 * times of day in the server's zone, so a time in another zone is converted for today; the
 * automations loop recompiles when an offset changes (DST).
 */
import type { ScheduledTaskSchedule } from "@t3tools/contracts";

export type CompiledSchedule =
  | { readonly type: "interval"; readonly everyMs: number }
  | {
      readonly type: "fixed_time";
      readonly timeOfDay: string;
      readonly weekdays?: ReadonlyArray<number>;
    };

export type CompileResult =
  | { readonly ok: true; readonly schedule: CompiledSchedule; readonly timezone: string | null }
  | { readonly ok: false; readonly error: string };

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

const weekdayOf = (word: string): number | undefined => {
  const lower = word.toLowerCase();
  const index = WEEKDAYS.findIndex((day) => day === lower || day.slice(0, 3) === lower);
  return index === -1 ? undefined : index;
};

const UNIT_MS: Readonly<Record<string, number>> = {
  s: 1_000,
  sec: 1_000,
  secs: 1_000,
  second: 1_000,
  seconds: 1_000,
  m: 60_000,
  min: 60_000,
  mins: 60_000,
  minute: 60_000,
  minutes: 60_000,
  h: 3_600_000,
  hr: 3_600_000,
  hrs: 3_600_000,
  hour: 3_600_000,
  hours: 3_600_000,
  d: 86_400_000,
  day: 86_400_000,
  days: 86_400_000,
};

/** A duration such as `12h`, `90 minutes` or `1d`, in milliseconds; undefined when unreadable. */
export const parseDuration = (text: string): number | undefined => {
  const match = /^(\d+)\s*([a-z]+)$/i.exec(text.trim());
  if (match === null) return undefined;
  const unit = UNIT_MS[(match[2] ?? "").toLowerCase()];
  return unit === undefined ? undefined : Number(match[1]) * unit;
};

const isZone = (zone: string) => {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone !== "";
  } catch {
    return false;
  }
};

/** `UTC`, `utc-5` or an IANA name; Intl names fixed offsets Etc/GMT with the sign flipped. */
const zoneOf = (token: string): string | undefined => {
  const offset = /^(?:utc|gmt)([+-]\d{1,2})?$/i.exec(token);
  if (offset !== null) {
    if (offset[1] === undefined) return "UTC";
    const hours = Number(offset[1]);
    if (Math.abs(hours) > 14) return undefined;
    return hours === 0 ? "UTC" : `Etc/GMT${hours > 0 ? "-" : "+"}${Math.abs(hours)}`;
  }
  return token.includes("/") && isZone(token) ? token : undefined;
};

interface Wall {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
}

const wallIn = (ms: number, zone: string): Wall => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(ms);
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value);
  return {
    year: part("year"),
    month: part("month"),
    day: part("day"),
    hour: part("hour"),
    minute: part("minute"),
  };
};

const utcOf = (wall: Wall) => Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);

/** The instant a wall time in `zone` names (a time a spring-forward skips lands an hour off). */
const instantOf = (wanted: Wall, zone: string) => {
  let instant = utcOf(wanted);
  for (let pass = 0; pass < 2; pass += 1) {
    instant -= utcOf(wallIn(instant, zone)) - utcOf(wanted);
  }
  return instant;
};

/** Today's `hour:minute` in `from`, as a time of day in `to` and how many days it moved. */
const convertTime = (
  hour: number,
  minute: number,
  from: string,
  to: string,
  nowMs: number,
): { readonly hour: number; readonly minute: number; readonly dayShift: number } => {
  if (from === to) return { hour, minute, dayShift: 0 };
  const today = wallIn(nowMs, from);
  const there = wallIn(instantOf({ ...today, hour, minute }, from), to);
  const dayShift = Math.round(
    (Date.UTC(there.year, there.month - 1, there.day) -
      Date.UTC(today.year, today.month - 1, today.day)) /
      86_400_000,
  );
  return { hour: there.hour, minute: there.minute, dayShift };
};

/** FNV-1a: a stable spread so many "around" jobs do not all start on the same minute. */
const spread = (name: string, range: number) => {
  let hash = 0x811c9dc5;
  for (const char of name) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % range;
};

const parseTime = (text: string): { hour: number; minute: number } | undefined => {
  const match = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(text.trim());
  if (match === null) return undefined;
  let hour = Number(match[1]);
  const minute = match[2] === undefined ? 0 : Number(match[2]);
  const meridiem = match[3]?.toLowerCase();
  if (meridiem !== undefined) {
    if (hour < 1 || hour > 12) return undefined;
    hour = (hour % 12) + (meridiem === "pm" ? 12 : 0);
  } else if (match[2] === undefined) {
    return undefined;
  }
  return hour <= 23 && minute <= 59 ? { hour, minute } : undefined;
};

const pad = (value: number) => String(value).padStart(2, "0");

/** A time of day as the text names it: weekdays and wall time in `zone` (null: the server's). */
interface WallRule {
  readonly type: "wall";
  readonly hour: number;
  readonly minute: number;
  readonly weekdays: ReadonlyArray<number> | undefined;
}

type Rule = WallRule | { readonly type: "interval"; readonly everyMs: number };

const fixedTime = (
  rule: WallRule,
  zone: string | null,
  localZone: string,
  nowMs: number,
): CompiledSchedule => {
  const converted = convertTime(rule.hour, rule.minute, zone ?? localZone, localZone, nowMs);
  const weekdays = rule.weekdays
    ?.map((day) => (((day + converted.dayShift) % 7) + 7) % 7)
    .toSorted((left, right) => left - right);
  return {
    type: "fixed_time",
    timeOfDay: `${pad(converted.hour)}:${pad(converted.minute)}`,
    ...(weekdays === undefined ? {} : { weekdays }),
  };
};

const cronField = (field: string, min: number, max: number): number[] | "*" | undefined => {
  if (field === "*") return "*";
  const values = new Set<number>();
  for (const part of field.split(",")) {
    const range = /^(\w+)(?:-(\w+))?$/.exec(part);
    if (range === null) return undefined;
    const start = Number.isInteger(Number(range[1])) ? Number(range[1]) : weekdayOf(range[1] ?? "");
    const end =
      range[2] === undefined
        ? start
        : Number.isInteger(Number(range[2]))
          ? Number(range[2])
          : weekdayOf(range[2]);
    if (start === undefined || end === undefined || start < min || end > max || start > end) {
      return undefined;
    }
    for (let value = start; value <= end; value += 1) values.add(value);
  }
  return [...values];
};

const readCron = (fields: ReadonlyArray<string>): Rule | string => {
  const [minute = "", hour = "", dayOfMonth = "", month = "", dayOfWeek = ""] = fields;
  const unsupported = `Cron "${fields.join(" ")}" can't run here yet: use "M H * * DOW" or "*/N * * * *".`;
  const everyMinutes = /^\*\/(\d+)$/.exec(minute);
  if (
    everyMinutes !== null &&
    hour === "*" &&
    dayOfMonth === "*" &&
    month === "*" &&
    dayOfWeek === "*"
  ) {
    return { type: "interval", everyMs: Number(everyMinutes[1]) * 60_000 };
  }
  const minutes = cronField(minute, 0, 59);
  const hours = cronField(hour, 0, 23);
  const days = cronField(dayOfWeek, 0, 7);
  if (
    dayOfMonth !== "*" ||
    month !== "*" ||
    !Array.isArray(minutes) ||
    !Array.isArray(hours) ||
    minutes.length !== 1 ||
    hours.length !== 1 ||
    days === undefined
  ) {
    return unsupported;
  }
  return {
    type: "wall",
    hour: hours[0] ?? 0,
    minute: minutes[0] ?? 0,
    weekdays: days === "*" ? undefined : [...new Set(days.map((day) => day % 7))],
  };
};

type ReadResult =
  | { readonly ok: true; readonly rule: Rule; readonly zone: string | null }
  | { readonly ok: false; readonly error: string };

/** `name` seeds the spread for `around` and for schedules with no time. */
const readSchedule = (text: string, name: string): ReadResult => {
  const tokens = text.trim().split(/\s+/);
  const last = tokens.at(-1) ?? "";
  const zone = tokens.length > 1 ? (zoneOf(last) ?? null) : null;
  if (zone !== null) tokens.pop();
  const fail = (error: string): ReadResult => ({ ok: false, error });
  const done = (rule: Rule): ReadResult => ({ ok: true, rule, zone });

  if (
    tokens.length === 5 &&
    tokens.every((token) => /^[\w*,/-]+$/.test(token)) &&
    /[\d*]/.test(tokens[0] ?? "")
  ) {
    const rule = readCron(tokens);
    return typeof rule === "string" ? fail(rule) : done(rule);
  }

  const phrase = tokens.join(" ").toLowerCase();
  if (phrase === "hourly") return done({ type: "interval", everyMs: 3_600_000 });
  const every = /^every (\d+)\s*([a-z]+)$/.exec(phrase);
  if (every !== null) {
    const unit = UNIT_MS[every[2] ?? ""];
    if (unit === undefined) return fail(`Unknown unit "${every[2]}" in "${text}".`);
    return done({ type: "interval", everyMs: Number(every[1]) * unit });
  }

  const shape =
    /^(daily on weekdays|weekdays|daily|weekly(?: on ([a-z, ]+?))?)(?: (at|around) (.+))?$/.exec(
      phrase,
    );
  if (shape === null) {
    return fail(
      `Can't read schedule "${text}". Try "daily around 05:00 America/Los_Angeles", "weekly on monday at 9:00", "every 2h" or a cron line.`,
    );
  }
  const [, kind = "", dayList, word, timeText] = shape;
  let weekdays: number[] | undefined;
  if (kind === "weekdays" || kind === "daily on weekdays") weekdays = [1, 2, 3, 4, 5];
  else if (kind.startsWith("weekly")) {
    if (dayList === undefined) weekdays = [spread(name, 7)];
    else {
      const days = dayList.split(/[\s,]+/).filter((day) => day.length > 0 && day !== "and");
      const parsed = days.map(weekdayOf);
      if (parsed.some((day) => day === undefined)) return fail(`Unknown weekday in "${text}".`);
      weekdays = parsed as number[];
    }
  }
  let time: { hour: number; minute: number };
  if (timeText === undefined) {
    // gh aw scatters a bare "daily" across the day; keep it stable per task.
    const minuteOfDay = spread(name, 24 * 60);
    time = { hour: Math.floor(minuteOfDay / 60), minute: minuteOfDay % 60 };
  } else {
    const parsed = parseTime(timeText);
    if (parsed === undefined) return fail(`Can't read the time "${timeText}" in "${text}".`);
    time = parsed;
    if (word === "around") {
      const minuteOfDay = Math.min(
        24 * 60 - 1,
        Math.max(0, parsed.hour * 60 + parsed.minute + spread(name, 31) - 15),
      );
      time = { hour: Math.floor(minuteOfDay / 60), minute: minuteOfDay % 60 };
    }
  }
  return done({ type: "wall", ...time, weekdays });
};

/**
 * `name` seeds the spread for `around` and for schedules with no time; `localZone` is the zone
 * upstream's scheduler reads times of day in.
 */
export const compileSchedule = (
  text: string,
  context: { readonly name: string; readonly localZone: string; readonly nowMs: number },
): CompileResult => {
  const read = readSchedule(text, context.name);
  if (!read.ok) return read;
  const { rule, zone } = read;
  return {
    ok: true,
    schedule:
      rule.type === "interval" ? rule : fixedTime(rule, zone, context.localZone, context.nowMs),
    timezone: zone,
  };
};

/**
 * The first time after `fromMs` a time-of-day text names, read in its own zone (the server's when
 * it names none), or null for any other schedule. Unlike the compiled schedule, which is converted
 * for one day, this stays right across an offset change (DST).
 */
export const slotAfter = (
  text: string,
  context: { readonly name: string; readonly localZone: string },
  fromMs: number,
): number | null => {
  const read = readSchedule(text, context.name);
  if (!read.ok || read.rule.type !== "wall") return null;
  const { rule } = read;
  const zone = read.zone ?? context.localZone;
  const start = wallIn(fromMs, zone);
  for (let offset = 0; offset <= 8; offset += 1) {
    const midnight = Date.UTC(start.year, start.month - 1, start.day + offset);
    // 1970-01-01 was a Thursday.
    const weekday = (Math.floor(midnight / 86_400_000) + 4) % 7;
    if (rule.weekdays !== undefined && !rule.weekdays.includes(weekday)) continue;
    const day = wallIn(midnight, "UTC");
    const at = instantOf({ ...day, hour: rule.hour, minute: rule.minute }, zone);
    if (at > fromMs) return at;
  }
  return null;
};

/** Text for a schedule saved without one (in the UI or by `schedule_task`), in the server's zone. */
export const describeSchedule = (schedule: ScheduledTaskSchedule): string | null => {
  switch (schedule.type) {
    case "interval": {
      const { everyMs } = schedule;
      if (everyMs === 3_600_000) return "hourly";
      if (everyMs % 86_400_000 === 0) return `every ${everyMs / 86_400_000}d`;
      if (everyMs % 3_600_000 === 0) return `every ${everyMs / 3_600_000}h`;
      if (everyMs % 60_000 === 0) return `every ${everyMs / 60_000}m`;
      return `every ${Math.round(everyMs / 1000)}s`;
    }
    case "fixed_time": {
      const days = schedule.weekdays;
      const at = `at ${schedule.timeOfDay}`;
      if (days === undefined || days.length === 7) return `daily ${at}`;
      if (days.length === 5 && [1, 2, 3, 4, 5].every((day) => days.includes(day))) {
        return `weekdays ${at}`;
      }
      return `weekly on ${days.map((day) => WEEKDAYS[day]).join(", ")} ${at}`;
    }
    case "once":
      return `once at ${schedule.runAt}`;
    case "webhook":
      return null;
  }
};

/** `once at <ISO>`: upstream's one-time run, kept so such tasks survive the file round trip. */
export const parseOnce = (text: string): string | undefined =>
  /^once at (\S+)$/i.exec(text.trim())?.[1];
