// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-timers, effecttsgo/global-date, effecttsgo/global-fetch -- a CI smoke over a real server and browser, outside Effect.
// Loads the production web bundle in headless Chromium against a real server and fails if the app
// shows its root error page. Unit tests run modules through Vite's dev loader, which evaluates an
// import cycle differently from the production chunks; Z3 0.1.7 passed every test and crashed on
// load ("reading 'shortcut'"). Build the bundle first:
//   vp run --filter @t3tools/web build && node packages/zm-fork/src/web-smoke.ts
// The server runs from source, which serves apps/web/dist, with throwaway state in a temp dir.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

/**
 * Every zm surface in the right panel's "Open a surface" menu (apps/web/src/zm/rightPanelExtensions.tsx).
 * Settings last: the reload then restores docked Settings as the active tab, whose lazy settings page
 * once revealed the composer holding an editor Tiptap had already destroyed (bead zm-hzbz).
 */
const ZM_SURFACES = [
  "Decisions",
  "Issues",
  "Agents",
  "Compute",
  "Team chat",
  "Automations",
  "Settings",
];
const CRASH_TEXT = "Something went wrong.";
/** ZmLaunchHealth reports after 10s; allow for a slow CI runner. */
const HEALTHY_WITHIN_MS = 30_000;

// The subset of Playwright this script uses; zm-fork borrows apps/web's copy rather than adding one.
interface Locator {
  click(options?: { timeout?: number }): Promise<void>;
  count(): Promise<number>;
  first(): Locator;
  isVisible(): Promise<boolean>;
  getByRole(role: string, options?: { name?: string | RegExp }): Locator;
  waitFor(options: { state: "visible"; timeout: number }): Promise<void>;
}
interface Page {
  keyboard: { press(key: string): Promise<void> };
  on(event: "pageerror", listener: (error: Error) => void): void;
  addInitScript(script: () => void): Promise<void>;
  goto(url: string): Promise<unknown>;
  reload(): Promise<unknown>;
  waitForURL(url: RegExp, options?: { timeout?: number }): Promise<void>;
  waitForTimeout(ms: number): Promise<void>;
  getByLabel(text: string, options?: { exact?: boolean }): Locator;
  getByText(text: string, options?: { exact?: boolean }): Locator;
  getByRole(role: string, options?: { name?: string | RegExp }): Locator;
  evaluate<T>(fn: () => T): Promise<T>;
  screenshot(options: { path: string }): Promise<unknown>;
}
interface Browser {
  newPage(options?: { viewport?: { width: number; height: number } }): Promise<Page>;
  close(): Promise<void>;
}
interface Playwright {
  chromium: { launch(): Promise<Browser> };
}

const repoRoot = NodePath.resolve(import.meta.dirname, "../../..");
const serverBin = NodePath.join(repoRoot, "apps/server/src/bin.ts");
const webDist = NodePath.join(repoRoot, "apps/web/dist");

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = NodeNet.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address
          ? resolve(address.port)
          : reject(new Error("no port")),
      );
    });
  });

const cli = (...args: string[]) =>
  NodeChildProcess.execFileSync(process.execPath, [serverBin, ...args], {
    cwd: repoRoot,
    encoding: "utf8",
  });

const waitForServer = async (url: string, server: NodeChildProcess.ChildProcess) => {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`The server exited with ${server.exitCode}.`);
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`The server did not answer ${url} within two minutes.`);
};

const stopServer = async (server: NodeChildProcess.ChildProcess) => {
  if (server.exitCode !== null) return;
  const exited = new Promise((resolve) => server.once("exit", resolve));
  server.kill("SIGTERM");
  const timer = setTimeout(() => server.kill("SIGKILL"), 10_000);
  await exited;
  clearTimeout(timer);
};

async function main() {
  if (!NodeFS.existsSync(NodePath.join(webDist, "index.html"))) {
    throw new Error("apps/web/dist is missing: run `vp run --filter @t3tools/web build` first.");
  }
  const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-web-smoke-"));
  const home = NodePath.join(tmp, "home");
  const project = NodePath.join(tmp, "project");
  NodeFS.mkdirSync(project, { recursive: true });
  NodeChildProcess.execFileSync("git", ["init", "--quiet", project]);
  const port = await freePort();
  const base = `http://localhost:${port}`;
  const logPath = NodePath.join(tmp, "server.log");
  const log = NodeFS.openSync(logPath, "w");
  const server = NodeChildProcess.spawn(
    process.execPath,
    [serverBin, "serve", "--base-dir", home, "--port", String(port)],
    { cwd: repoRoot, stdio: ["ignore", log, log] },
  );
  NodeFS.closeSync(log);

  let browser: Browser | null = null;
  const failures: string[] = [];
  const pageErrors: string[] = [];
  try {
    await waitForServer(base, server);
    cli("project", "add", "--base-dir", home, project);
    const pairUrl = /^Pairing URL: (\S+)$/m.exec(cli("pair", "--base-dir", home))?.[1];
    if (!pairUrl) throw new Error("`pair` printed no pairing URL.");

    const require = NodeModule.createRequire(NodePath.join(repoRoot, "apps/web/package.json"));
    const { chromium } = require("playwright") as Playwright;
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    page.on("pageerror", (error) => pageErrors.push(error.message));
    // Stands in for the desktop preload's window.z3Updater, counting ZmLaunchHealth's reports.
    await page.addInitScript(() => {
      const state = {
        supported: false,
        auto: false,
        version: "smoke",
        commit: null,
        phase: "idle",
        lastCheckAt: null,
        readyCommit: null,
        message: null,
      };
      const target = window as unknown as Record<string, unknown>;
      target.__zmHealthyReports = 0;
      target.z3Updater = {
        get: async () => state,
        setAuto: async () => state,
        check: async () => state,
        restart: async () => state,
        onState: () => () => undefined,
        reportHealthy: async () => {
          target.__zmHealthyReports = Number(target.__zmHealthyReports) + 1;
        },
      };
    });

    const crashed = async (step: string) => {
      if (!(await page.getByText(CRASH_TEXT).first().isVisible())) return false;
      const report = await page.evaluate(() => document.body.innerText);
      failures.push(`${step}: the app showed its error page.\n${report.slice(0, 2000)}`);
      await page.screenshot({ path: NodePath.join(tmp, "crash.png") });
      return true;
    };

    await page.goto(pairUrl);
    await page.waitForURL(/\/draft\//, { timeout: 60_000 });
    if (await crashed("Load")) return;

    await page.getByLabel("Toggle right panel").first().click();
    await page.waitForTimeout(1_500);
    if (await crashed("Open the right panel")) return;

    for (const label of ZM_SURFACES) {
      // An empty panel lists surfaces as buttons; once a tab is open, they sit in the add menu.
      const name = new RegExp(`^${label}`);
      const launcher = page.getByLabel("Open a surface", { exact: true }).first();
      let item: Locator;
      if ((await launcher.count()) > 0 && (await launcher.isVisible())) {
        item = launcher.getByRole("button", { name }).first();
      } else {
        await page.getByLabel("Add panel surface").first().click();
        item = page.getByRole("menuitem", { name }).first();
      }
      try {
        await item.waitFor({ state: "visible", timeout: 10_000 });
      } catch {
        failures.push(`The surface menu has no "${label}" item; update ZM_SURFACES.`);
        await page.keyboard.press("Escape");
        continue;
      }
      await item.click();
      await page.waitForTimeout(1_500);
      if (await crashed(`Open ${label}`)) return;
    }

    // The right panel and its surfaces persist, so this load is the one that crashed 0.1.7.
    await page.reload();
    const deadline = Date.now() + HEALTHY_WITHIN_MS;
    let reports = 0;
    while (Date.now() < deadline && reports === 0) {
      if (await crashed("Reload with the surfaces open")) return;
      await page.waitForTimeout(1_000);
      reports = await page.evaluate(() =>
        Number((window as unknown as Record<string, unknown>).__zmHealthyReports),
      );
    }
    if (await crashed("Reload with the surfaces open")) return;
    if (reports === 0) {
      failures.push(
        `The app never reported a healthy launch within ${HEALTHY_WITHIN_MS / 1000}s, so every update would roll back.`,
      );
    }
  } catch (error) {
    failures.push(error instanceof Error ? (error.stack ?? error.message) : String(error));
  } finally {
    await browser?.close().catch(() => undefined);
    await stopServer(server);
    if (failures.length > 0) {
      for (const failure of failures) console.error(`web-smoke: ${failure}`);
      if (pageErrors.length > 0) console.error(`Page errors:\n  ${pageErrors.join("\n  ")}`);
      console.error(`Server log and any screenshot: ${tmp}`);
      try {
        console.error(`Server log tail:\n${NodeFS.readFileSync(logPath, "utf8").slice(-4000)}`);
      } catch {
        // No log to show.
      }
      process.exitCode = 1;
    } else {
      NodeFS.rmSync(tmp, { recursive: true, force: true });
      console.log(`web-smoke: ok (${ZM_SURFACES.length} zm surfaces, healthy launch reported)`);
    }
  }
}

main().catch((error: unknown) => {
  console.error(`web-smoke: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
