import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { ZmError } from "./schema.ts";

/**
 * Connections (zm SPEC 24): outside systems shown from their own summary, in zm's
 * `zm.connection.show/1`. Nothing here knows any provider: the surface draws whatever the
 * summary says.
 */

const Account = { account: Schema.String };

/** zm's raw JSON (`zm connection show <id> --json`). */
const RawRow = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  state: Schema.String,
  count: Schema.optionalKey(Schema.Number),
  since: Schema.optionalKey(Schema.String),
  detail: Schema.optionalKey(Schema.String),
  ...Account,
});
const RawMeter = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  used: Schema.Number,
  reserved: Schema.optionalKey(Schema.Number),
  total: Schema.Number,
  unit: Schema.String,
  ...Account,
});
const RawRunning = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  owner: Schema.optionalKey(Schema.String),
  started: Schema.optionalKey(Schema.String),
  links: Schema.optionalKey(
    Schema.Array(Schema.Struct({ label: Schema.String, url: Schema.String })),
  ),
  ...Account,
});
const RawConnection = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  project: Schema.String,
  area: Schema.optionalKey(Schema.String),
});
export const ZmConnectionRawList = Schema.Struct({ connections: Schema.Array(RawConnection) });
export const ZmConnectionRawShow = Schema.Struct({
  connection: RawConnection,
  state: Schema.String,
  reason: Schema.optionalKey(Schema.String),
  fetched_at: Schema.optionalKey(Schema.String),
  summary: Schema.optionalKey(
    Schema.Struct({
      title: Schema.optionalKey(Schema.String),
      as_of: Schema.String,
      headline: Schema.Array(RawRow),
      meters: Schema.Array(RawMeter),
      running: Schema.Array(RawRunning),
    }),
  ),
});
type RawShow = typeof ZmConnectionRawShow.Type;
type RawConnection = typeof RawConnection.Type;

/** What the surface reads. */
export const ZmConnectionTone = Schema.Literals(["ok", "warn", "red"]);
export type ZmConnectionTone = typeof ZmConnectionTone.Type;
export const ZmConnectionFreshness = Schema.Literals(["fresh", "stale", "unavailable"]);

export const ZmConnectionRow = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  tone: ZmConnectionTone,
  count: Schema.optionalKey(Schema.Number),
  since: Schema.optionalKey(Schema.String),
  detail: Schema.optionalKey(Schema.String),
  account: Schema.String,
});
export const ZmConnectionMeter = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  used: Schema.Number,
  reserved: Schema.Number,
  total: Schema.Number,
  unit: Schema.String,
  account: Schema.String,
});
export type ZmConnectionMeter = typeof ZmConnectionMeter.Type;
export const ZmConnectionItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  owner: Schema.optionalKey(Schema.String),
  started: Schema.optionalKey(Schema.String),
  links: Schema.Array(Schema.Struct({ label: Schema.String, url: Schema.String })),
  account: Schema.String,
});
export const ZmConnection = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  project: Schema.String,
  freshness: ZmConnectionFreshness,
  /** Plain words, when not fresh. */
  reason: Schema.optionalKey(Schema.String),
  /** When the provider's numbers were true. */
  asOf: Schema.optionalKey(Schema.String),
  /** The worst headline tone, for the header dot. */
  tone: ZmConnectionTone,
  headline: Schema.Array(ZmConnectionRow),
  meters: Schema.Array(ZmConnectionMeter),
  running: Schema.Array(ZmConnectionItem),
  /** More than one account appears: the surface names each item's. */
  accounts: Schema.Array(Schema.String),
});
export type ZmConnection = typeof ZmConnection.Type;

/** `zm.connections`: every connection zm shows this machine, the ones needing a look first. */
export const ZmConnections = Schema.Struct({ connections: Schema.Array(ZmConnection) });
export type ZmConnections = typeof ZmConnections.Type;

const TONE_RANK: Record<ZmConnectionTone, number> = { red: 0, warn: 1, ok: 2 };
// zm already refuses any other state; an unknown one from a newer zm reads as a warning.
const tone = (state: string): ZmConnectionTone =>
  state === "ok" || state === "red" ? state : "warn";
const freshness = (state: string) =>
  state === "fresh" || state === "stale" ? state : ("unavailable" as const);

/** One show answer, in the surface's terms. */
export function toConnection(raw: RawShow): ZmConnection {
  const summary = raw.summary;
  const headline = (summary?.headline ?? [])
    .map((row) => ({ ...row, tone: tone(row.state) }))
    .map(({ state: _state, ...row }) => row)
    .sort((left, right) => TONE_RANK[left.tone] - TONE_RANK[right.tone]);
  const meters = (summary?.meters ?? []).map((meter) => ({
    ...meter,
    reserved: meter.reserved ?? 0,
  }));
  const running = (summary?.running ?? []).map((item) => ({ ...item, links: item.links ?? [] }));
  const accounts = [
    ...new Set([...headline, ...meters, ...running].map((entry) => entry.account)),
  ].sort();
  const out: ZmConnection = {
    id: raw.connection.id,
    name: raw.connection.name,
    project: raw.connection.project,
    freshness: freshness(raw.state),
    tone: headline[0]?.tone ?? "ok",
    headline,
    meters,
    running,
    accounts,
  };
  return {
    ...out,
    ...(raw.reason ? { reason: raw.reason } : {}),
    ...(summary ? { asOf: summary.as_of } : {}),
  };
}

const NEED_RANK = (connection: ZmConnection) =>
  connection.freshness !== "fresh" ? 1 : TONE_RANK[connection.tone] === 2 ? 2 : 0;

/** Red or warning first, then not fresh, then fine; by name within each. */
export const orderConnections = (connections: ReadonlyArray<ZmConnection>) =>
  [...connections].sort(
    (left, right) =>
      NEED_RANK(left) - NEED_RANK(right) ||
      TONE_RANK[left.tone] - TONE_RANK[right.tone] ||
      left.name.localeCompare(right.name),
  );

/** A connection zm could not show at all reads as unavailable with zm's own words. */
const unreachable = (connection: RawConnection, error: ZmError): ZmConnection => ({
  id: connection.id,
  name: connection.name,
  project: connection.project,
  freshness: "unavailable",
  reason: error.message,
  tone: "ok",
  headline: [],
  meters: [],
  running: [],
  accounts: [],
});

type Json = <S extends Schema.Top>(
  args: ReadonlyArray<string>,
  schema: S,
) => Effect.Effect<S["Type"], ZmError, S["DecodingServices"]>;

export const readConnections = (json: Json) =>
  json(["connection", "ls", "--json"], ZmConnectionRawList).pipe(
    Effect.flatMap((list) =>
      Effect.forEach(
        list.connections,
        (connection) =>
          json(["connection", "show", connection.id, "--json"], ZmConnectionRawShow).pipe(
            Effect.map(toConnection),
            Effect.catch((error: ZmError) => Effect.succeed(unreachable(connection, error))),
          ),
        { concurrency: 4 },
      ),
    ),
    Effect.map((connections) => ({ connections: orderConnections(connections) })),
  );
