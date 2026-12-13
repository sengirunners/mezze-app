import * as Electron from "electron";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { decide, initialWatchState, type Sample, type WatchState } from "./decide.ts";

const SAMPLE_EVERY = "30 seconds";
const PROFILE_FOR = "5 seconds";
const PROFILE_DEADLINE = "15 seconds";
const RECOVERY_GRACE = "5 seconds";

/**
 * Watches the main window's renderer working set (only it has crash recovery). One that runs away is restarted the way a
 * manual kill did on 2026-11-08: the window's own crash recovery reloads it, and the server and
 * agent sessions, in other processes, keep running. Incidents go to `renderer-runaway.ndjson`,
 * with a CPU profile so the next one names its loop (zm-emf3 could not).
 */
export const installZ3RendererWatchdog = Effect.fn("z3.rendererWatchdog.install")(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const path = yield* Path.Path;
  const logFile = path.join(environment.logDir, "renderer-runaway.ndjson");
  const states = new Map<number, WatchState>();
  const busy = new Set<number>();

  const logIncident = (fields: Record<string, unknown>) =>
    fileSystem
      .writeFileString(logFile, `${JSON.stringify(fields)}\n`, { flag: "a" })
      .pipe(Effect.ignore);

  // Best effort: skipped when DevTools holds the debugger, abandoned past the deadline.
  const captureProfile = (webContents: Electron.WebContents, file: string) => {
    const debug = webContents.debugger;
    const send = <A>(run: () => Promise<A>) =>
      Effect.tryPromise({ try: run, catch: () => "debugger-failed" as const });
    return send(async () => {
      debug.attach("1.3");
      await debug.sendCommand("Profiler.enable");
      await debug.sendCommand("Profiler.start");
    }).pipe(
      Effect.andThen(Effect.sleep(PROFILE_FOR)),
      Effect.andThen(
        send((): Promise<{ readonly profile: unknown }> => debug.sendCommand("Profiler.stop")),
      ),
      Effect.flatMap((stopped) =>
        fileSystem.writeFileString(file, JSON.stringify(stopped.profile)),
      ),
      Effect.timeoutOption(PROFILE_DEADLINE),
      Effect.map((done) => done._tag === "Some"),
      Effect.orElseSucceed(() => false),
      Effect.ensuring(
        Effect.sync(() => {
          try {
            if (debug.isAttached()) debug.detach();
          } catch {
            // Already gone with its renderer.
          }
        }),
      ),
      (profiling) => (debug.isAttached() ? Effect.succeed(false) : profiling),
    );
  };

  const restart = Effect.fn("z3.rendererWatchdog.restart")(function* (
    webContents: Electron.WebContents,
    sample: Sample,
    reason: "limit" | "rise",
  ) {
    const at = DateTime.formatIso(DateTime.makeUnsafe(sample.atMs));
    const profileName = `renderer-runaway-${at.replaceAll(":", "-")}.cpuprofile`;
    const profiled = yield* captureProfile(webContents, path.join(environment.logDir, profileName));
    yield* logIncident({
      at,
      event: "restart",
      reason,
      workingSetBytes: sample.bytes,
      profile: profiled ? profileName : null,
    });
    if (webContents.isDestroyed()) return;
    webContents.forcefullyCrashRenderer();
    // The window's recovery caps itself at three reloads a minute; past that, reload here.
    yield* Effect.sleep(RECOVERY_GRACE);
    if (!webContents.isDestroyed() && webContents.isCrashed()) webContents.reload();
  });

  const tick = Effect.gen(function* () {
    const atMs = yield* Clock.currentTimeMillis;
    const byPid = new Map(Electron.app.getAppMetrics().map((metric) => [metric.pid, metric]));
    const seen = new Set<number>();
    const main = yield* electronWindow.main;
    for (const window of main._tag === "Some" ? [main.value] : []) {
      if (window.isDestroyed()) continue;
      const webContents = window.webContents;
      seen.add(webContents.id);
      if (busy.has(webContents.id) || webContents.isCrashed()) continue;
      const metric = byPid.get(webContents.getOSProcessId());
      if (metric === undefined) continue;
      const sample = { atMs, bytes: metric.memory.workingSetSize * 1024 };
      const [next, verdict] = decide(states.get(webContents.id) ?? initialWatchState, sample);
      states.set(webContents.id, next);
      if (verdict.action === "restart") {
        busy.add(webContents.id);
        yield* restart(webContents, sample, verdict.reason).pipe(
          Effect.ensuring(Effect.sync(() => busy.delete(webContents.id))),
          Effect.forkDetach,
        );
      } else if (verdict.action === "held") {
        yield* logIncident({
          at: DateTime.formatIso(DateTime.makeUnsafe(atMs)),
          event: "held",
          reason: verdict.reason,
          workingSetBytes: sample.bytes,
        });
      }
    }
    for (const id of states.keys()) if (!seen.has(id)) states.delete(id);
  });

  yield* tick.pipe(
    // A window closing mid-sample; the next tick reads afresh.
    Effect.catchDefect(() => Effect.void),
    Effect.repeat(Schedule.spaced(SAMPLE_EVERY)),
    Effect.forkDetach,
  );
});
