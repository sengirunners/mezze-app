import { describe, expect, it } from "vite-plus/test";

import { act, render } from "../test/render";
import {
  CheckIcon,
  applyThemeIcons,
  createLucideIcon,
  registerThemeIcons,
  setIconOverrides,
} from "./icons";

const Egg = createLucideIcon("egg", []);

describe("icon map", () => {
  it("swaps a mounted icon with overrides and the active theme's icons", async () => {
    applyThemeIcons(null);
    registerThemeIcons("easter", { Check: Egg });
    await using screen = await render(<CheckIcon data-testid="icon" className="size-4" />, {
      router: false, // Renders one icon; no route reads it.
    });
    const icon = screen.getByTestId("icon");
    await expect.element(icon).toHaveClass("lucide-check", "size-4");

    await act(() => setIconOverrides({ Check: Egg }));
    await expect.element(icon).toHaveClass("lucide-egg", "size-4");
    await act(() => setIconOverrides(undefined));
    await expect.element(icon).toHaveClass("lucide-check");

    await act(() => applyThemeIcons("easter"));
    await expect.element(icon).toHaveClass("lucide-egg");
    await act(() => applyThemeIcons("ocean"));
    await expect.element(icon).toHaveClass("lucide-check");
    registerThemeIcons("easter", undefined);
  });
});
