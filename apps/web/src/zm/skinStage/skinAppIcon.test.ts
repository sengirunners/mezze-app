import { describe, expect, it, vi } from "vite-plus/test";

import { applySkinAppIcon } from "./skinAppIcon";

describe("skin app icon", () => {
  it("restores a stock favicon the unread badge detached while the skin played", async () => {
    const stock = { href: "http://localhost/favicon.ico", type: "" };
    let attached = [stock];
    vi.stubGlobal("document", { querySelectorAll: () => attached });
    try {
      await applySkinAppIcon("commune");
      expect(stock.href.startsWith("data:image/svg+xml")).toBe(true);

      attached = [];
      await applySkinAppIcon(null);
      expect(stock).toEqual({ href: "http://localhost/favicon.ico", type: "" });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
