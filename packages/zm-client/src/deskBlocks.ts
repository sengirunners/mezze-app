// A desk's blocks and shared run rows (zm-7amz.5.5): the wire shapes a job publishes, the limits
// zm enforces (zm's validator is the authority; this one mirrors it and both run
// `fixtures/deskBlocks.cases.json`), and the pure layout the desk page draws from.

export const BLOCK_TYPES = ["stat", "series", "table", "text", "items"] as const;
export type BlockType = (typeof BLOCK_TYPES)[number];

/** Bytes unless a name says otherwise. A block and a feed are measured as compact JSON. */
export const DESK_LIMITS = {
  title: 80,
  alertText: 200,
  unit: 16,
  seriesPoints: 400,
  statPoints: 400,
  tableColumns: 8,
  tableRows: 50,
  columnTitle: 40,
  textCell: 200,
  markdown: 4096,
  items: 50,
  itemTitle: 120,
  itemNote: 200,
  url: 2048,
  block: 16 * 1024,
  feed: 64 * 1024,
  feedBlocks: 12,
  keyLength: 48,
  runsPerPost: 30,
  runId: 100,
  runLine: 300,
  engine: 100,
  install: 100,
  order: 1000,
} as const;

export const RUN_TRIGGERS = ["scheduled", "manual", "webhook", "report", "unknown"] as const;
/** A shared row is sent when the run settles, so `running` is not one of these. */
export const SHARED_RUN_STATUSES = ["succeeded", "failed", "expired", "skipped", "lost"] as const;
export const RUN_OUTCOMES = ["acted", "noop", "held"] as const;
export const ITEM_KINDS = ["link", "video", "image"] as const;
export const ALERT_LEVELS = ["warn", "act"] as const;

export interface BlockAlert {
  readonly level: (typeof ALERT_LEVELS)[number];
  readonly text: string;
  readonly ask?: string;
}

export interface SeriesPoint {
  readonly t: string;
  readonly v: number;
}

export interface BlockBase {
  readonly title: string;
  readonly as_of: string;
  readonly order?: number;
  /** A duration like `90m`, `24h` or `7d`; past it the block shows as stale. */
  readonly fresh_for?: string;
  readonly alert?: BlockAlert;
}

export interface StatBlock extends BlockBase {
  readonly type: "stat";
  readonly value: number;
  readonly unit?: string;
  readonly target?: number;
  /** The kept history, oldest first. zm adds it to what it answers; a home need not send it. */
  readonly points?: ReadonlyArray<SeriesPoint>;
}

export interface SeriesBlock extends BlockBase {
  readonly type: "series";
  readonly points: ReadonlyArray<SeriesPoint>;
  readonly unit?: string;
  /** `line` unless the job asks for bars. */
  readonly chart?: "line" | "bar";
}

export type TableCell = string | number;

export interface TableBlock extends BlockBase {
  readonly type: "table";
  readonly columns: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<ReadonlyArray<TableCell>>;
}

export interface TextBlock extends BlockBase {
  readonly type: "text";
  readonly markdown: string;
}

export interface FeedItem {
  readonly title: string;
  readonly url: string;
  readonly at: string;
  readonly kind: (typeof ITEM_KINDS)[number];
  readonly note?: string;
  /** The publisher's own id for the item; one is made from the link when the desk drops its query. */
  readonly key?: string;
}

export interface ItemsBlock extends BlockBase {
  readonly type: "items";
  readonly items: ReadonlyArray<FeedItem>;
}

export type DeskBlock = StatBlock | SeriesBlock | TableBlock | TextBlock | ItemsBlock;

/** `PUT /v0/automations/{id}/feed`: a named key is replaced, `null` removes it. */
export interface FeedPost {
  readonly install: string;
  readonly as_of: string;
  readonly blocks: Readonly<Record<string, DeskBlock | null>>;
}

/** A shared run row: never a prompt, a transcript, a thread id or raw error text. */
export interface SharedRun {
  readonly id: string;
  readonly trigger: (typeof RUN_TRIGGERS)[number];
  readonly status: (typeof SHARED_RUN_STATUSES)[number];
  readonly started_at: string;
  readonly ended_at: string;
  readonly result?: string;
  /** A plain sentence; failed runs only. */
  readonly reason?: string;
  readonly url?: string;
  readonly outcome?: (typeof RUN_OUTCOMES)[number];
  readonly engine?: string;
}

/** `PUT /v0/automations/{id}/runs`. */
export interface RunsPost {
  readonly install: string;
  readonly runs: ReadonlyArray<SharedRun>;
}

/** Stable across zm and Z3: the shared fixture file asserts `code` and `path`. */
export type DeskErrorCode =
  | "type" // wrong JSON type
  | "required"
  | "unknown_field" // a key the shape does not have: how a prompt or thread id is refused
  | "enum"
  | "too_long" // bytes in one string
  | "too_many" // a count
  | "too_large" // compact JSON bytes of a block or feed
  | "not_one_line" // a control character in a one-line field
  | "bad_time"
  | "bad_url"
  | "bad_key"
  | "bad_duration"
  | "bad_number"
  | "shape"; // a table row that does not match the columns, a reason on a run that did not fail

export type DeskResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: DeskErrorCode; readonly path: string };

class Refusal {
  readonly code: DeskErrorCode;
  readonly path: string;
  constructor(code: DeskErrorCode, path: string) {
    this.code = code;
    this.path = path;
  }
}

const refuse = (code: DeskErrorCode, path: string): never => {
  throw new Refusal(code, path);
};

const encoder = new TextEncoder();
const byteLength = (text: string) => encoder.encode(text).length;

type Obj = Record<string, unknown>;

const isObject = (value: unknown): value is Obj =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One JSON pointer segment: `~` and `/` in a key are escaped. */
const segment = (key: string) => key.replace(/~/g, "~0").replace(/\//g, "~1");

const object = (value: unknown, path: string, allowed: ReadonlyArray<string>): Obj => {
  if (!isObject(value)) return refuse("type", path);
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) refuse("unknown_field", `${path}/${segment(key)}`);
  }
  return value;
};

const need = (source: Obj, key: string, path: string) => {
  const value = source[key];
  if (value === undefined || value === null) return refuse("required", `${path}/${key}`);
  return value;
};

/** An optional field: absent and `null` both mean not sent. */
const opt = (source: Obj, key: string) => {
  const value = source[key];
  return value === null ? undefined : value;
};

const text = (value: unknown, path: string, max: number) => {
  if (typeof value !== "string") return refuse("type", path);
  if (value.length === 0) return refuse("required", path);
  if (byteLength(value) > max) return refuse("too_long", path);
  return value;
};

// What a one-line field refuses: C0 and C1 controls, DEL, the line and paragraph separators, and
// the bidirectional overrides and isolates that can reorder what a teammate reads.
const hasControl = (value: string) => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      return true;
    }
  }
  return false;
};

const line = (value: unknown, path: string, max: number) => {
  const checked = text(value, path, max);
  if (hasControl(checked)) return refuse("not_one_line", path);
  return checked;
};

const number = (value: unknown, path: string) => {
  if (typeof value !== "number") return refuse("type", path);
  if (!Number.isFinite(value)) return refuse("bad_number", path);
  return value;
};

const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/;

const daysInMonth = (year: number, month: number) =>
  month === 2
    ? year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
      ? 29
      : 28
    : [4, 6, 9, 11].includes(month)
      ? 30
      : 31;

/** RFC 3339 with a real calendar date and clock time. */
export const isRfc3339 = (value: string) => {
  const parts = RFC3339.exec(value);
  if (parts === null) return false;
  const [year, month, day, hour, minute, second, offHour, offMinute] = parts.slice(1).map(Number);
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    second === undefined
  ) {
    return false;
  }
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false;
  if (offHour !== undefined && (offHour > 23 || (offMinute ?? 0) > 59)) return false;
  return day >= 1 && day <= daysInMonth(year, month);
};

const time = (value: unknown, path: string) => {
  if (typeof value !== "string") return refuse("type", path);
  if (!isRfc3339(value)) return refuse("bad_time", path);
  return value;
};

const url = (value: unknown, path: string) => {
  if (typeof value !== "string") return refuse("type", path);
  if (value.length === 0) return refuse("required", path);
  if (byteLength(value) > DESK_LIMITS.url) return refuse("too_long", path);
  if (hasControl(value) || !/^https?:\/\/\S+$/i.test(value)) return refuse("bad_url", path);
  return value;
};

const oneOf = <T extends string>(value: unknown, path: string, allowed: ReadonlyArray<T>): T => {
  if (typeof value !== "string") return refuse("type", path);
  const found = allowed.find((entry) => entry === value);
  return found === undefined ? refuse("enum", path) : found;
};

const array = (value: unknown, path: string, max: number): ReadonlyArray<unknown> => {
  if (!Array.isArray(value)) return refuse("type", path);
  if (value.length > max) return refuse("too_many", path);
  return value;
};

const SLUG = /^[a-z0-9][a-z0-9_-]*$/;
export const isBlockKey = (key: string) => key.length <= DESK_LIMITS.keyLength && SLUG.test(key);

const DURATION = /^[1-9][0-9]{0,5}(s|m|h|d)$/;
const DURATION_MS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

/** `fresh_for` as milliseconds; null when it is not a duration. */
export const freshForMs = (value: string): number | null => {
  const match = DURATION.exec(value);
  const unit = match?.[1] as keyof typeof DURATION_MS | undefined;
  return match === null || unit === undefined
    ? null
    : Number.parseInt(match[0].slice(0, -1), 10) * DURATION_MS[unit];
};

/** Oldest first: a point earlier than the one before it is refused. */
const points = (value: unknown, path: string, max: number): ReadonlyArray<SeriesPoint> => {
  let before = Number.NEGATIVE_INFINITY;
  return array(value, path, max).map((entry, index) => {
    const at = `${path}/${index}`;
    const point = object(entry, at, ["t", "v"]);
    const t = time(need(point, "t", at), `${at}/t`);
    const instant = Date.parse(t);
    if (instant < before) refuse("shape", `${at}/t`);
    before = instant;
    return { t, v: number(need(point, "v", at), `${at}/v`) };
  });
};

const BASE_KEYS = ["type", "title", "as_of", "order", "fresh_for", "alert"] as const;

const base = (source: Obj, path: string): BlockBase => {
  const order = opt(source, "order");
  const freshFor = opt(source, "fresh_for");
  const alert = opt(source, "alert");
  let orderValue: number | undefined;
  if (order !== undefined) {
    orderValue = number(order, `${path}/order`);
    if (!Number.isInteger(orderValue) || Math.abs(orderValue) > DESK_LIMITS.order) {
      refuse("bad_number", `${path}/order`);
    }
  }
  if (freshFor !== undefined) {
    if (typeof freshFor !== "string") refuse("type", `${path}/fresh_for`);
    if (freshForMs(freshFor as string) === null) refuse("bad_duration", `${path}/fresh_for`);
  }
  let alertValue: BlockAlert | undefined;
  if (alert !== undefined) {
    const at = `${path}/alert`;
    const entry = object(alert, at, ["level", "text", "ask"]);
    const ask = opt(entry, "ask");
    if (ask !== undefined) {
      if (typeof ask !== "string") refuse("type", `${at}/ask`);
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(ask as string)) refuse("bad_key", `${at}/ask`);
    }
    alertValue = {
      level: oneOf(need(entry, "level", at), `${at}/level`, ALERT_LEVELS),
      text: line(need(entry, "text", at), `${at}/text`, DESK_LIMITS.alertText),
      ...(ask === undefined ? {} : { ask: ask as string }),
    };
  }
  return {
    title: line(need(source, "title", path), `${path}/title`, DESK_LIMITS.title),
    as_of: time(need(source, "as_of", path), `${path}/as_of`),
    ...(orderValue === undefined ? {} : { order: orderValue }),
    ...(freshFor === undefined ? {} : { fresh_for: freshFor as string }),
    ...(alertValue === undefined ? {} : { alert: alertValue }),
  };
};

const unitOf = (source: Obj, path: string) => {
  const unit = opt(source, "unit");
  return unit === undefined ? {} : { unit: line(unit, `${path}/unit`, DESK_LIMITS.unit) };
};

const parseBlock = (value: unknown, path: string): DeskBlock => {
  const block = parseBlockFields(value, path);
  // After the fields, so a refusal names what is wrong before saying it is too big.
  if (byteLength(JSON.stringify(value)) > DESK_LIMITS.block) refuse("too_large", path);
  return block;
};

const parseBlockFields = (value: unknown, path: string): DeskBlock => {
  if (!isObject(value)) return refuse("type", path);
  const type = oneOf(need(value, "type", path), `${path}/type`, BLOCK_TYPES);
  const own = {
    stat: ["value", "unit", "target", "points"],
    series: ["points", "unit", "chart"],
    table: ["columns", "rows"],
    text: ["markdown"],
    items: ["items"],
  }[type];
  const source = object(value, path, [...BASE_KEYS, ...own]);
  const common = base(source, path);

  if (type === "stat") {
    const target = opt(source, "target");
    const history = opt(source, "points");
    return {
      type,
      ...common,
      value: number(need(source, "value", path), `${path}/value`),
      ...unitOf(source, path),
      ...(target === undefined ? {} : { target: number(target, `${path}/target`) }),
      ...(history === undefined
        ? {}
        : { points: points(history, `${path}/points`, DESK_LIMITS.statPoints) }),
    };
  }
  if (type === "series") {
    const chart = opt(source, "chart");
    return {
      type,
      ...common,
      points: points(need(source, "points", path), `${path}/points`, DESK_LIMITS.seriesPoints),
      ...unitOf(source, path),
      ...(chart === undefined
        ? {}
        : { chart: oneOf(chart, `${path}/chart`, ["line", "bar"] as const) }),
    };
  }
  if (type === "table") {
    const columns = array(
      need(source, "columns", path),
      `${path}/columns`,
      DESK_LIMITS.tableColumns,
    ).map((column, index) => line(column, `${path}/columns/${index}`, DESK_LIMITS.columnTitle));
    if (columns.length === 0) refuse("required", `${path}/columns`);
    const rows = array(need(source, "rows", path), `${path}/rows`, DESK_LIMITS.tableRows).map(
      (row, rowIndex) => {
        const at = `${path}/rows/${rowIndex}`;
        if (!Array.isArray(row)) return refuse("type", at);
        const cells: ReadonlyArray<unknown> = row;
        if (cells.length !== columns.length) refuse("shape", at);
        return cells.map((cell, index): TableCell => {
          const cellPath = `${at}/${index}`;
          if (typeof cell === "number") return number(cell, cellPath);
          if (typeof cell !== "string") return refuse("type", cellPath);
          if (byteLength(cell) > DESK_LIMITS.textCell) refuse("too_long", cellPath);
          return cell;
        });
      },
    );
    return { type, ...common, columns, rows };
  }
  if (type === "text") {
    return {
      type,
      ...common,
      markdown: text(need(source, "markdown", path), `${path}/markdown`, DESK_LIMITS.markdown),
    };
  }
  const items = array(need(source, "items", path), `${path}/items`, DESK_LIMITS.items).map(
    (entry, index): FeedItem => {
      const at = `${path}/items/${index}`;
      const item = object(entry, at, ["title", "url", "at", "kind", "note", "key"]);
      const note = opt(item, "note");
      const key = opt(item, "key");
      return {
        title: line(need(item, "title", at), `${at}/title`, DESK_LIMITS.itemTitle),
        url: url(need(item, "url", at), `${at}/url`),
        at: time(need(item, "at", at), `${at}/at`),
        kind: oneOf(need(item, "kind", at), `${at}/kind`, ITEM_KINDS),
        ...(note === undefined ? {} : { note: line(note, `${at}/note`, DESK_LIMITS.itemNote) }),
        ...(key === undefined ? {} : { key: line(key, `${at}/key`, DESK_LIMITS.keyLength) }),
      };
    },
  );
  return { type, ...common, items };
};

const attempt = <T>(run: () => T): DeskResult<T> => {
  try {
    return { ok: true, value: run() };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, code: error.code, path: error.path };
    throw error;
  }
};

/** One block as a job publishes it. Paths in a refusal are JSON pointers from the block. */
export const validateBlock = (input: unknown): DeskResult<DeskBlock> =>
  attempt(() => parseBlock(input, ""));

export const validateFeedPost = (input: unknown): DeskResult<FeedPost> =>
  attempt(() => {
    const source = object(input, "", ["install", "as_of", "blocks"]);
    const install = line(need(source, "install", ""), "/install", DESK_LIMITS.install);
    const asOf = time(need(source, "as_of", ""), "/as_of");
    const raw = need(source, "blocks", "");
    if (!isObject(raw)) return refuse("type", "/blocks");
    const keys = Object.keys(raw);
    if (keys.length > DESK_LIMITS.feedBlocks) refuse("too_many", "/blocks");
    const blocks: Record<string, DeskBlock | null> = {};
    for (const key of keys) {
      if (!isBlockKey(key)) refuse("bad_key", `/blocks/${segment(key)}`);
      const block = raw[key];
      blocks[key] = block === null ? null : parseBlock(block, `/blocks/${key}`);
    }
    if (byteLength(JSON.stringify(raw)) > DESK_LIMITS.feed) refuse("too_large", "/blocks");
    return { install, as_of: asOf, blocks };
  });

const parseRun = (value: unknown, path: string): SharedRun => {
  const source = object(value, path, [
    "id",
    "trigger",
    "status",
    "started_at",
    "ended_at",
    "result",
    "reason",
    "url",
    "outcome",
    "engine",
  ]);
  const status = oneOf(need(source, "status", path), `${path}/status`, SHARED_RUN_STATUSES);
  const result = opt(source, "result");
  const reason = opt(source, "reason");
  const link = opt(source, "url");
  const outcome = opt(source, "outcome");
  const engine = opt(source, "engine");
  if (reason !== undefined && status !== "failed") refuse("shape", `${path}/reason`);
  return {
    id: line(need(source, "id", path), `${path}/id`, DESK_LIMITS.runId),
    trigger: oneOf(need(source, "trigger", path), `${path}/trigger`, RUN_TRIGGERS),
    status,
    started_at: time(need(source, "started_at", path), `${path}/started_at`),
    ended_at: time(need(source, "ended_at", path), `${path}/ended_at`),
    ...(result === undefined
      ? {}
      : { result: line(result, `${path}/result`, DESK_LIMITS.runLine) }),
    ...(reason === undefined
      ? {}
      : { reason: line(reason, `${path}/reason`, DESK_LIMITS.runLine) }),
    ...(link === undefined ? {} : { url: url(link, `${path}/url`) }),
    ...(outcome === undefined ? {} : { outcome: oneOf(outcome, `${path}/outcome`, RUN_OUTCOMES) }),
    ...(engine === undefined ? {} : { engine: line(engine, `${path}/engine`, DESK_LIMITS.engine) }),
  };
};

export const validateRun = (input: unknown): DeskResult<SharedRun> =>
  attempt(() => parseRun(input, ""));

export const validateRunsPost = (input: unknown): DeskResult<RunsPost> =>
  attempt(() => {
    const source = object(input, "", ["install", "runs"]);
    const install = line(need(source, "install", ""), "/install", DESK_LIMITS.install);
    const runs = array(need(source, "runs", ""), "/runs", DESK_LIMITS.runsPerPost).map(
      (entry, index) => parseRun(entry, `/runs/${index}`),
    );
    return { install, runs };
  });

export interface DeskBlockEntry {
  readonly key: string;
  readonly block: DeskBlock;
  readonly stale: boolean;
}

/** Past `as_of + fresh_for`; a block with no `fresh_for` never goes stale. A clock comparison only. */
export const isStale = (block: BlockBase, nowMs: number) => {
  if (block.fresh_for === undefined) return false;
  const span = freshForMs(block.fresh_for);
  const asOf = Date.parse(block.as_of);
  return span !== null && !Number.isNaN(asOf) && asOf + span < nowMs;
};

/** Blocks by `order` (a block with none goes last), then by key. */
export const layoutBlocks = (
  blocks: Readonly<Record<string, DeskBlock>>,
  nowMs: number,
): ReadonlyArray<DeskBlockEntry> =>
  Object.entries(blocks)
    .map(([key, block]) => ({ key, block, stale: isStale(block, nowMs) }))
    .sort(
      (a, b) =>
        (a.block.order ?? Number.POSITIVE_INFINITY) - (b.block.order ?? Number.POSITIVE_INFINITY) ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    );

/**
 * The stat's value against the reading before it; null when there is none. zm stamps each reading
 * with the post's `as_of`, so a last point at `as_of` is the value itself.
 */
export const statChange = (block: StatBlock) => {
  const history = block.points ?? [];
  const last = history.at(-1);
  const includesValue = last !== undefined && Date.parse(last.t) === Date.parse(block.as_of);
  const before = includesValue ? history.at(-2) : last;
  return before === undefined ? null : block.value - before.v;
};

/** What makes two feed items one: their own key, else their link. */
export const itemKey = (item: FeedItem) =>
  JSON.stringify(item.key === undefined ? ["url", item.url] : ["key", item.key]);

/** `newest five` of an items block, newest first, one entry per item key. */
export const newestItems = (block: ItemsBlock) => {
  const seen = new Set<string>();
  return [...block.items]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .filter((item) => {
      const key = itemKey(item);
      return seen.has(key) ? false : (seen.add(key), true);
    });
};
export const ITEMS_SHOWN = 5;

export interface PlotPoint {
  readonly x: number;
  readonly y: number;
}

/**
 * Points scaled into a `width` by `height` box, oldest left, larger values higher. A flat or single
 * series sits mid-height; the box is padded so a stroke is never clipped.
 */
export const plotSeries = (
  series: ReadonlyArray<SeriesPoint>,
  box: { readonly width: number; readonly height: number; readonly pad?: number },
): ReadonlyArray<PlotPoint> => {
  const pad = box.pad ?? 2;
  // Halved so that values near the float limit cannot overflow the span to Infinity.
  const values = series.map((point) => point.v / 2);
  const low = Math.min(...values);
  const span = Math.max(...values) - low;
  const inner = { width: box.width - pad * 2, height: box.height - pad * 2 };
  return series.map((point, index) => ({
    x: pad + (series.length < 2 ? inner.width / 2 : (index / (series.length - 1)) * inner.width),
    y: pad + (span === 0 ? inner.height / 2 : (1 - (point.v / 2 - low) / span) * inner.height),
  }));
};

export type DeskJobHealth = "healthy" | "degraded" | "paused";

/** One job as the desk page shows it; the page maps zm's desk answer into this. */
export interface DeskJob {
  readonly id: string;
  /** The internal name; `title`, when zm has one, is what the page leads with. */
  readonly name: string;
  readonly title: string | null;
  /** Its blocks head the page, above what needs you. */
  readonly header: boolean;
  readonly owner: string;
  readonly home: string;
  readonly health: DeskJobHealth;
  /** A plain sentence for a failing job, from its last failed run. */
  readonly failureReason: string | null;
  readonly sharing:
    | { readonly state: "on" }
    | { readonly state: "off"; readonly by: string; readonly at: string };
  /** Newest first. */
  readonly runs: ReadonlyArray<SharedRun>;
  /** Runs zm sent that this Z3 could not read; one may have been a failure. */
  readonly unreadableRuns: number;
  /** When its machine's health post says it last ran; null when the post has none (or no post). */
  readonly lastRunAt: string | null;
  readonly blocks: Readonly<Record<string, DeskBlock>>;
}

export interface DeskAsk {
  readonly id: string;
  readonly jobId: string;
  readonly title: string;
}

export type DeskNeedKind = "failing" | "paused" | "ask" | "alert" | "stale";

export interface DeskNeed {
  readonly id: string;
  readonly kind: DeskNeedKind;
  readonly jobName: string;
  readonly text: string;
  /** The zm ask a decision lives in; the page has no button that decides. */
  readonly askId?: string;
  readonly level?: BlockAlert["level"];
}

/**
 * Exceptions first: failing or paused jobs, open asks, blocks with an alert, stale blocks.
 * Every entry comes from health, a clock comparison or what the job set itself.
 */
export const deskNeeds = (
  jobs: ReadonlyArray<DeskJob>,
  asks: ReadonlyArray<DeskAsk>,
  nowMs: number,
): ReadonlyArray<DeskNeed> => {
  const needs: DeskNeed[] = [];
  for (const job of jobs) {
    const shared = job.sharing.state === "on";
    const jobName = job.title ?? job.name;
    if (job.health === "degraded") {
      needs.push({
        id: `failing:${job.id}`,
        kind: "failing",
        jobName,
        text: (shared ? job.failureReason : null) ?? "Failing, reason not available",
      });
    } else if (job.health === "paused") {
      needs.push({ id: `paused:${job.id}`, kind: "paused", jobName, text: "Paused" });
    }
    for (const ask of asks) {
      if (ask.jobId === job.id) {
        needs.push({
          id: `ask:${ask.id}`,
          kind: "ask",
          jobName,
          text: ask.title,
          askId: ask.id,
        });
      }
    }
    for (const { key, block, stale } of layoutBlocks(shared ? job.blocks : {}, nowMs)) {
      if (block.alert !== undefined) {
        needs.push({
          id: `alert:${job.id}:${key}`,
          kind: "alert",
          jobName,
          text: `${block.title}: ${block.alert.text}`,
          level: block.alert.level,
          ...(block.alert.ask === undefined ? {} : { askId: block.alert.ask }),
        });
      }
      if (stale) {
        needs.push({
          id: `stale:${job.id}:${key}`,
          kind: "stale",
          jobName,
          text: `${block.title} is out of date`,
        });
      }
    }
  }
  return needs;
};

const FAILED_RUN_STATUSES: ReadonlyArray<SharedRun["status"]> = ["failed", "expired", "lost"];

/** A failed, expired or lost run, or one this Z3 could not read (it may have been a failure). */
export const hasRunToCheck = (job: Pick<DeskJob, "runs" | "unreadableRuns">) =>
  job.unreadableRuns > 0 || job.runs.some((run) => FAILED_RUN_STATUSES.includes(run.status));

/**
 * A shared job whose settings loaded but that has no run anywhere: not in its shared runs, not
 * among runs this Z3 could not read, and not in its machine's health post. "Healthy" only means
 * its settings loaded, so such a job is neither healthy nor failing: event-driven and not-yet-due
 * jobs look like this. A job that is not shared never counts: its runs are hidden, not absent.
 */
export const hasNoRunRecorded = (
  job: Pick<DeskJob, "sharing" | "runs" | "unreadableRuns" | "lastRunAt">,
) =>
  job.sharing.state === "on" &&
  job.runs.length === 0 &&
  job.unreadableRuns === 0 &&
  job.lastRunAt === null;

/**
 * The one-line summary of the Jobs section: "9 jobs, all healthy; 1 not shared". Its counts match
 * the page's groups: "all healthy" never covers a job listed open for a failed or unreadable run,
 * or one folded as no run recorded.
 */
export const jobsSummary = (jobs: ReadonlyArray<DeskJob>) => {
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const unhealthy = jobs.filter((job) => job.health !== "healthy").length;
  const noRun = jobs.filter((job) => job.health === "healthy" && hasNoRunRecorded(job)).length;
  // Healthy by its settings, yet listed open on the page for a run to look at.
  const runToCheck = jobs.filter(
    (job) => job.health === "healthy" && job.sharing.state === "on" && hasRunToCheck(job),
  ).length;
  const notShared = jobs.filter((job) => job.sharing.state === "off").length;
  const states = [
    ...(unhealthy === 0 ? [] : [`${unhealthy} not healthy`]),
    ...(runToCheck === 0 ? [] : [`${runToCheck} with a failed or unreadable run`]),
    ...(noRun === 0 ? [] : [`${noRun} no run recorded`]),
  ];
  return [
    `${count(jobs.length, "job")}, ${states.length === 0 ? "all healthy" : states.join(", ")}`,
    ...(notShared === 0 ? [] : [`${notShared} not shared`]),
  ].join("; ");
};
