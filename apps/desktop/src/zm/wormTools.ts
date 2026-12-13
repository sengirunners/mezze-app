// oxlint-disable effecttsgo/node-builtin-import -- Locates Worm and ffmpeg and runs them for walks and composer plugins, outside any Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const WORM_APPS = [
  "/Applications/Worm.app",
  NodePath.join(NodeOS.homedir(), "Applications", "Worm.app"),
];

const isExecutable = (file: string) => {
  try {
    NodeFS.accessSync(file, NodeFS.constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** Worm's bundled CLI, which talks to the Worm app it ships in. */
export function locateWormCli(): string | null {
  for (const app of WORM_APPS) {
    const cli = NodePath.join(app, "Contents", "MacOS", "cap-cli");
    if (isExecutable(cli)) return cli;
  }
  return null;
}

export interface WormEngine {
  /** The Node that Worm bundles to run its engine. */
  readonly node: string;
  /** The engine's command script (`process`, `report`, `brief`, ...). */
  readonly script: string;
  /** Worm's CLI, which the engine uses to reach Cap. */
  readonly cli: string;
}

/** The walk engine bundled in Worm, which prepares a walk folder (transcript, timeline, brief). */
export function locateWormEngine(): WormEngine | null {
  for (const app of WORM_APPS) {
    const engine = NodePath.join(app, "Contents", "Resources", "ux-walk");
    const node = NodePath.join(engine, "bin", "node");
    const script = NodePath.join(engine, "bin", "ux-walk");
    const cli = NodePath.join(app, "Contents", "MacOS", "cap-cli");
    if (isExecutable(node) && NodeFS.existsSync(script)) return { node, script, cli };
  }
  return null;
}

// A Finder-launched app gets launchd's short PATH, which has no Homebrew.
const SEARCH_DIRS = ["/opt/homebrew/bin", "/usr/local/bin"];

const searchPath = () => [
  ...new Set([
    ...(process.env.PATH ?? "").split(NodePath.delimiter).filter(Boolean),
    ...SEARCH_DIRS,
  ]),
];

/** An executable on PATH or in Homebrew's folders (ffmpeg). */
export function findTool(name: string): string | null {
  for (const dir of searchPath()) {
    const file = NodePath.join(dir, name);
    if (isExecutable(file)) return file;
  }
  return null;
}

/** Runs to exit, handing each output line to `onLine`; resolves the exit code (-1 when it could not start). */
export function run(
  file: string,
  args: ReadonlyArray<string>,
  onLine?: (line: string) => void,
  logFile?: string,
  env?: Readonly<Record<string, string>>,
): Promise<number> {
  return new Promise((resolve) => {
    const child = NodeChildProcess.spawn(file, args, {
      env: {
        ...process.env,
        PATH: searchPath().join(NodePath.delimiter),
        UXW_NO_COPY: "1",
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let rest = "";
    const take = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (logFile) NodeFS.appendFileSync(logFile, text);
      rest += text;
      const lines = rest.split("\n");
      rest = lines.pop() ?? "";
      if (onLine) for (const line of lines) onLine(line);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", () => resolve(-1));
    child.on("close", (code) => resolve(code ?? -1));
  });
}
