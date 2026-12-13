import type { ZmCloudEnvironmentList, ZmCloudReach } from "@t3tools/zm-client/automations";
import { describe, expect, it } from "vite-plus/test";

import { cloudComputeRows } from "./ZmCloudComputeRows.logic";

const list: ZmCloudEnvironmentList = {
  environments: [
    { name: "web", label: "Web", adapter: "claude-cloud", login: null, environmentId: "env_web" },
    { name: "old", label: "Old", adapter: "claude-cloud", login: null, environmentId: "env_old" },
    { name: "dflt", label: "Default", adapter: "claude-cloud", login: null, environmentId: null },
    { name: "gone", label: "Gone", adapter: "claude-cloud", login: "removed", environmentId: "x" },
    { name: "wrk", label: "Work", adapter: "claude-cloud", login: "work", environmentId: "env_w" },
  ],
  adapters: [
    {
      target: "claude-cloud",
      logins: [{ id: "work", label: "Work account" }],
      captures: true,
      discovers: true,
    },
  ],
};

const login = (over: Partial<ZmCloudReach["logins"][number]>): ZmCloudReach["logins"][number] => ({
  target: "claude-cloud",
  login: null,
  label: "this server's Claude login",
  checkedAt: 1,
  checking: false,
  error: null,
  environments: [],
  ...over,
});

const summary = (rows: ReturnType<typeof cloudComputeRows>) =>
  rows.map((row) => [row.adapter, row.label, row.detail, row.tone]);

describe("cloudComputeRows", () => {
  it("says whether each saved environment's account still lists it, then what nobody saved", () => {
    const reach: ZmCloudReach = {
      logins: [
        login({
          environments: [
            { name: "Web", environmentId: "env_web" },
            { name: "Data", environmentId: "env_data" },
          ],
        }),
        login({ login: "work", label: "Work account", error: "signed out" }),
        login({
          target: "codex-cloud",
          label: "this server's Codex login",
          environments: [{ name: "acme/api", environmentId: "e_api" }],
        }),
      ],
    };
    expect(summary(cloudComputeRows(list, reach))).toEqual([
      ["claude-cloud", "Web", "this server's Claude login", "ok"],
      ["claude-cloud", "Old", "no longer listed", "warn"],
      ["claude-cloud", "Default", "this server's Claude login · its default", "ok"],
      ["claude-cloud", "Gone", "its login is not on this server", "warn"],
      ["claude-cloud", "Work", "Work account · could not check", "unknown"],
      ["claude-cloud", "Data", "this server's Claude login", "ok"],
      ["claude-cloud", "signed out", "Work account", "warn"],
      ["codex-cloud", "acme/api", "this server's Codex login", "ok"],
    ]);
  });

  it("shows logins still being listed or with none, and works without a reach answer", () => {
    const reach: ZmCloudReach = {
      logins: [
        login({ target: "codex-cloud", label: "Codex", checkedAt: null, checking: true }),
        login({ target: "codex-cloud", login: "two", label: "Codex two" }),
      ],
    };
    const other = {
      environments: [
        { name: "o", label: "O", adapter: "codex-cloud", login: "other", environmentId: "e" },
      ],
      adapters: [],
    };
    // Another login's saved environment does not hide that this one has none.
    expect(summary(cloudComputeRows(other, reach))).toEqual([
      ["codex-cloud", "O", "its login is not on this server", "warn"],
      ["codex-cloud", "Listing environments", "Codex", "unknown"],
      ["codex-cloud", "No cloud environments", "Codex two", "unknown"],
    ]);
    expect(summary(cloudComputeRows(list, undefined)).slice(0, 1)).toEqual([
      ["claude-cloud", "Web", "this server's Claude login", "ok"],
    ]);
  });
});
