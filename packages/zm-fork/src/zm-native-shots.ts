// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-timers, effecttsgo/global-fetch -- a dev tool driving a dev server and a simulator, outside Effect.
// Screenshots of Z3's zm screens in the phone app against fake zm data, with no zm daemon:
//   node packages/zm-fork/src/zm-native-shots.ts [--scenario a,b] [--screen c,d] [--out dir] \
//     -- <agent-device command and its target args>
// It boots `vp run dev`'s stack on a throwaway T3 home, installs the dev client, pairs the app
// with that stack, then for each scenario starts Metro with EXPO_PUBLIC_ZM_FIXTURE=<scenario>
// (apps/mobile/src/zm/harness), reloads the app and walks the screens through agent-device,
// writing <out>/<scenario>/<screen>.png. See apps/mobile/src/zm/harness/README.md.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { ZM_FIXTURE_SCENARIOS } from "@t3tools/zm-client/fixtures";

import { pick, prepareHome, repoRoot, stackEnv, startDev } from "./zm-stack.ts";

// zm-brand's Z3.appId and urlScheme, with the dev client's `.dev` and `-dev`.
const BUNDLE_ID = "run.sengi.mezze.dev";
const SCHEME = "mezze-dev";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const { values: args, positionals } = NodeUtil.parseArgs({
  options: {
    scenario: { type: "string" },
    screen: { type: "string" },
    out: { type: "string", default: NodePath.join(repoRoot, ".t3/zm-native-shots/out") },
    "skip-install": { type: "boolean", default: false },
  },
  allowPositionals: true,
});

// agent-device runs from the repo root, so a relative --out is made absolute here first.
const outDir = NodePath.resolve(args.out);
const [deviceCommand, ...targetArgs] = positionals;
if (deviceCommand === undefined) {
  throw new Error(
    "Pass the agent-device command after --, as T3 Code's device_open returns it: -- <command> <targetArgs...>",
  );
}

/** The value of one of the target args device_open returns, such as `--session`. */
function targetFlag(name: string) {
  const value = targetArgs[targetArgs.indexOf(name) + 1];
  if (targetArgs.indexOf(name) < 0 || value === undefined || value.startsWith("--")) {
    throw new Error(`The target args need ${name} <value>, as device_open returns them.`);
  }
  return value;
}

/** One agent-device call on the leased device; fails with its own message. */
async function device(...deviceArgs: string[]) {
  try {
    const { stdout } = await execFile(deviceCommand!, [...targetArgs, ...deviceArgs], {
      cwd: repoRoot,
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    const { stderr, stdout } = error as { stderr?: string; stdout?: string };
    const text = (stderr || stdout || String(error)).trim().split("\n")[0];
    throw new Error(`agent-device ${deviceArgs.join(" ")}: ${text}`, { cause: error });
  }
}

/** iOS asks "Open in Mezze Dev?" on every link; it is only there some of the time. */
const acceptPrompt = () => device("alert", "accept").catch(() => undefined);

/** Opens an app link, past iOS's prompt. */
async function openLink(path: string) {
  await device("open", BUNDLE_ID, `${SCHEME}://${path}`);
  await acceptPrompt();
}

/** A tab, row or button by its accessibility label. */
const pressLabel = (label: string) => device("press", `label="${label}"`, "--settle");

interface Screen {
  readonly name: string;
  /** Scenarios this screen is taken for unless `--screen` names it. */
  readonly only?: ReadonlyArray<string>;
  /** Opens the screen and takes its shots. */
  readonly take: (
    shoot: (suffix?: string) => Promise<string>,
    environmentId: string,
  ) => Promise<void>;
}

// Add a screen here: a name and the taps that open it. Work is a part of Home and people are its
// Chat part (ZmHomeScreen.tsx); the phone has no People & machines page.
const SCREENS: ReadonlyArray<Screen> = [
  {
    name: "today-issues",
    take: async (shoot) => {
      await pressLabel("Work");
      await shoot();
    },
  },
  {
    name: "today-decisions",
    take: async (shoot) => {
      await pressLabel("Needs you");
      // Scroll down a page at a time so every card state is in a shot. agent-device's settled
      // diff reads "+0 -0" when nothing on the screen changed, which is the end of the list.
      await shoot();
      for (let page = 2; page <= 8; page += 1) {
        const scrolled = await device("scroll", "down", "0.7", "--settle");
        if (/\+0 -0 /.test(scrolled)) break;
        await shoot(`-${page}`);
      }
      await device("scroll", "top");
    },
  },
  {
    name: "today-chat",
    take: async (shoot) => {
      await pressLabel("Chat");
      await shoot();
    },
  },
  {
    name: "automations",
    only: ["automations", "automations-unreadable"],
    // Opened by its link, as a notification does: the Issues tab only links it when it has a board too.
    take: async (shoot, environmentId) => {
      await openLink(`automations/${environmentId}`);
      await device("wait", "text", "Automations", "30000");
      await shoot();
      await device("back", "--settle");
    },
  },
];

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as NodeNet.AddressInfo;
      server.close(() => resolve(port));
    });
  });

/**
 * Metro on its own process group, serving `scenario`. It is returned before it is ready, so a
 * failed or interrupted wait can still `stop` it.
 */
function startMetro(scenario: string, port: number, log: string) {
  const logFd = NodeFS.openSync(log, "w");
  const child = NodeChildProcess.spawn(
    NodePath.join(repoRoot, "apps/mobile/node_modules/.bin/expo"),
    ["start", "--dev-client", "--scheme", SCHEME, "--localhost", "--port", String(port)],
    {
      cwd: NodePath.join(repoRoot, "apps/mobile"),
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(([name]) => !/^(T3CODE_|ZM_|VITE_|EXPO_)/.test(name)),
        ),
        APP_VARIANT: "development",
        EXPO_PUBLIC_ZM_FIXTURE: scenario,
        CI: "1",
        // Colour codes would split the "Waiting on http://…" line the readiness check reads.
        FORCE_COLOR: "0",
      },
      detached: true,
      stdio: ["ignore", logFd, logFd],
    },
  );
  NodeFS.closeSync(logFd);
  let ended = false;
  const exited = new Promise<never>((_, reject) => {
    child.once("error", (error) => {
      ended = true;
      reject(error);
    });
    child.once("exit", (code) => {
      ended = true;
      reject(new Error(`Metro exited with ${code}; see ${log}`));
    });
  });
  exited.catch(() => undefined);
  const ready = Promise.race([
    (async () => {
      for (let waited = 0; waited < 180_000 && !ended; waited += 500) {
        if (NodeFS.readFileSync(log, "utf8").includes(`Waiting on http://localhost:${port}`))
          return;
        await sleep(500);
      }
      throw new Error(`Metro was not ready in 3 minutes; see ${log}`);
    })(),
    exited,
  ]);
  return {
    ready,
    stop: async () => {
      const pid = child.pid;
      if (pid === undefined || ended) return;
      const gone = new Promise((resolve) => child.once("exit", resolve));
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        return;
      }
      const timer = setTimeout(() => {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }, 10_000);
      await gone;
      clearTimeout(timer);
    },
  };
}

/**
 * Starts the app afresh on the Metro at `port`, past iOS's "Open in…?" prompt, and waits for its
 * tab bar. The relaunch matters: without it the last scenario's screen is still up and the wait
 * would pass before the new bundle loads.
 */
async function openApp(port: number) {
  const metro = encodeURIComponent(`http://127.0.0.1:${port}`);
  await device(
    "open",
    BUNDLE_ID,
    `${SCHEME}://expo-development-client/?url=${metro}&disableAutoLaunch=1&disableFab=1`,
    "--relaunch",
  );
  await acceptPrompt();
  // The first bundle after a Metro start takes about a minute.
  await device("wait", 'label="Usage"', "240000");
}

async function main() {
  const scenarios = pick(ZM_FIXTURE_SCENARIOS, args.scenario);
  const screens = pick(SCREENS, args.screen);
  const root = NodePath.join(repoRoot, ".t3/zm-native-shots/run");
  const { home, zm, zmHome } = prepareHome(root);
  const dev = startDev(stackEnv(zm, zmHome), home, NodePath.join(root, "dev.log"));
  let metro: ReturnType<typeof startMetro> | undefined;
  let aborted = false;
  const install = new AbortController();
  const stopAll = async () => {
    aborted = true;
    install.abort();
    await metro?.stop();
    await dev.stop();
  };
  const stopOnSignal = () => void stopAll().finally(() => process.exit(130));
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, stopOnSignal);

  const failures: string[] = [];
  let written = 0;
  try {
    const { pairing, webPort } = await dev.ready;
    const { environmentId } = (await (
      await fetch(`http://localhost:${webPort}/.well-known/t3/environment`)
    ).json()) as { environmentId: string };
    if (!args["skip-install"]) {
      const session = targetFlag("--session");
      const config = targetFlag("--config");
      await execFile(
        process.execPath,
        [
          "scripts/mobile-native-client.ts",
          "ensure",
          "ios",
          "--session",
          session,
          "--config",
          config,
        ],
        // A first build for a native fingerprint prints its whole build log.
        { cwd: repoRoot, signal: install.signal, maxBuffer: 256 * 1024 * 1024 },
      );
    }

    const port = await freePort();
    let paired = false;
    for (const scenario of scenarios) {
      if (aborted) break;
      const dir = NodePath.join(outDir, scenario.name);
      NodeFS.mkdirSync(dir, { recursive: true });
      metro = startMetro(scenario.name, port, NodePath.join(root, `metro-${scenario.name}.log`));
      try {
        await metro.ready;
        await openApp(port);
        if (!paired) {
          // One pairing; the app keeps it across the Metro restarts below.
          await openLink(
            `connections/new?${new URLSearchParams({ pairingUrl: pairing, autoConnect: "1" })}`,
          );
          // The app lands on Home once connected.
          await device("wait", 'label="Needs you"', "60000");
          paired = true;
        }
        await pressLabel("Home");
        await device("wait", 'label="Work"', "30000");
        for (const screen of screens) {
          if (aborted) break;
          if (args.screen === undefined && screen.only && !screen.only.includes(scenario.name)) {
            continue;
          }
          const shoot = async (suffix = "") => {
            const file = NodePath.join(dir, `${screen.name}${suffix}.png`);
            await device("screenshot", file, "--pixel-density", "3", "--normalize-status-bar");
            written += 1;
            return file;
          };
          try {
            await screen.take(shoot, environmentId);
          } catch (error) {
            failures.push(`${scenario.name}/${screen.name}: ${(error as Error).message}`);
            // Whatever is on screen still goes in the folder, so the gap is seen.
            await shoot("-failed").catch(() => undefined);
          }
          // Each screen starts from Home; a screen that failed part way may be on a pushed page.
          if (failures.some((failure) => failure.startsWith(`${scenario.name}/${screen.name}:`))) {
            await device("back", "--settle").catch(() => undefined);
          }
          await pressLabel("Home").catch(() => undefined);
        }
      } catch (error) {
        failures.push(`${scenario.name}: ${(error as Error).message}`);
        // Every scenario would only fail the same way: the one pairing link is spent.
        if (!paired) aborted = true;
      } finally {
        await metro.stop();
      }
    }
  } catch (error) {
    failures.push(error instanceof Error ? (error.stack ?? error.message) : String(error));
  } finally {
    await stopAll();
  }
  console.log(`zm-native-shots: ${written} screenshots in ${outDir}`);
  if (failures.length > 0) {
    for (const failure of failures) console.error(`zm-native-shots: ${failure}`);
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(`zm-native-shots: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
