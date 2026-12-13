import { describe, expect, it } from "vite-plus/test";

import { publishNotices, savedStore } from "./publishSettings.ts";

const plan = (rest: Partial<Parameters<typeof publishNotices>[0]["plan"]> = {}) => ({
  runningProjects: ["harbor"],
  fileProjects: ["harbor"],
  fileUnreadable: false,
  envWins: false,
  ...rest,
});

describe("publishNotices", () => {
  it("is quiet when the saved list and store are what runs", () => {
    expect(publishNotices({ plan: plan(), storeSaved: null })).toEqual([]);
    expect(
      publishNotices({
        plan: plan(),
        storeSaved: { mode: "zm", runningMode: "zm", envWins: false },
      }),
    ).toEqual([]);
  });

  it("asks for a restart when the saved list or store differs from the running one", () => {
    expect(
      publishNotices({ plan: plan({ fileProjects: ["harbor", "sengi"] }), storeSaved: null }),
    ).toEqual(["Restart this server to publish into the saved list."]);
    expect(
      publishNotices({
        plan: plan(),
        storeSaved: { mode: "zm", runningMode: "z3", envWins: false },
      }),
    ).toEqual(["Restart this server to keep automations in zm records."]);
    expect(
      publishNotices({
        plan: plan(),
        storeSaved: null,
        projectsSaved: { restartNeeded: true },
      }),
    ).toEqual(["Restart this server to publish into the saved list."]);
  });

  it("still asks for the restart after a reload, from the store mode saved for the next start", () => {
    const saved = savedStore({ storeFile: "zm", storeEnvWins: false }, "z3");
    expect(publishNotices({ plan: plan(), storeSaved: saved })).toEqual([
      "Restart this server to keep automations in zm records.",
    ]);
    expect(savedStore({ storeFile: "zm", storeEnvWins: false }, "zm")?.mode).toBe("zm");
    // An older server says nothing about the file.
    expect(savedStore({}, "z3")).toBeNull();
    expect(savedStore({ storeFile: null }, "z3")).toBeNull();
  });

  it("says when the env wins or the file is unreadable, and passes on the empty-list warning", () => {
    const notices = publishNotices({
      plan: plan({ envWins: true, fileUnreadable: true, fileProjects: null }),
      storeSaved: { mode: "zm", runningMode: "z3", envWins: true },
      projectsSaved: { restartNeeded: false, warning: "Empty list." },
    });
    expect(notices).toEqual([
      "The projects file can't be read, so this server keeps automations in Mezze until it is fixed.",
      "Z3_AUTOMATION_PROJECTS is set on this server, so it wins over the list here; change it there and restart.",
      "Empty list.",
      "Z3_AUTOMATION_STORE is set on this server, so it wins over this choice; unset it and restart.",
    ]);
  });
});
