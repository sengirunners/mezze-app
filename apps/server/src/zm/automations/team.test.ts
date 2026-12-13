import { describe, expect, it } from "vite-plus/test";

import { teamAutomationOf } from "./team.ts";

const envelope = {
  id: "01AUTO",
  project: "sengi",
  kind: "automation",
  name: "nightly-blog-post",
  enabled: true,
  home: "mac-a",
  task_id: "automation:01AUTO",
  rev: 3,
  created: "2026-11-17T00:00:00Z",
  updated: "2026-11-17T00:00:00Z",
};

describe("teamAutomationOf", () => {
  it("reads zm's envelope: an omitted desk and owner, and a health post or none", () => {
    expect(
      teamAutomationOf({
        ...envelope,
        desk: "sengi-marketing",
        health: {
          install: "i1",
          state: "degraded",
          applied_rev: 3,
          last_run_at: "2026-11-17T09:00:00Z",
          last_run_status: "failed",
          as_of: "2026-11-17T09:01:00Z",
          received: "2026-11-17T09:01:01Z",
        },
      }),
    ).toMatchObject({
      owner: null,
      desk: "sengi-marketing",
      taskId: "automation:01AUTO",
      health: {
        state: "degraded",
        lastRunAt: "2026-11-17T09:00:00Z",
        lastRunStatus: "failed",
        nextRunAt: null,
      },
    });
    expect(teamAutomationOf(envelope)).toMatchObject({ desk: null, health: null });
  });
});
