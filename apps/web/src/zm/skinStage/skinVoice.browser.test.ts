import { describe, expect, it, vi } from "vite-plus/test";

import { applySkinVoice } from "./skinVoice";

describe("skin voice", () => {
  it("renames chrome words, leaves transcript and code alone, and puts everything back", async () => {
    const host = document.createElement("div");
    host.innerHTML = [
      "<span id='chrome'> New thread </span>",
      "<input id='search' placeholder='Search' />",
      "<div data-timeline-row-id='1'><p id='message'>New thread</p></div>",
      "<code id='code'>New thread</code>",
    ].join("");
    document.body.append(host);
    try {
      applySkinVoice({ "New thread": "New five-year plan", Search: "Interrogate" });
      expect(host.querySelector("#chrome")?.textContent).toBe(" New five-year plan ");
      expect(host.querySelector("#search")?.getAttribute("placeholder")).toBe("Interrogate");
      expect(host.querySelector("#message")?.textContent).toBe("New thread");
      expect(host.querySelector("#code")?.textContent).toBe("New thread");

      const late = document.createElement("span");
      late.textContent = "New thread";
      host.append(late);
      await vi.waitFor(() => expect(late.textContent).toBe("New five-year plan"));

      // React reuses a renamed node for another listed word; stopping must not bring back the old one.
      const chrome = host.querySelector("#chrome")!.firstChild as Text;
      chrome.nodeValue = "Search";
      await vi.waitFor(() => expect(chrome.nodeValue).toBe("Interrogate"));

      applySkinVoice(null);
      expect(host.querySelector("#chrome")?.textContent).toBe("Search");
      expect(host.querySelector("#search")?.getAttribute("placeholder")).toBe("Search");
      expect(late.textContent).toBe("New thread");
    } finally {
      applySkinVoice(null);
      host.remove();
    }
  });
});
