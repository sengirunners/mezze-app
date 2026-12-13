// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-fetch -- a dev tool driving a dev server and a browser, outside Effect.
// Screenshots of Z3's zm surfaces against fake zm data, with no zm daemon and no network:
//   node packages/zm-fork/src/zm-shots.ts [--scenario a,b] [--surface c,d] [--out dir]
// It boots `vp run dev`'s stack on a throwaway T3 home, seeds one project and one replayed
// thread, then loads each surface with `?zmFixture=<scenario>` (apps/web/src/zm/harness) at 1440
// and 390 wide and writes <out>/<scenario>/<surface>-<width>.png. See apps/web/src/zm/harness/README.md.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { FIXTURE_NOW, ZM_FIXTURE_SCENARIOS } from "@t3tools/zm-client/fixtures";

import { pick, prepareHome, repoRoot, startDev, stackEnv } from "./zm-stack.ts";

// The subset of Playwright this script uses; zm-fork borrows apps/web's copy (as web-smoke does).
interface Locator {
  click(options?: { timeout?: number }): Promise<void>;
  getAttribute(name: string): Promise<string | null>;
  locator(selector: string): Locator;
  evaluate(fn: (element: Element) => void): Promise<void>;
  fill(value: string): Promise<void>;
  count(): Promise<number>;
  first(): Locator;
  nth(index: number): Locator;
  scrollIntoViewIfNeeded(): Promise<void>;
  filter(options: { visible: boolean }): Locator;
  isVisible(): Promise<boolean>;
  getByRole(role: string, options?: { name?: string | RegExp; exact?: boolean }): Locator;
  or(other: Locator): Locator;
  waitFor(options: { state: "visible"; timeout: number }): Promise<void>;
}
interface Page {
  goto(url: string): Promise<unknown>;
  locator(selector: string): Locator;
  evaluate<T>(fn: () => T): Promise<T>;
  waitForURL(url: (url: URL) => boolean, options?: { timeout?: number }): Promise<void>;
  waitForTimeout(ms: number): Promise<void>;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  getByLabel(text: string, options?: { exact?: boolean }): Locator;
  getByRole(role: string, options?: { name?: string | RegExp; exact?: boolean }): Locator;
  keyboard: { type(text: string): Promise<void>; press(key: string): Promise<void> };
  mouse: { move(x: number, y: number): Promise<void> };
  screenshot(options: { path: string }): Promise<unknown>;
  on(event: "pageerror", listener: (error: Error) => void): void;
}
interface BrowserContext {
  newPage(): Promise<Page>;
  clock: { setFixedTime(time: Date): Promise<void> };
}
interface Browser {
  newContext(options: {
    viewport: { width: number; height: number };
    timezoneId: string;
    locale: string;
    colorScheme: "light" | "dark";
  }): Promise<BrowserContext>;
  close(): Promise<void>;
}
interface Playwright {
  chromium: { launch(): Promise<Browser> };
}

interface Surface {
  readonly name: string;
  /** `{thread}` becomes the seeded thread's path. */
  readonly path: string;
  /** Steps after the page loads, such as opening a right-panel surface. */
  readonly open?: (page: Page) => Promise<void>;
}

const WIDTHS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const;

const visible = (locator: Locator) => locator.filter({ visible: true }).first();

/** Opens a zm surface in the thread's right panel, the way web-smoke does. */
const panel =
  (label: string) =>
  async (page: Page): Promise<void> => {
    await visible(page.getByLabel("Toggle right panel")).click();
    const name = new RegExp(`^${label}`);
    const launcher = visible(page.getByLabel("Open a surface", { exact: true }));
    let item: Locator;
    if ((await launcher.count()) > 0) {
      item = visible(launcher.getByRole("button", { name }));
    } else {
      await visible(page.getByLabel("Add panel surface")).click();
      item = visible(page.getByRole("menuitem", { name }));
    }
    await item.waitFor({ state: "visible", timeout: 10_000 });
    await item.click();
  };

const REPLY = "Use the staging database for the migration, not production.";

// Exact: the composer's "Submit message" button also matches "Message".
async function typeReply(page: Page, send: boolean): Promise<void> {
  await visible(page.getByRole("button", { name: "Message", exact: true })).click();
  await visible(page.getByLabel("Message to the cloud session")).fill(REPLY);
  if (send) await visible(page.getByRole("button", { name: "Send", exact: true })).click();
  await page.mouse.move(0, 0);
}

const cloudRunReply =
  (send: boolean) =>
  async (page: Page): Promise<void> => {
    await panel("Automations")(page);
    await visible(page.getByRole("button", { name: /^Cloud runs/ })).click();
    await typeReply(page, send);
  };

async function composerCloudRunReply(page: Page): Promise<void> {
  // chat.new's keybinding: a narrow window hides the sidebar's New thread button.
  await page.keyboard.press("ControlOrMeta+Shift+O");
  // A select on a wide composer, a menu on a narrow one.
  await visible(page.locator('[data-composer-shortcut~="composer.host"]')).click();
  await visible(
    page
      .getByRole("option", { name: "Web app" })
      .or(page.getByRole("menuitemradio", { name: "Web app" })),
  ).click();
  await visible(page.locator('[contenteditable="true"]')).click();
  await page.keyboard.type("Fix the flaky signup test");
  await page.keyboard.press("Enter");
  await visible(page.getByRole("button", { name: "Message", exact: true })).waitFor({
    state: "visible",
    timeout: 10_000,
  });
  await typeReply(page, false);
}

// Add a surface here: a name, a route, and the steps that open it.
const SURFACES: ReadonlyArray<Surface> = [
  {
    name: "decisions-page",
    path: "/decisions",
    // Unfold answered cards too, so every card state is in the shot.
    open: async (page) => {
      const decided = visible(page.getByRole("button", { name: /^Decided/ }));
      if ((await decided.count()) > 0) await decided.click();
    },
  },
  {
    name: "decisions-page-end",
    path: "/decisions",
    // Every fold but Decided open, from the first fold down: what waits on others.
    open: async (page) => {
      const folded = page.locator(
        'section:not([aria-label="Decided"]) > button[aria-expanded="false"]',
      );
      for (let opened = 0; opened < 12 && (await folded.count()) > 0; opened++) {
        await folded.first().click();
      }
      await page
        .locator("section:has(> button[aria-expanded])")
        .first()
        .evaluate((section) => section.scrollIntoView({ block: "start" }));
    },
  },
  {
    name: "decisions-card",
    path: "/decisions",
    // The first open card unfolded: its face as the reader first sees it.
    open: async (page) => {
      const row = page.locator('[data-zm-row][aria-expanded="false"]').first();
      if ((await row.count()) > 0) await row.click();
    },
  },
  // One decided card at a time, scrolled into view: each card state's outcome line. Rows of the
  // Decided fold only: the "Approved, needs you" lane renders its cards with the same row.
  ...Array.from({ length: 10 }, (_, index) => ({
    name: `decided-card-${index}`,
    path: "/decisions",
    open: async (page: Page) => {
      const fold = page.locator('section[aria-label="Decided"]').first();
      const toggle = fold.locator(":scope > button");
      if ((await toggle.count()) > 0 && (await toggle.getAttribute("aria-expanded")) === "false") {
        await toggle.click();
      }
      const row = fold.locator("[data-zm-decided]").nth(index);
      if ((await row.count()) === 0) return;
      await row.click();
      // The card's end, where its outcome line is, at the bottom of the view.
      await row.locator("xpath=..").evaluate((card) => card.scrollIntoView({ block: "end" }));
    },
  })),
  { name: "chat", path: "{thread}" },
  // The empty panel's launcher: the menu rows in order (ux-principles rule 3).
  {
    name: "panel-menu",
    path: "{thread}",
    open: async (page) => {
      await visible(page.getByLabel("Toggle right panel")).click();
    },
  },
  { name: "decisions-panel", path: "{thread}", open: panel("Decisions") },
  { name: "issues-panel", path: "{thread}", open: panel("Issues") },
  { name: "agents-panel", path: "{thread}", open: panel("Agents") },
  { name: "compute-panel", path: "{thread}", open: panel("Compute") },
  { name: "team-chat-panel", path: "{thread}", open: panel("Team chat") },
  { name: "automations-panel", path: "{thread}", open: panel("Automations") },
  // A Claude row's reply box under Automations > Cloud runs, typed into, then sent.
  { name: "cloud-run-reply", path: "{thread}", open: cloudRunReply(false) },
  { name: "cloud-run-reply-sent", path: "{thread}", open: cloudRunReply(true) },
  // A new thread's Run on > Claude cloud, sent, then its status line's reply box.
  { name: "cloud-run-reply-composer", path: "{thread}", open: composerCloudRunReply },
];

/** How long a page gets after loading for its queries to answer and render. */
const SETTLE_MS = 2_500;

const serverBin = NodePath.join(repoRoot, "apps/server/src/bin.ts");

const { values: args } = NodeUtil.parseArgs({
  options: {
    scenario: { type: "string" },
    surface: { type: "string" },
    out: { type: "string", default: NodePath.join(repoRoot, ".t3/zm-shots/out") },
    dark: { type: "boolean", default: false },
  },
});

async function main() {
  const scenarios = pick(ZM_FIXTURE_SCENARIOS, args.scenario);
  const surfaces = pick(SURFACES, args.surface);
  const root = NodePath.join(repoRoot, ".t3/zm-shots/run");
  const { home, workspace, zm, zmHome } = prepareHome(root);
  const env = stackEnv(zm, zmHome);
  const dev = startDev(env, home, NodePath.join(root, "dev.log"));
  const stopOnSignal = () => void dev.stop().finally(() => process.exit(130));
  process.once("SIGINT", stopOnSignal);
  process.once("SIGTERM", stopOnSignal);

  let browser: Browser | null = null;
  const failures: string[] = [];
  let written = 0;
  try {
    const { webPort, pairing } = await dev.ready;
    const web = `http://localhost:${webPort}`;
    const cli = (...cliArgs: string[]) =>
      NodeChildProcess.execFileSync(process.execPath, [serverBin, ...cliArgs, "--base-dir", home], {
        cwd: repoRoot,
        env,
        encoding: "utf8",
      });
    cli("project", "add", workspace, "--title", "Demo");
    const started = cli(
      "thread",
      "start",
      workspace,
      "Show me around",
      "--title",
      "Morning check",
      "--provider",
      "devReplay",
      "--model",
      "showcase",
      "--wait",
      "--json",
    );
    const { threadId } = JSON.parse(started) as { threadId: string };
    const { environmentId } = (await (await fetch(`${web}/.well-known/t3/environment`)).json()) as {
      environmentId: string;
    };
    const threadPath = `/${environmentId}/${threadId}`;

    const require = NodeModule.createRequire(NodePath.join(repoRoot, "apps/web/package.json"));
    const { chromium } = require("playwright") as Playwright;
    browser = await chromium.launch();
    const context = await browser.newContext({
      viewport: WIDTHS[0],
      timezoneId: "America/Los_Angeles",
      locale: "en-US",
      colorScheme: args.dark ? "dark" : "light",
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => failures.push(`page error: ${error.message}`));
    const { pathname, search, hash } = new URL(pairing);
    await page.goto(`${web}${pathname}${search}${hash}`);
    await page.waitForURL((url) => !url.pathname.startsWith("/pair"), { timeout: 60_000 });
    await context.clock.setFixedTime(new Date(FIXTURE_NOW));

    for (const scenario of scenarios) {
      const dir = NodePath.join(args.out, scenario.name);
      NodeFS.mkdirSync(dir, { recursive: true });
      for (const surface of surfaces) {
        for (const size of WIDTHS) {
          const shot = `${scenario.name}/${surface.name}-${size.width}`;
          await page.setViewportSize(size);
          // Panels and tabs persist in local storage; every shot starts from none.
          await page.evaluate(() => localStorage.clear());
          await page.goto(
            `${web}${surface.path.replace("{thread}", threadPath)}?zmFixture=${scenario.name}`,
          );
          await page.waitForTimeout(SETTLE_MS);
          try {
            await surface.open?.(page);
            await page.waitForTimeout(SETTLE_MS);
          } catch (error) {
            failures.push(`${shot}: could not open: ${(error as Error).message.split("\n")[0]}`);
          }
          await page.screenshot({ path: NodePath.join(dir, `${surface.name}-${size.width}.png`) });
          written += 1;
        }
      }
    }
  } catch (error) {
    failures.push(error instanceof Error ? (error.stack ?? error.message) : String(error));
  } finally {
    await browser?.close().catch(() => undefined);
    await dev.stop();
  }
  console.log(`zm-shots: ${written} screenshots in ${args.out}`);
  if (failures.length > 0) {
    for (const failure of failures) console.error(`zm-shots: ${failure}`);
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(`zm-shots: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
