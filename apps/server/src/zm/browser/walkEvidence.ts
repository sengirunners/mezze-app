/**
 * A UX walk's evidence as it is written. The desktop app records walks and keeps one small record
 * per thread in `<stateDir>/zm-walks/` (apps/desktop/src/zm/walk/WalkRecorder.ts); this reads the
 * record and tails the walk's actions.jsonl from a cursor.
 */
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

/** Both mirror WalkRecorder.ts, which writes the records. */
export const WALK_RECORDS_DIR = "zm-walks";
export const recordFileName = (threadId: string) => `${threadId.replace(/[^\w-]/g, "_")}.json`;

const WalkRecord = Schema.Struct({
  walkId: Schema.String,
  dir: Schema.String,
  startedAt: Schema.Number,
  endedAt: Schema.optional(Schema.Number),
});
type WalkRecord = typeof WalkRecord.Type;
const decodeRecord = Schema.decodeUnknownOption(Schema.fromJsonString(WalkRecord));

/** Rows past this many bytes wait for the next call. */
export const MAX_READ_BYTES = 64 * 1024;

interface WalkEvidence {
  readonly walk: {
    readonly walkId: string;
    readonly folder: string;
    readonly startedAt: string;
    readonly recording: boolean;
    readonly endedAt?: string;
  } | null;
  readonly rows: ReadonlyArray<Record<string, unknown>>;
  readonly cursor: string;
  readonly more: boolean;
}

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

const parseCursor = (cursor: string | undefined, walkId: string) => {
  const match = /^(.+)@(\d+)$/.exec(cursor ?? "");
  return match?.[1] === walkId ? Number(match[2]) : 0;
};

/** Note screenshots are walk-relative; the agent reads them by absolute path. */
const withPaths = (row: Record<string, unknown>, dir: string, path: Path.Path) => {
  if (row.ev !== "note") return row;
  const next = { ...row };
  for (const key of ["shot", "full"] as const) {
    if (typeof row[key] === "string") next[key] = path.join(dir, row[key]);
  }
  return next;
};

/** Complete lines only: a row still being written stays for the next call. */
const takeRows = (bytes: Uint8Array, full: boolean) => {
  const end = bytes.lastIndexOf(0x0a);
  // A row longer than a whole read would stall the cursor forever; skip it.
  if (end < 0) return { rows: [], consumed: full ? bytes.byteLength : 0 };
  const rows: Record<string, unknown>[] = [];
  for (const line of new TextDecoder().decode(bytes.subarray(0, end)).split("\n")) {
    try {
      const value: unknown = JSON.parse(line);
      if (value && typeof value === "object" && !Array.isArray(value)) {
        rows.push(value as Record<string, unknown>);
      }
    } catch {}
  }
  return { rows, consumed: end + 1 };
};

const readRecord = (file: string) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fs) => fs.readFileString(file)),
    Effect.map(decodeRecord),
    Effect.orElseSucceed(() => Option.none<WalkRecord>()),
  );

/** The walk recorded in this thread's browser; another thread's walk is not this agent's. */
const findWalk = Effect.fn("zm.walkEvidence.findWalk")(function* (
  recordsDir: string,
  threadId: string | undefined,
) {
  if (threadId === undefined) return Option.none<WalkRecord>();
  const path = yield* Path.Path;
  return yield* readRecord(path.join(recordsDir, recordFileName(threadId)));
});

export const readWalkEvidence = Effect.fn("zm.walkEvidence.read")(function* (input: {
  readonly recordsDir: string;
  readonly threadId: string | undefined;
  readonly cursor: string | undefined;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const found = yield* findWalk(input.recordsDir, input.threadId);
  if (Option.isNone(found)) {
    return { walk: null, rows: [], cursor: "", more: false } satisfies WalkEvidence;
  }
  const record = found.value;
  const from = parseCursor(input.cursor, record.walkId);
  const read = yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* fs.open(path.join(record.dir, "actions.jsonl"), { flag: "r" });
      const size = Number((yield* file.stat).size);
      // A cursor past the end belongs to a file that was replaced; start over.
      const start = from > size ? 0 : from;
      yield* file.seek(BigInt(start), "start");
      const length = Math.min(size - start, MAX_READ_BYTES);
      const bytes =
        length === 0
          ? new Uint8Array()
          : Option.getOrElse(yield* file.readAlloc(length), () => new Uint8Array());
      const taken = takeRows(bytes, length === MAX_READ_BYTES);
      const next = start + taken.consumed;
      return { rows: taken.rows, next, more: next < size };
    }),
  ).pipe(Effect.orElseSucceed(() => ({ rows: [], next: from, more: false })));
  return {
    walk: {
      walkId: record.walkId,
      folder: record.dir,
      startedAt: iso(record.startedAt),
      recording: record.endedAt === undefined,
      ...(record.endedAt === undefined ? {} : { endedAt: iso(record.endedAt) }),
    },
    rows: read.rows.map((row) => withPaths(row, record.dir, path)),
    cursor: `${record.walkId}@${read.next}`,
    more: read.more,
  } satisfies WalkEvidence;
});
