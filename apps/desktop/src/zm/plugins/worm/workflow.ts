// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Drives Worm's walk CLI as child processes for one composer run, outside any Effect runtime.
// Worm and diatribe recordings from the composer, recorded by Worm itself. `cap-cli walk start`
// asks the running Worm app for a walk (its own Chrome window with clicks, console and requests,
// narrated) or a diatribe (screen and microphone); Worm records and processes it exactly as from
// its own recorder, and `cap-cli walk status --follow` reports each step until the folder is ready.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";

import type { Z3PluginOutput } from "../channels.ts";
import type { DesktopPlugin, DesktopPluginRun } from "../host.ts";
import { isWalkError, parseWalkLine, type WormWalkStatus } from "./ipc.ts";
import { collectOutput, composerText } from "./output.ts";
import { locateWormCli } from "../../wormTools.ts";

const WormOptions = Schema.Struct({
  mode: Schema.Literals(["worm", "diatribe"]),
  topic: Schema.String,
  url: Schema.NullOr(Schema.String),
  include: Schema.Struct({
    transcript: Schema.Boolean,
    screenshots: Schema.Boolean,
    video: Schema.Boolean,
  }),
  maxBytes: Schema.Number,
});
export type WormOptions = typeof WormOptions.Type;
const decodeWormOptions = Schema.decodeUnknownSync(WormOptions);

// Keyed by the CLI's path and modification time, so updating Worm is noticed without a restart.
const walkSupport = new Map<string, boolean>();
/** Whether this Worm can start walks for other apps (`cap-cli walk`). */
export function supportsWalks(cli: string): boolean {
  let key = cli;
  try {
    key = `${cli}:${NodeFS.statSync(cli).mtimeMs}`;
  } catch {}
  let known = walkSupport.get(key);
  if (known === undefined) {
    const help = NodeChildProcess.spawnSync(cli, ["walk", "--help"], {
      encoding: "utf8",
      timeout: 10_000,
    });
    known = help.status === 0 && (help.stdout ?? "").includes("start");
    walkSupport.set(key, known);
  }
  return known;
}

/** Runs the CLI to exit and returns the last status or error it printed as JSON. */
function walkCommand(cli: string, args: ReadonlyArray<string>): Promise<WormWalkStatus> {
  return new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      cli,
      ["walk", ...args, "--json"],
      { encoding: "utf8", timeout: 120_000, maxBuffer: 1024 * 1024 },
      (failure, stdout, stderr) => {
        // `--json` prints one pretty object: the status, or `{"error": ...}` on failure.
        const parsed = parseWalkLine(stdout.replaceAll("\n", " ").trim());
        if (parsed && isWalkError(parsed)) return reject(new Error(parsed.error));
        if (parsed && !failure) return resolve(parsed);
        const reason = stderr
          .trim()
          .split("\n")
          .pop()
          ?.replace(/^error: /, "");
        reject(new Error(reason || failure?.message || "Worm didn't answer."));
      },
    );
  });
}

/** How long the walk ran, from the journal Worm saved in its folder. */
function recordedMs(folder: string): number | null {
  try {
    const journal = JSON.parse(
      NodeFS.readFileSync(NodePath.join(folder, "native-walk.json"), "utf8"),
    ) as { durationMs?: unknown };
    return typeof journal.durationMs === "number" && journal.durationMs > 0
      ? journal.durationMs
      : null;
  } catch {
    return null;
  }
}

const finish = (options: WormOptions, dir: string, startedAt: number): Z3PluginOutput => {
  const { files, skipped } = collectOutput(dir, options.include, options.maxBytes);
  return {
    text: composerText({
      mode: options.mode,
      topic: options.topic,
      durationMs: recordedMs(dir) ?? Date.now() - startedAt,
      folder: dir,
      attached: files.length > 0,
    }),
    files,
    skipped,
    folder: dir,
  };
};

export async function startWalk(
  cli: string,
  options: WormOptions,
  progress: (step: string) => void,
): Promise<DesktopPluginRun> {
  const startedAt = Date.now();
  const id = NodeCrypto.randomUUID();
  const url = options.url?.trim();
  // Resolves once Worm is recording (or still preparing after a minute, such as waiting on a
  // permission prompt); a refused start rejects with Worm's reason.
  const started = await walkCommand(cli, [
    "start",
    "--id",
    id,
    "--mode",
    options.mode,
    "--topic",
    options.topic,
    ...(url ? ["--url", url] : []),
  ]);
  if (started.state === "recording") {
    progress(options.mode === "worm" ? "Recording in Worm's Chrome window" : "Recording in Worm");
  } else if (started.step) {
    progress(started.step);
  }

  const follower = NodeChildProcess.spawn(cli, ["walk", "status", id, "--follow", "--json"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stopping = false;
  let settled = false;
  const result = new Promise<Z3PluginOutput>((resolve, reject) => {
    const settle = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      outcome();
    };
    let rest = "";
    let lastStep = "";
    let lastError = "";
    follower.stdout.on("data", (chunk: Buffer) => {
      rest += chunk.toString("utf8");
      const lines = rest.split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) {
        const status = parseWalkLine(line);
        if (!status) continue;
        if (isWalkError(status)) {
          lastError = status.error;
          continue;
        }
        if (status.step && status.step !== lastStep) {
          lastStep = status.step;
          // A step after the recording ends tells Z3 it stopped, also when stopped in Worm.
          if (stopping || status.state === "stopping" || status.state === "processing") {
            progress(status.step);
          }
        }
        if (status.state === "failed") {
          settle(() => reject(new Error(status.error ?? (status.step || "Worm couldn't finish."))));
        } else if (status.state === "ready") {
          if (!status.folder) {
            settle(() => reject(new Error("Worm finished without a folder.")));
            continue;
          }
          const folder = status.folder;
          settle(() => {
            try {
              resolve(finish(options, folder, startedAt));
            } catch (error) {
              reject(error instanceof Error ? error : new Error("Couldn't read the recording."));
            }
          });
        }
      }
    });
    follower.stderr.on("data", (chunk: Buffer) => {
      const line = chunk.toString("utf8").trim().split("\n").pop();
      if (line) lastError = line.replace(/^error: /, "");
    });
    follower.on("error", (error) => settle(() => reject(error)));
    follower.on("close", () =>
      settle(() => reject(new Error(lastError || "Worm stopped reporting before it saved."))),
    );
  });

  const stopWalk = () =>
    walkCommand(cli, ["stop", id]).catch((error: unknown) => {
      if (!settled) follower.kill("SIGTERM");
      throw error;
    });
  return {
    result,
    stop: () => {
      stopping = true;
      progress("Saving: transcript, screenshots and timeline");
      // A failed stop ends the follower, which rejects the run with the reason.
      stopWalk().catch(() => {});
    },
    cancel: () => {
      // Worm keeps what it recorded in its folder; Z3 stops waiting for it.
      stopWalk().catch(() => {});
      follower.kill("SIGTERM");
    },
  };
}

export const wormPlugin: DesktopPlugin = {
  id: "worm",
  status: () => {
    const cli = locateWormCli();
    if (!cli) return { ready: false, reason: "Install Worm to record from the composer." };
    if (!supportsWalks(cli)) {
      return {
        ready: false,
        reason: "This Worm is too old to record from Mezze. Update Worm, then try again.",
      };
    }
    return { ready: true };
  },
  start: async (raw, progress) => {
    const options = decodeWormOptions(raw);
    const cli = locateWormCli();
    if (!cli) throw new Error("Worm isn't installed.");
    return startWalk(cli, options, progress);
  },
};
