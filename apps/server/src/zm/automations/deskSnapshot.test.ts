import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";

import { deskSnapshotArgs, readDeskSnapshot } from "./deskSnapshot.ts";

// A zm that exits `code`, printing `stdout` and `stderr`, and records how it was run.
const fakeZm = (code: number, stdout: string, stderr = "") => {
  const calls: Array<ReadonlyArray<string>> = [];
  const spawner = ChildProcessSpawner.make((command) => {
    calls.push((command as unknown as { readonly args: ReadonlyArray<string> }).args);
    const encode = (text: string) => Stream.make(new TextEncoder().encode(text));
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(code)),
        exitStatus: Effect.succeed({
          _tag: "Exited" as const,
          code: ChildProcessSpawner.ExitCode(code),
        }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: encode(stdout),
        stderr: encode(stderr),
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
  return { calls, layer: Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner) };
};

describe("readDeskSnapshot", () => {
  it.effect("asks zm for the page, with the project and desk as values, never flags", () =>
    Effect.gen(function* () {
      const zm = fakeZm(0, "<!doctype html>");
      const html = yield* readDeskSnapshot({ project: "--out=/x", desk: "-h" }).pipe(
        Effect.provide(zm.layer),
      );
      assert.strictEqual(html, "<!doctype html>");
      assert.deepStrictEqual(zm.calls, [
        ["desks", "snapshot", "--project=--out=/x", "--out=-", "--", "-h"],
      ]);
      assert.deepStrictEqual(
        deskSnapshotArgs({ project: "p", desk: "d", out: "/f.html" }).slice(2, 4),
        ["--project=p", "--out=/f.html"],
      );
    }),
  );

  it.effect("tells the user to update an old zm, and never renders its own page", () =>
    Effect.gen(function* () {
      const zm = fakeZm(1, "", 'zm: unknown command "desks" for "zm"');
      const error = yield* readDeskSnapshot({ project: "p", desk: "ops" }).pipe(
        Effect.provide(zm.layer),
        Effect.flip,
      );
      assert.match(error.message, /too old.*update zm/);
      const noSnapshot = yield* readDeskSnapshot({ project: "p", desk: "ops" }).pipe(
        Effect.provide(fakeZm(1, "", "zm: unknown flag: --out").layer),
        Effect.flip,
      );
      assert.match(noSnapshot.message, /too old.*update zm/);
    }),
  );
});
