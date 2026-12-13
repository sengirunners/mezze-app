import type { ZmSession } from "./schema.ts";
import { describe, expect, it } from "vite-plus/test";

import { groupSessions, sessionTitle } from "./sessionGroups.ts";

const session = (overrides: Partial<ZmSession> & Pick<ZmSession, "id">): ZmSession => ({
  address: `mac/${overrides.id}`,
  machine: "mac",
  agent: "claude",
  state: "idle",
  managed: false,
  ...overrides,
});

describe("groupSessions", () => {
  it("puts sessions that need a person first, then each machine's by state and recency", () => {
    const groups = groupSessions([
      session({ id: "a", machine: "dev-02", state: "idle", updated: "2026-11-04T10:00:00Z" }),
      session({ id: "b", machine: "dev-02", state: "running", updated: "2026-11-04T09:00:00Z" }),
      session({ id: "c", machine: "dev-02", state: "idle", updated: "2026-11-04T11:00:00Z" }),
      session({ id: "d", machine: "mac", state: "needs_human" }),
      session({ id: "e", machine: "mac", state: "running" }),
    ]);
    expect(groups.map((group) => [group.label, group.sessions.map((entry) => entry.id)])).toEqual([
      ["Needs you", ["d"]],
      ["dev-02", ["b", "c", "a"]],
      ["mac", ["e"]],
    ]);
  });
});

describe("sessionTitle", () => {
  it("prefers the current task, drops status glyphs, and falls back to the folder", () => {
    expect(sessionTitle(session({ id: "a", term_title: "◐ Harbor rescue" }))).toBe("Harbor rescue");
    expect(sessionTitle(session({ id: "b", cwd: "/Users/me/code/harbor" }))).toBe("harbor");
    expect(sessionTitle(session({ id: "c", cwd: "/" }))).toBe("mac/c");
  });
});
