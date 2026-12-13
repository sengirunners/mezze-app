import { assert, describe, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

// The relay-on wording never runs in CI, where no relay config exists: name the relay here.
vi.mock("./connectName.ts", () => ({ connectName: "T3 Connect" }));

const { NoRunningServerError } = await import("../cli/pair.ts");

describe("t3 pair with a hosted relay", () => {
  it("offers connecting this machine when no server is running", () => {
    const message = new NoRunningServerError({
      checkedStatePaths: [],
      inLinkedWorktree: false,
      serveCommand: "t3 serve",
      connectCommand: "t3 connect",
    }).message;
    assert.include(message, "Start one with `t3 serve`, or connect this machine with T3 Connect:");
    assert.include(message, "`t3 connect`");
  });
});
