import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";

import { type CswapAutoSwitch, ZmError } from "./schema.ts";

/**
 * claude-swap has no pause setting, so auto-switching is whether launchd runs its `cswap auto`
 * LaunchAgent. Off disables the job as well as booting it out, so a login does not restart it.
 */
export interface CswapAutoTarget {
  readonly platform: NodeJS.Platform;
  readonly plist: string;
  readonly uid: number;
  /** Runs `launchctl <args>`; nonzero exits fail with `command_failed`. */
  readonly launchctl: (args: ReadonlyArray<string>) => Effect.Effect<string, ZmError>;
}

/** The server's host facts; launchd exists only on macOS. */
export interface CswapAutoHost {
  readonly platform: NodeJS.Platform;
  readonly uid?: number | undefined;
  readonly homeDirectory: string;
}

export const cswapAutoTarget = (
  host: CswapAutoHost,
  launchctl: CswapAutoTarget["launchctl"],
): CswapAutoTarget => ({
  platform: host.platform,
  plist:
    process.env.CSWAP_AUTO_PLIST?.trim() ||
    `${host.homeDirectory}/Library/LaunchAgents/com.claude-swap.auto.plist`,
  uid: host.uid ?? 0,
  launchctl,
});

/** On whenever launchd has the job loaded; a plist it does not have loaded is off. */
export function cswapAutoSwitch(input: {
  readonly platform: NodeJS.Platform;
  readonly loaded: boolean;
  readonly plistExists: boolean;
}): CswapAutoSwitch {
  if (input.platform !== "darwin") return { state: "unavailable" };
  if (input.loaded) return { state: "on" };
  return { state: input.plistExists ? "off" : "not_installed" };
}

const domain = (target: CswapAutoTarget) => `gui/${target.uid}`;
// launchd names a LaunchAgent after its plist file.
const service = (target: CswapAutoTarget, path: Path.Path) =>
  `${domain(target)}/${path.basename(target.plist, ".plist")}`;

/** `launchctl print` exits 113 for a job launchd does not have; any other failure is unknown. */
const isLoaded = (target: CswapAutoTarget, path: Path.Path) =>
  target.launchctl(["print", service(target, path)]).pipe(
    Effect.as(true),
    Effect.catchIf(
      (error) => error.reason === "command_failed" && /exited 113\b/.test(error.message),
      () => Effect.succeed(false),
    ),
  );

export const readCswapAutoSwitch = Effect.fn("zm.readCswapAutoSwitch")(function* (
  target: CswapAutoTarget,
) {
  if (target.platform !== "darwin")
    return cswapAutoSwitch({ ...target, loaded: false, plistExists: false });
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const [loaded, plistExists] = yield* Effect.all(
    [isLoaded(target, path), fs.exists(target.plist).pipe(Effect.orElseSucceed(() => false))],
    { concurrency: 2 },
  );
  return cswapAutoSwitch({ platform: target.platform, loaded, plistExists });
});

export const setCswapAutoSwitch = Effect.fn("zm.setCswapAutoSwitch")(function* (
  target: CswapAutoTarget,
  enabled: boolean,
) {
  if (target.platform !== "darwin") {
    return yield* new ZmError({
      reason: "not_installed",
      message: "Auto-switching is managed through launchd, so it is only available on macOS.",
    });
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const job = service(target, path);
  const loaded = yield* isLoaded(target, path);
  if (!enabled) {
    yield* target.launchctl(["disable", job]);
    if (!loaded) return {};
    yield* target.launchctl(["bootout", job]);
    // bootout can return before launchd has dropped the job; wait so the next read is honest.
    const still = yield* isLoaded(target, path).pipe(
      Effect.repeat({
        until: (still) => !still,
        schedule: Schedule.spaced("100 millis"),
        times: 50,
      }),
    );
    if (still) {
      return yield* new ZmError({
        reason: "command_failed",
        message: "launchd is still stopping cswap auto; try again in a moment.",
      });
    }
    return {};
  }
  yield* target.launchctl(["enable", job]);
  if (loaded) return {};
  if (!(yield* fs.exists(target.plist).pipe(Effect.orElseSucceed(() => false)))) {
    return yield* new ZmError({
      reason: "not_installed",
      message: `No cswap auto LaunchAgent at ${target.plist}.`,
    });
  }
  yield* target.launchctl(["bootstrap", domain(target), target.plist]);
  return {};
});
