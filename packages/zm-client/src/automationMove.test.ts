import { describe, expect, it } from "vite-plus/test";

import { automationMoveFacts, retargetAutomationFile } from "./automationMove.ts";

const FILE = `---
name: Nightly leads
description: Finds new teams worth emailing.
on: daily at 06:30
engine: {id: claudeAgent, model: claude-sonnet-5-5}
project: "mcp:old"
thread: "thread:old"
runtime-mode: full-access
---

Do the work.
`;

describe("retargetAutomationFile", () => {
  it("points the file at the new project, drops the thread and keeps the old clock", () => {
    const moved = retargetAutomationFile(FILE, {
      projectId: "mcp:new",
      sourceZone: "America/Los_Angeles",
    });
    expect(moved).toContain(`project: "mcp:new"`);
    expect(moved).not.toContain("thread:");
    expect(moved).toContain("on: daily at 06:30 America/Los_Angeles");
    expect(moved).toContain("engine:");
    expect(moved?.endsWith("---\n\nDo the work.\n")).toBe(true);
  });

  it("leaves intervals and zoned times alone, and can drop the engine", () => {
    const zoned = FILE.replace("daily at 06:30", "every 2h");
    const moved = retargetAutomationFile(zoned, {
      projectId: "p",
      sourceZone: "UTC",
      dropEngine: true,
    });
    expect(moved).toContain("on: every 2h\n");
    expect(moved).not.toContain("engine:");
    const schedule = FILE.replace(
      "on: daily at 06:30",
      "on:\n  schedule: daily at 06:30 Europe/Berlin\n  manual: true",
    );
    expect(retargetAutomationFile(schedule, { projectId: "p", sourceZone: "UTC" })).toContain(
      "schedule: daily at 06:30 Europe/Berlin\n",
    );
  });

  it("refuses text without frontmatter", () => {
    expect(retargetAutomationFile("just a prompt", { projectId: "p" })).toBeNull();
  });
});

describe("automationMoveFacts", () => {
  it("needs the secret for a signed webhook, including a preset's implied signature", () => {
    expect(automationMoveFacts(FILE)).toEqual({
      needsSecret: false,
      engineId: "claudeAgent",
      pinnedCheckout: null,
    });
    const signed = FILE.replace(
      "on: daily at 06:30",
      "on:\n  webhook:\n    signature: {header: x-hub-signature-256}",
    );
    expect(automationMoveFacts(signed)?.needsSecret).toBe(true);
    const preset = FILE.replace(
      "on: daily at 06:30",
      "on:\n  webhook: {preset: github-workflow-failed}",
    );
    expect(automationMoveFacts(preset)?.needsSecret).toBe(true);
    const unsigned = preset.replace(
      "{preset: github-workflow-failed}",
      "{preset: github-workflow-failed, signature: null}",
    );
    expect(automationMoveFacts(unsigned)?.needsSecret).toBe(false);
  });

  it("names a checkout pinned to this machine", () => {
    const pinned = FILE.replace(
      "runtime-mode",
      "workspace: {type: existing_worktree, worktreePath: /Users/me/wt}\nruntime-mode",
    );
    expect(automationMoveFacts(pinned)?.pinnedCheckout).toBe("/Users/me/wt");
  });
});
