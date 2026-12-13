// The automations list's shape, shared by web and mobile (zm-eakh.16.8): Needs you first, then
// groups by purpose (the first label), desk, project or where a job runs, with families folded.
import { type AutomationRun, type AutomationSummary, NOOP_STREAK_SHOW } from "./automations.ts";

const title = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

export const PURPOSES = ["tests", "watchdogs", "agents", "upkeep", "business"] as const;
/** Always-on daemons: listed apart with their health only. */
export const SERVICES_LABEL = "services";

export type GroupBy = "purpose" | "desk" | "project" | "runsOn";

/** The group of jobs whose file names no desk; it sorts last. */
export const NO_DESK = "";

/** A desk's slug as its title: `sengi-marketing` is "Sengi marketing". */
export const deskTitle = (desk: string) =>
  desk === NO_DESK ? "No desk" : title(desk.replace(/-/g, " "));

/** A task joined with its automation summary; the client supplies the upstream fields. */
export interface AutomationItem {
  readonly taskId: string;
  readonly title: string;
  readonly enabled: boolean;
  /** A one-time schedule: disabled after it runs, which is done, not paused. */
  readonly once: boolean;
  readonly projectName: string;
  readonly blockedByPolicy: string | null;
  readonly summary: AutomationSummary;
}

export type AutomationEntry =
  | { readonly kind: "task"; readonly item: AutomationItem }
  | {
      readonly kind: "family";
      readonly family: string;
      readonly items: ReadonlyArray<AutomationItem>;
      readonly rollup: string;
    };

export interface AutomationGroup {
  readonly key: string;
  readonly title: string;
  readonly count: number;
  readonly rollup: string;
  readonly entries: ReadonlyArray<AutomationEntry>;
}

export interface AutomationList {
  readonly needsYou: ReadonlyArray<AutomationItem>;
  readonly groups: ReadonlyArray<AutomationGroup>;
  readonly services: ReadonlyArray<AutomationItem>;
  /** Every label in use, for the filter. */
  readonly labels: ReadonlyArray<string>;
}

const firstLabel = (item: AutomationItem) => item.summary.labels[0]?.toLowerCase();

/**
 * Failing, auto-paused, a one-time job that failed, or blocked while on. A person's pause is not,
 * whatever failed before it, and neither is a one-time job that finished.
 */
export const inTrouble = (item: AutomationItem) =>
  (item.enabled && item.blockedByPolicy !== null) ||
  item.summary.autoPausedAt !== null ||
  (item.summary.failureStreak > 0 && (item.enabled || item.once));

/**
 * Who is on a job in trouble: a fix agent working on it, the bead its red reports to, a live
 * bead holding its failure, or an ask waiting on a person.
 */
export type Attention =
  | { readonly kind: "fixing"; readonly threadId: string }
  | { readonly kind: "reporting"; readonly work: string }
  | { readonly kind: "held"; readonly work: string }
  | { readonly kind: "asked"; readonly askId: string }
  | null;

export const attentionOf = (item: AutomationItem): Attention => {
  const { fixThreadId, reportingTo, heldBy, askId } = item.summary;
  if (fixThreadId != null) return { kind: "fixing", threadId: fixThreadId };
  if (reportingTo != null) return { kind: "reporting", work: reportingTo };
  if (heldBy != null) return { kind: "held", work: heldBy };
  if (askId != null) return { kind: "asked", askId };
  return null;
};

/** In trouble with nobody on it, or a fix agent at work: a bead or an open ask owns the rest. */
const needsYou = (item: AutomationItem) => {
  if (!inTrouble(item)) return false;
  const attention = attentionOf(item);
  return attention === null || attention.kind === "fixing";
};

const lastFinished = (item: AutomationItem): AutomationRun | undefined =>
  item.summary.runs.find((run) => run.status !== "running" && run.status !== "skipped");

const isGreen = (item: AutomationItem) => {
  const last = lastFinished(item);
  return last === undefined || last.status === "succeeded";
};

/** "PR gates 7/8" when some sibling's last run failed, else "PR gates green". */
const familyRollup = (family: string, items: ReadonlyArray<AutomationItem>) => {
  const green = items.filter(isGreen).length;
  return green === items.length ? `${family} green` : `${family} ${green}/${items.length}`;
};

const groupRollup = (entries: ReadonlyArray<AutomationEntry>) => {
  const parts = entries.flatMap((entry) => (entry.kind === "family" ? [entry.rollup] : []));
  const loose = entries.flatMap((entry) => (entry.kind === "task" ? [entry.item] : []));
  const running = loose.filter((item) => item.summary.runs[0]?.status === "running").length;
  const failing = loose.filter((item) => !isGreen(item)).length;
  if (loose.length > 0) {
    parts.push(
      failing > 0
        ? `${failing} of ${loose.length} failing`
        : `${loose.length} ${loose.length === 1 ? "job" : "jobs"} green`,
    );
  }
  if (running > 0) parts.push(`${running} running`);
  return parts.length > 3 ? `${parts.slice(0, 3).join(" · ")} · …` : parts.join(" · ");
};

const foldFamilies = (items: ReadonlyArray<AutomationItem>): AutomationEntry[] => {
  const entries: AutomationEntry[] = [];
  const families = new Map<string, AutomationItem[]>();
  for (const item of items) {
    const family = item.summary.family;
    if (family === null) {
      entries.push({ kind: "task", item });
      continue;
    }
    const siblings = families.get(family);
    if (siblings === undefined) {
      const created = [item];
      families.set(family, created);
      // Placeholder in the family's first position; filled in below.
      entries.push({ kind: "family", family, items: created, rollup: "" });
    } else siblings.push(item);
  }
  return entries.map((entry) =>
    entry.kind === "family"
      ? entry.items.length === 1
        ? { kind: "task", item: entry.items[0] as AutomationItem }
        : { ...entry, rollup: familyRollup(entry.family, entry.items) }
      : entry,
  );
};

const groupKey = (item: AutomationItem, groupBy: GroupBy) => {
  switch (groupBy) {
    case "purpose": {
      const label = firstLabel(item);
      return label !== undefined && (PURPOSES as ReadonlyArray<string>).includes(label)
        ? label
        : "other";
    }
    case "desk":
      return item.summary.desk ?? NO_DESK;
    case "project":
      return item.projectName;
    case "runsOn":
      return item.summary.target ?? "this";
  }
};

const groupTitle = (key: string, groupBy: GroupBy) =>
  groupBy === "purpose"
    ? title(key)
    : groupBy === "desk"
      ? deskTitle(key)
      : groupBy === "runsOn"
        ? key === "this"
          ? "This environment"
          : key
        : key;

const byTitle = (left: AutomationItem, right: AutomationItem) =>
  left.title.localeCompare(right.title);

// The phone imports this, and Hermes has no Array#toSorted: sort fresh copies instead.
export const buildAutomationList = (
  items: ReadonlyArray<AutomationItem>,
  options: { readonly groupBy: GroupBy; readonly label: string | null },
): AutomationList => {
  const labels = [...new Set(items.flatMap((item) => item.summary.labels))].sort();
  const shown = items
    .filter((item) => options.label === null || item.summary.labels.includes(options.label))
    .sort(byTitle);
  const services = shown.filter((item) => firstLabel(item) === SERVICES_LABEL);
  const jobs = shown.filter((item) => firstLabel(item) !== SERVICES_LABEL);
  const grouped = new Map<string, AutomationItem[]>();
  for (const item of jobs.filter((job) => !needsYou(job))) {
    const key = groupKey(item, options.groupBy);
    grouped.set(key, [...(grouped.get(key) ?? []), item]);
  }
  const order = (key: string) =>
    options.groupBy === "purpose"
      ? key === "other"
        ? PURPOSES.length
        : PURPOSES.indexOf(key as (typeof PURPOSES)[number])
      : options.groupBy === "desk" && key === NO_DESK
        ? 1
        : 0;
  const groups = [...grouped]
    .sort(([left], [right]) => order(left) - order(right) || left.localeCompare(right))
    .map(([key, members]) => {
      const entries = foldFamilies(members);
      return {
        key,
        title: groupTitle(key, options.groupBy),
        count: members.length,
        rollup: groupRollup(entries),
        entries,
      };
    });
  return { needsYou: jobs.filter(needsYou), groups, services, labels };
};

/** The newest digest in a line, for a row; null when the job keeps none. */
export const describeDigest = (item: AutomationItem): string | null => {
  const digest = item.summary.digest;
  if (digest === null) return null;
  const counts = [
    `${digest.runs} ${digest.runs === 1 ? "run" : "runs"}`,
    digest.failures > 0 ? `${digest.failures} failed` : null,
    digest.noOps > 0 ? `${digest.noOps} found nothing` : null,
  ].filter(Boolean);
  return `Digest: ${digest.changed} (${counts.join(", ")})`;
};

// Plain words for people who don't read cron (zm-eakh.16.31). Each falls back to the text as
// written when it doesn't recognise it, so nothing a person wrote is ever hidden.

const DAY_NAMES: Record<string, string> = {
  sun: "Sunday",
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
};

/** A date and time in the reader's zone, such as `Sat, Nov 8 at 10:15 PM`. */
export const plainDateTime = (iso: string, timeZone?: string): string | null => {
  // oxlint-disable-next-line effecttsgo/global-date -- a clock label for a list row, outside Effect.
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const zone = timeZone === undefined ? {} : { timeZone };
  const day = date.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...zone,
  });
  const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", ...zone });
  return `${day} at ${time}`;
};

/** A trailing time zone token, as the server reads one: `America/Los_Angeles`, `UTC`. */
export const splitZone = (
  text: string,
): { readonly rest: string; readonly zone: string | null } => {
  const tokens = text.trim().split(/\s+/);
  const last = tokens.at(-1) ?? "";
  if (tokens.length > 1 && (/^[A-Za-z]+\/[A-Za-z_/+-]+$/.test(last) || /^(UTC|GMT)$/i.test(last))) {
    return { rest: tokens.slice(0, -1).join(" "), zone: last };
  }
  return { rest: tokens.join(" "), zone: null };
};

/** `America/Los_Angeles` as `Los Angeles time`. */
const zoneLabel = (zone: string) =>
  /^(UTC|GMT)$/i.test(zone) ? "UTC" : `${(zone.split("/").at(-1) ?? zone).replace(/_/g, " ")} time`;

/** `9:00`, `17:30` or `9am` as `9:00 AM`, as the server's parseTime reads them. */
const clock = (text: string): string | null => {
  const match = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(text.trim());
  if (match === null) return null;
  let hour = Number(match[1]);
  const minute = match[2] ?? "00";
  const meridiem = match[3]?.toLowerCase();
  if (meridiem !== undefined) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (meridiem === "pm" ? 12 : 0);
  } else if (match[2] === undefined) return null;
  if (hour > 23 || Number(minute) > 59) return null;
  return `${hour % 12 === 0 ? 12 : hour % 12}:${minute} ${hour < 12 ? "AM" : "PM"}`;
};

const UNIT_WORDS: Record<string, readonly [string, string]> = {
  s: ["second", "seconds"],
  m: ["minute", "minutes"],
  h: ["hour", "hours"],
  d: ["day", "days"],
  w: ["week", "weeks"],
};

const readerZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * When a job runs, as a sentence: `every day at 5:45 AM`, `once, Sat, Nov 8 at 10:15 PM`,
 * `when another app sends it a message`. A time with no zone is in the server's zone, so it
 * says whose clock when that differs from the reader's. Anything unrecognised shows as written.
 */
export const plainSchedule = (
  summary: Pick<AutomationSummary, "scheduleText" | "action">,
  options: { readonly timeZone?: string; readonly serverZone?: string | undefined } = {},
): string => {
  const text = summary.scheduleText?.trim() ?? "";
  if (text === "") {
    return summary.action === "report"
      ? "whenever another job reports in"
      : "when another app sends it a message";
  }
  const once = /^once at (\S+)$/i.exec(text);
  if (once !== null) {
    const when = plainDateTime(once[1] as string, options.timeZone);
    return when === null ? text : `once, ${when}`;
  }
  const { rest, zone } = splitZone(text);
  const reader = options.timeZone ?? readerZone();
  const whose =
    zone !== null
      ? ` (${zoneLabel(zone)})`
      : options.serverZone !== undefined && options.serverZone !== reader
        ? ` (${zoneLabel(options.serverZone)})`
        : "";
  const tokens = rest.split(" ");
  if (tokens.length === 5 && tokens.every((token) => /^[\w*,/-]+$/.test(token))) {
    return `on a custom schedule${whose}`;
  }
  const phrase = rest.toLowerCase();
  if (phrase === "hourly") return "every hour";
  const every = /^every (\d+)\s*([a-z]+)$/.exec(phrase);
  if (every !== null) {
    const unit = UNIT_WORDS[(every[2] as string).charAt(0)];
    if (unit === undefined) return text;
    const count = Number(every[1]);
    return count === 1 ? `every ${unit[0]}` : `every ${count} ${unit[1]}`;
  }
  const shape =
    /^(daily on weekdays|weekdays|daily|weekly(?: on ([a-z, ]+?))?)(?: (at|around) (.+))?$/.exec(
      phrase,
    );
  if (shape === null) return text;
  const [, kind = "", dayList, word, timeText] = shape;
  let days: string;
  if (kind === "daily") days = "every day";
  else if (kind === "weekdays" || kind === "daily on weekdays") days = "every weekday";
  else if (dayList === undefined) days = "once a week";
  else {
    const names = dayList
      .split(/[\s,]+/)
      .filter((day) => day.length > 0 && day !== "and")
      .map((day) => DAY_NAMES[day.slice(0, 3)] ?? day);
    days = `every ${
      names.length === 1
        ? names[0]
        : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] as string}`
    }`;
  }
  if (timeText === undefined) {
    if (kind === "daily") return "once a day";
    return days === "every weekday" ? "once each weekday" : days;
  }
  const at = clock(timeText);
  return at === null ? text : `${days} ${word} ${at}${whose}`;
};

/** The model a run ran on, and the engines it fell back from; null when the server didn't say. */
export const engineNote = (run: AutomationRun | undefined): string | null => {
  if (run?.engine == null) return null;
  const from = run.fellBackFrom ?? [];
  return from.length === 0
    ? `on ${run.engine}`
    : `on ${run.engine} (fell back from ${from.map((attempt) => attempt.engine).join(", ")})`;
};

/** A run's state for its tick, with what the judge read in it when it was read. */
export const runTickLabel = (run: AutomationRun): string =>
  run.outcome === "noop"
    ? `${run.status} (found nothing)`
    : run.outcome === "acted"
      ? `${run.status} (acted)`
      : run.status;

/** A quiet note for agent runs in a row that found nothing; null below NOOP_STREAK_SHOW. */
export const noopNote = (summary: AutomationSummary): string | null =>
  (summary.noopStreak ?? 0) >= NOOP_STREAK_SHOW ? `found nothing ×${summary.noopStreak}` : null;

/** Said on a row whose file has `share: off`: its desk is not to show its runs and findings. */
export const shareNote = (summary: AutomationSummary): string | null =>
  summary.share === "off" ? "Not shared" : null;

/** How the last run went, short: the run's own text stays in its history. */
export type PlainStatus = {
  readonly text: string;
  /** When the run in `text` started; null for states with no run. */
  readonly at: string | null;
  readonly tone: "ok" | "warning" | "muted";
};

export const plainStatus = (item: AutomationItem): PlainStatus => {
  if (item.blockedByPolicy !== null) {
    return { text: "Blocked by a policy on this machine", at: null, tone: "warning" };
  }
  const summary = item.summary;
  const last = summary.runs[0];
  if (!item.enabled) {
    if (summary.autoPausedAt !== null) {
      return {
        text: `Stopped after failing ${summary.failureStreak} times in a row`,
        at: null,
        tone: "warning",
      };
    }
    const done = item.once && summary.failureStreak === 0 && lastFinished(item) !== undefined;
    return { text: done ? "Done" : "Paused", at: null, tone: "muted" };
  }
  if (last === undefined) return { text: "Hasn't run yet", at: null, tone: "muted" };
  switch (last.status) {
    case "running":
      return { text: "Running now", at: null, tone: "ok" };
    case "succeeded":
      return { text: "Worked", at: last.startedAt, tone: "ok" };
    case "skipped":
      return { text: "Skipped", at: last.startedAt, tone: "muted" };
    case "expired":
    case "lost":
      return { text: "Didn't finish", at: last.startedAt, tone: "warning" };
    case "failed":
      return { text: "Failed", at: last.startedAt, tone: "warning" };
  }
};
