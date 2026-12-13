import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { MAX_READ_BYTES, readWalkEvidence, recordFileName } from "./walkEvidence.ts";

const line = (row: object) => `${JSON.stringify(row)}\n`;

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "z3-walk-evidence-" });
  const recordsDir = path.join(root, "zm-walks");
  yield* fs.makeDirectory(recordsDir);
  const walk = Effect.fn(function* (
    walkId: string,
    threadId: string,
    record: { startedAt: number; endedAt?: number },
  ) {
    const dir = path.join(root, walkId);
    yield* fs.makeDirectory(dir);
    yield* fs.writeFileString(path.join(dir, "actions.jsonl"), "");
    yield* fs.writeFileString(
      path.join(recordsDir, recordFileName(threadId)),
      JSON.stringify({ walkId, dir, ...record }),
    );
    return {
      dir,
      append: (text: string) =>
        fs.writeFileString(path.join(dir, "actions.jsonl"), text, { flag: "a" }),
    };
  });
  const read = (threadId: string | undefined, cursor?: string) =>
    readWalkEvidence({ recordsDir, threadId, cursor });
  return { walk, read, path };
});

describe("zm_walk_evidence", () => {
  it.effect("returns only the rows written since the cursor, never half a row", () =>
    Effect.gen(function* () {
      const { walk, read, path } = yield* setup;
      const w = yield* walk("walk-a", "thread-a", { startedAt: 1_000 });
      yield* w.append(
        line({ t: 1, ev: "console", level: "error", text: "boom" }) +
          line({ t: 2, ev: "note", id: 1, shot: "notes/01.png", full: "notes/01-full.png" }),
      );

      const first = yield* read("thread-a");
      assert.deepStrictEqual(
        first.rows.map((row) => row.ev),
        ["console", "note"],
      );
      assert.strictEqual(first.rows[1]?.shot, path.join(w.dir, "notes/01.png"));
      assert.strictEqual(first.rows[1]?.full, path.join(w.dir, "notes/01-full.png"));
      assert.strictEqual(first.walk?.recording, true);
      assert.strictEqual(first.more, false);

      const quiet = yield* read("thread-a", first.cursor);
      assert.deepStrictEqual(quiet.rows, []);
      assert.strictEqual(quiet.cursor, first.cursor);

      yield* w.append(`${line({ t: 3, ev: "pageerror", text: "TypeError" })}{"t":4,"ev":"ht`);
      const partial = yield* read("thread-a", first.cursor);
      assert.deepStrictEqual(partial.rows, [{ t: 3, ev: "pageerror", text: "TypeError" }]);

      yield* w.append(`tp","status":500}\n`);
      const rest = yield* read("thread-a", partial.cursor);
      assert.deepStrictEqual(rest.rows, [{ t: 4, ev: "http", status: 500 }]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("pages a backlog larger than one read", () =>
    Effect.gen(function* () {
      const { walk, read } = yield* setup;
      const w = yield* walk("walk-a", "thread-a", { startedAt: 1_000 });
      const row = line({ t: 1, ev: "console", level: "warning", text: "x".repeat(1_000) });
      const count = Math.ceil(MAX_READ_BYTES / row.length) + 5;
      yield* w.append(row.repeat(count));

      const first = yield* read("thread-a");
      assert.strictEqual(first.more, true);
      const second = yield* read("thread-a", first.cursor);
      assert.strictEqual(second.more, false);
      assert.strictEqual(first.rows.length + second.rows.length, count);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("reads only the caller's thread's walk, and restarts a cursor from another walk", () =>
    Effect.gen(function* () {
      const { walk, read } = yield* setup;
      const a = yield* walk("walk-a", "thread-a", { startedAt: 1_000, endedAt: 5_000 });
      const b = yield* walk("walk-b", "thread-b", { startedAt: 2_000 });
      yield* a.append(line({ t: 1, ev: "nav", url: "https://a.test/" }));
      yield* b.append(line({ t: 1, ev: "nav", url: "https://b.test/" }));

      const own = yield* read("thread-a");
      assert.strictEqual(own.walk?.walkId, "walk-a");
      assert.strictEqual(own.walk?.recording, false);
      assert.strictEqual(own.walk?.endedAt, "1970-01-01T00:00:05.000Z");

      const other = yield* read("thread-b", own.cursor);
      assert.strictEqual(other.walk?.walkId, "walk-b");
      assert.deepStrictEqual(other.rows, [{ t: 1, ev: "nav", url: "https://b.test/" }]);
      assert.strictEqual((yield* read("thread-c")).walk, null);
      assert.strictEqual((yield* read(undefined)).walk, null);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("says there is no walk when nothing recorded on this machine", () =>
    Effect.gen(function* () {
      const { read } = yield* setup;
      assert.deepStrictEqual(yield* read("thread-a"), {
        walk: null,
        rows: [],
        cursor: "",
        more: false,
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
