import { describe, expect, it } from "vite-plus/test";

import { nextZmLastLocation, zmRestoreHrefs } from "./lastLocation.logic";

const THREAD = "/env-1/thread-1";

describe("zm last location", () => {
  it("keeps the page under Settings as the place to return to", () => {
    const onThread = nextZmLastLocation(null, THREAD);
    const inSettings = nextZmLastLocation(onThread, "/settings/appearance?machine=m1");
    expect(inSettings).toEqual({ href: "/settings/appearance?machine=m1", returnHref: THREAD });
    expect(nextZmLastLocation(inSettings, "/usage")).toEqual({
      href: "/usage",
      returnHref: THREAD,
    });
  });

  it.each([
    ["a thread", { href: THREAD, returnHref: THREAD }, "/", [THREAD]],
    [
      "a settings page over its thread",
      { href: "/settings/providers", returnHref: THREAD },
      "/",
      [THREAD, "/settings/providers"],
    ],
    [
      "settings opened from the landing page",
      { href: "/settings/general", returnHref: "/" },
      "/",
      ["/settings/general"],
    ],
    [
      "settings with nothing under it",
      { href: "/settings/general", returnHref: null },
      "/",
      ["/settings/general"],
    ],
    [
      "from the draft the landing page opened",
      { href: THREAD, returnHref: THREAD },
      "/draft/d1",
      [THREAD],
    ],
    ["nothing saved", null, "/", []],
    ["a page the user already chose", { href: THREAD, returnHref: THREAD }, "/env-1/thread-2", []],
  ] as const)("restores %s", (_name, saved, current, expected) => {
    expect(zmRestoreHrefs(saved, current)).toEqual(expected);
  });
});
