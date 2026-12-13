import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import type { HqAdapter } from "./hqModel";
import { zmHqSurface } from "./ZmHqSurface";

const environmentId = "env" as EnvironmentId;
const threadRef = { environmentId, threadId: "thread" } as unknown as ScopedThreadRef;
const Surface = zmHqSurface.Content;

const shown = vi.hoisted(() => ({ scenario: "normal", adapters: new Map<string, HqAdapter>() }));
vi.mock(import("./hqAdapter"), async (original) => {
  const { fakeHqAdapter, isHqScenario } = await import("./hqFake");
  return {
    ...(await original()),
    hqAdapter: async () => {
      if (shown.scenario === "unreachable") {
        return {
          ...fakeHqAdapter("normal"),
          status: () => Promise.reject(new Error("no route")),
        };
      }
      if (!isHqScenario(shown.scenario)) throw new Error(`no scenario ${shown.scenario}`);
      const held = shown.adapters.get(shown.scenario) ?? fakeHqAdapter(shown.scenario);
      shown.adapters.set(shown.scenario, held);
      return held;
    },
  };
});

// Layout height, which the dialog's opening scale does not change.
const layoutHeight = (locator: { element: () => Element }) =>
  Number.parseFloat(getComputedStyle(locator.element()).height);

const open = () =>
  // The surface renders no links of its own; routing is not under test.
  render(<Surface environmentId={environmentId} threadRef={threadRef} visible />, {
    router: false,
  });

it("keeps the swap dialog's description and buttons whole on a short phone screen", async () => {
  shown.scenario = "normal";
  await page.viewport(390, 560);
  try {
    await using _screen = await open();
    await userEvent.click(page.getByRole("button", { name: "Swap HQ and standby" }));
    const description = page.getByText("Nothing is lost in a planned move.");
    await expect.element(description).toBeVisible();
    expect(layoutHeight(description)).toBeGreaterThan(16);
    const cancel = page.getByRole("button", { name: "Cancel" });
    expect(layoutHeight(cancel)).toBeGreaterThanOrEqual(44);
  } finally {
    await page.viewport(414, 896);
  }
});

it("asks before Take over acts, and says what is lost", async () => {
  shown.scenario = "hq-down";
  await using _screen = await open();
  const takeOver = page.getByRole("button", { name: "Take over on dev-04" });
  await expect.element(takeOver).toBeDisabled();
  await expect.element(page.getByText("Tick the box to continue.")).toBeVisible();

  await userEvent.click(page.getByRole("checkbox", { name: /I checked/ }));
  await userEvent.click(takeOver);
  await expect.element(page.getByText(/Lost: anything saved on dev-05/)).toBeVisible();
  // Nothing has happened yet: HQ is still the silent machine.
  await expect.element(page.getByText(/dev-05 \(HQ\) has not answered/)).toBeVisible();

  await userEvent.click(page.getByRole("button", { name: "Take over on dev-04" }).last());
  await expect.element(page.getByText("HQ is dev-04. No standby.")).toBeVisible();
});

it("keeps the could-not-reach-HQ buttons a thumb wide on a phone", async () => {
  shown.scenario = "unreachable";
  await page.viewport(390, 700);
  try {
    await using _screen = await open();
    const tryAgain = page.getByRole("button", { name: "Try again" });
    await expect.element(tryAgain).toBeVisible();
    expect(layoutHeight(tryAgain)).toBeGreaterThanOrEqual(44);
    expect(layoutHeight(page.getByRole("button", { name: "Details" }))).toBeGreaterThanOrEqual(44);
  } finally {
    await page.viewport(414, 896);
  }
});
