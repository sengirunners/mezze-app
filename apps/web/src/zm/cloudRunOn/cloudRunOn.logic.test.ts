import { EnvironmentId } from "@t3tools/contracts";
import type { ZmCloudEnvironmentList, ZmCloudRun } from "@t3tools/zm-client/automations";
import { describe, expect, it } from "vite-plus/test";

import {
  type CloudRunComposerContent,
  type CloudRunLaunch,
  cloudLaunchFailureWords,
  cloudRunOptions,
  cloudRunPollIntervalMs,
  cloudRunRepo,
  cloudRunStatusLine,
  needsStatusRead,
  restoredCloudRunLaunches,
  machineOnlySendBlock,
} from "./cloudRunOn.logic";
import { type CloudRunSendEffects, type CloudRunSendInput, sendToCloudRun } from "./sendToCloudRun";

const environment = (
  name: string,
  label: string,
  login: string | null,
  adapter = "claude-cloud",
) => ({
  name,
  label,
  adapter,
  login,
  environmentId: null,
});

const list = (
  environments: ZmCloudEnvironmentList["environments"],
  logins: ReadonlyArray<{ id: string; label: string }> = [],
): ZmCloudEnvironmentList => ({
  environments,
  adapters: [
    { target: "claude-cloud", logins, captures: true },
    { target: "codex-cloud", logins: [], captures: false },
  ],
});

describe("cloudRunOptions", () => {
  it("lists nothing until the list loads, then Claude cloud's environments and Codex cloud's", () => {
    expect(cloudRunOptions(null)).toEqual([]);
    expect(
      cloudRunOptions(
        list([
          environment("cx", "Web app", null, "codex-cloud"),
          environment("team", "Team pool", null),
          environment("cur", "Cursor", null, "cursor-cloud"),
        ]),
      ),
    ).toEqual([
      { name: "team", label: "Team pool", target: "claude-cloud" },
      { name: "cx", label: "Web app", target: "codex-cloud" },
    ]);
  });

  it("names the account only when environments use more than one login", () => {
    const logins = [{ id: "claude-work", label: "Work" }];
    expect(
      cloudRunOptions(
        list(
          [environment("a", "Hosted", "claude-work"), environment("b", "Pool", "claude-work")],
          logins,
        ),
      ).map((option) => option.label),
    ).toEqual(["Hosted", "Pool"]);
    expect(
      cloudRunOptions(
        list([environment("a", "Hosted", "claude-work"), environment("b", "Hosted", null)], logins),
      ).map((option) => option.label),
    ).toEqual(["Hosted (Work)", "Hosted (this server's login)"]);
  });

  it("marks an environment whose account is not the one signed in now, and only that", () => {
    const account = (matches: boolean | null) => ({ label: "a@example.com", now: "b", matches });
    expect(
      cloudRunOptions(
        list([
          { ...environment("a", "Mine", null), account: account(true) },
          { ...environment("b", "Theirs", null), account: account(false) },
          { ...environment("c", "Unsure", null), account: account(null) },
        ]),
      ).map((option) => option.label),
    ).toEqual(["Mine", "Theirs (other Claude account)", "Unsure"]);
  });
});

const TEXT_ONLY: CloudRunComposerContent = {
  images: 0,
  files: 0,
  terminalContexts: 0,
  previewAnnotations: 0,
  reviewComments: 0,
  threadContexts: 0,
  environmentContexts: 0,
  replying: false,
};

const SERVER = EnvironmentId.make("environment-1");

const sendInput = (overrides: Partial<CloudRunSendInput> = {}): CloudRunSendInput => ({
  prompt: "  Fix the flaky test  ",
  projectId: "project-1",
  environmentId: SERVER,
  environment: { name: "team", label: "Team pool", target: "claude-cloud" },
  listed: true,
  isGitRepo: true,
  content: TEXT_ONLY,
  ...overrides,
});

function recorder(
  launchResult: Awaited<ReturnType<CloudRunSendEffects["launch"]>>,
  composerHasNewText = false,
) {
  const calls = {
    refused: [] as string[],
    launched: [] as Parameters<CloudRunSendEffects["launch"]>[0][],
    cleared: 0,
    restored: [] as string[],
    launches: [] as CloudRunLaunch[],
  };
  const effects: CloudRunSendEffects = {
    refuse: (refusal) => calls.refused.push(refusal.title),
    launch: async (input) => {
      calls.launched.push(input);
      return launchResult;
    },
    clearPrompt: () => {
      calls.cleared += 1;
    },
    restorePrompt: (prompt) => {
      if (composerHasNewText) return false;
      calls.restored.push(prompt);
      return true;
    },
    record: (launch) => calls.launches.push(launch),
    newKey: () => "k1",
  };
  return { calls, effects };
}

const LAUNCHED = {
  ok: true as const,
  value: { runId: "run-1", sessionUrl: "https://claude.ai/code/s1", notice: null },
};

describe("sendToCloudRun", () => {
  it("launches the trimmed prompt in the chosen environment and clears the composer first", async () => {
    const { calls, effects } = recorder(LAUNCHED);
    await sendToCloudRun(sendInput(), effects);
    expect(calls.launched).toEqual([
      { projectId: "project-1", prompt: "Fix the flaky test", environment: "team" },
    ]);
    expect(calls.cleared).toBe(1);
    expect(calls.restored).toEqual([]);
    expect(calls.launches.map((launch) => launch.phase)).toEqual(["starting", "started"]);
  });

  it.each([
    ["an image", { content: { ...TEXT_ONLY, images: 1 } }, "Claude cloud takes text only"],
    [
      "another thread",
      { content: { ...TEXT_ONLY, threadContexts: 2 } },
      "Claude cloud takes text only",
    ],
    ["a reply", { content: { ...TEXT_ONLY, replying: true } }, "Claude cloud takes text only"],
    ["no Git checkout", { isGitRepo: false }, "Claude cloud needs a Git checkout"],
    [
      "an image, for Codex cloud",
      {
        content: { ...TEXT_ONLY, images: 1 },
        environment: { name: "web", label: "Web app", target: "codex-cloud" },
      },
      "Codex cloud takes text only",
    ],
    ["a removed environment", { listed: false }, "That cloud environment is gone"],
  ])("refuses %s before sending and keeps the draft", async (_case, overrides, title) => {
    const { calls, effects } = recorder(LAUNCHED);
    await sendToCloudRun(sendInput(overrides), effects);
    expect(calls.refused).toEqual([title]);
    expect(calls.launched).toEqual([]);
    expect(calls.cleared).toBe(0);
    expect(calls.launches).toEqual([]);
  });

  it("puts the prompt back with the reason in plain words when the launch fails", async () => {
    const { calls, effects } = recorder({
      ok: false,
      message: "claude --cloud needs a terminal, and this server has none to start one in.",
    });
    await sendToCloudRun(sendInput(), effects);
    expect(calls.restored).toEqual(["  Fix the flaky test  "]);
    expect(calls.launches.at(-1)).toEqual({
      key: "k1",
      environmentId: SERVER,
      environmentLabel: "Team pool",
      target: "claude-cloud",
      phase: "failed",
      reason:
        "This server can't open a terminal, and Claude Code needs one to start a cloud session.",
      prompt: null,
    });
  });

  it("keeps the brief on its status line when the composer already holds new text", async () => {
    const { calls, effects } = recorder({ ok: false, message: "Something new went wrong." }, true);
    await sendToCloudRun(sendInput(), effects);
    expect(calls.restored).toEqual([]);
    expect(calls.launches.at(-1)).toMatchObject({
      phase: "failed",
      prompt: "  Fix the flaky test  ",
    });
  });
});

describe("cloudLaunchFailureWords", () => {
  it.each([
    [
      "Claude Code has not been told to trust /work/app, so it stops to ask.",
      "Claude Code doesn't trust this project's folder yet.",
    ],
    ["No cloud environment named team.", "That cloud environment was removed."],
    [
      "claude --cloud created no session. Its output: Not logged in · Please run /login",
      "Claude Code isn't signed in on this server.",
    ],
    [
      "claude --cloud created no session. Its output: repository exceeds 100 MB upload limit",
      "https://claude.ai/connect-github",
    ],
    [
      "claude --cloud created no session. Its output: GitHub isn't connected to your Claude account and the repo is 116.9MB, over the 100MB upload limit. Run /web-setup to connect with your GitHub CLI login, or connect on the web at https://claude.ai/connect-github'.",
      "too big to upload instead (100 MB at most). Run /web-setup to connect with your GitHub CLI login, or connect on the web at https://claude.ai/connect-github. Then send again.",
    ],
    [
      "A cloud run needs a checkout of a GitHub repo: its result comes back as a pull request there.",
      "isn't a GitHub repository",
    ],
    [
      "codex cloud exec exited 1: Not signed in. Please run 'codex login' to sign in with ChatGPT, then re-run 'codex cloud'.",
      "Codex isn't signed in to a ChatGPT account on this server.",
    ],
    [
      "codex cloud exec exited 1: Error: environment 'env_web' not found; run `codex cloud` to list available environments",
      "has no Codex cloud environment with that id.",
    ],
  ])("says %j plainly", (message, expected) => {
    expect(cloudLaunchFailureWords(message)).toContain(expected);
  });

  it("keeps a message it has no plainer words for", () => {
    expect(cloudLaunchFailureWords("Something new went wrong.")).toBe("Something new went wrong.");
    expect(cloudLaunchFailureWords("The prompt is too large.")).toBe("The prompt is too large.");
  });
});

describe("cloudRunStatusLine", () => {
  const started: CloudRunLaunch = {
    key: "k1",
    environmentId: SERVER,
    environmentLabel: "Team pool",
    target: "claude-cloud",
    phase: "started",
    runId: "run-1",
    sessionUrl: "https://claude.ai/code/s1",
  };
  const run = (state: string, pullRequest: ZmCloudRun["pullRequest"]): ZmCloudRun => ({
    runId: "run-1",
    target: "claude-cloud",
    environment: { name: "team", label: "Team pool" },
    sessionUrl: "https://claude.ai/code/s1",
    repo: "acme/app",
    launchedAt: 0,
    state,
    note: null,
    pullRequest,
  });

  it("counts a started run as running until the runs list says otherwise", () => {
    expect(cloudRunStatusLine(started, undefined)).toEqual({
      title: "Claude cloud · Team pool · Running",
      sessionUrl: "https://claude.ai/code/s1",
      pullRequestUrl: null,
      detail: null,
      hasDiff: false,
    });
  });

  it("says it could not read a run its server cannot read, rather than Running", () => {
    expect(
      cloudRunStatusLine(started, undefined, "No cloud run run-1 on this server."),
    ).toMatchObject({
      title: "Claude cloud · Team pool · Could not read",
      detail: "No cloud run run-1 on this server.",
    });
  });

  it("shows Done and the pull request once the run's pull request is merged", () => {
    const line = cloudRunStatusLine(
      started,
      run("done", { url: "https://github.com/acme/app/pull/7", state: "MERGED", summary: "" }),
    );
    expect(line.title).toBe("Claude cloud · Team pool · Done");
    expect(line.pullRequestUrl).toBe("https://github.com/acme/app/pull/7");
  });

  it("names Codex cloud and says how big its change is once it has one", () => {
    const codex: CloudRunLaunch = {
      ...started,
      environmentLabel: "Web app",
      target: "codex-cloud",
      sessionUrl: "https://chatgpt.com/codex/tasks/task_1",
    };
    const codexRun = (state: string, diff: ZmCloudRun["diff"]): ZmCloudRun => ({
      ...run(state, null),
      target: "codex-cloud",
      diff,
    });
    expect(
      cloudRunStatusLine(codex, codexRun("running", { files: 0, added: 0, removed: 0 })),
    ).toMatchObject({ title: "Codex cloud · Web app · Running", detail: null, hasDiff: false });
    expect(
      cloudRunStatusLine(codex, codexRun("ready", { files: 2, added: 12, removed: 3 })),
    ).toMatchObject({
      title: "Codex cloud · Web app · Ready",
      sessionUrl: "https://chatgpt.com/codex/tasks/task_1",
      pullRequestUrl: null,
      detail: "+12 −3 in 2 files",
      hasDiff: true,
    });
    expect(
      cloudRunStatusLine(codex, codexRun("ready", { files: 0, added: 0, removed: 0 })),
    ).toMatchObject({ detail: "No changes", hasDiff: false });
  });
});

describe("machineOnlySendBlock", () => {
  // The composer's Send disable conditions that only a machine's thread has, from ChatView's
  // chain and ChatComposer's; the connection, machine change and project clone reasons are not
  // passed through it, so they stop a cloud send too.
  it.each([
    "Rewinding conversation",
    "Sending feedback",
    "Messages loading",
    "Preparing worktree",
    "Select at least one model.",
    "Update this server to send files with question answers",
    "A mode above the administrator's ceiling",
    "This model cannot send yet",
  ])("%s stands aside for a cloud run and still stops a machine", (reason) => {
    expect(machineOnlySendBlock(true, reason)).toBeNull();
    expect(machineOnlySendBlock(false, reason)).toBe(reason);
  });

  it("passes no reason through either way", () => {
    expect(machineOnlySendBlock(true, null)).toBeNull();
    expect(machineOnlySendBlock(false, null)).toBeNull();
  });
});

describe("restoredCloudRunLaunches", () => {
  const NOW = 100 * 60 * 60_000;
  const run = (runId: string, overrides: Partial<ZmCloudRun> = {}): ZmCloudRun => ({
    runId,
    target: "claude-cloud",
    environment: { name: "team", label: "Team pool" },
    sessionUrl: `https://claude.ai/code/${runId}`,
    repo: "Acme/App",
    launchedAt: NOW - 60_000,
    state: "running",
    note: null,
    pullRequest: null,
    ...overrides,
  });
  const restore = (
    runs: ReadonlyArray<ZmCloudRun> | undefined,
    shown: ReadonlyArray<string> = [],
    repo: string | null = "acme/app",
  ) =>
    restoredCloudRunLaunches({
      runs,
      repo,
      environmentId: SERVER,
      now: NOW,
      shown: new Set(shown),
    });

  it("brings back this project's recent runs, oldest first, as started lines", () => {
    const lines = restore([
      run("new", { launchedAt: NOW - 1_000 }),
      run("old", { launchedAt: NOW - 5_000 }),
    ]);
    expect(lines.map((line) => line.key)).toEqual(["run:old", "run:new"]);
    expect(lines[0]).toMatchObject({
      phase: "started",
      runId: "old",
      sessionUrl: "https://claude.ai/code/old",
      environmentId: SERVER,
      environmentLabel: "Team pool",
    });
  });

  it("leaves out other projects, other targets, old runs, and runs already shown or hidden", () => {
    expect(
      restore(
        [
          run("other-repo", { repo: "acme/other" }),
          run("cursor", { target: "cursor-cloud" }),
          run("stale", { launchedAt: NOW - 25 * 60 * 60_000 }),
          run("shown"),
          run("kept"),
        ],
        ["shown"],
      ).map((line) => line.runId),
    ).toEqual(["kept"]);
  });

  it("restores nothing before the list loads or for a project with no GitHub repo", () => {
    expect(restore(undefined)).toEqual([]);
    expect(restore([run("a")], [], null)).toEqual([]);
  });

  it("restores a Codex cloud run as Codex cloud's", () => {
    const [line] = restore([run("codex", { target: "codex-cloud" })]);
    expect(line).toMatchObject({ runId: "codex", target: "codex-cloud" });
  });

  it("names the default environment when the run has none, for servers that omit it", () => {
    const [line] = restore([run("a", { environment: null })]);
    expect(line?.environmentLabel).toBe("default environment");
  });

  it("reads a status only for a restored run that has not ended", () => {
    const [running, done] = restore([
      run("a", { launchedAt: NOW - 2_000 }),
      run("b", { state: "done", launchedAt: NOW - 1_000 }),
    ]);
    expect(needsStatusRead(running!)).toBe(true);
    expect(needsStatusRead(done!)).toBe(false);
    const { known: _ended, ...unread } = done!;
    expect(needsStatusRead(unread)).toBe(true);
  });
});

describe("cloudRunRepo", () => {
  it("is the ledger's owner/name, or null without both", () => {
    expect(cloudRunRepo({ provider: "github", owner: "acme", name: "app" })).toBe("acme/app");
    expect(cloudRunRepo({ provider: "github", owner: "acme" })).toBeNull();
    expect(cloudRunRepo({ provider: "gitlab", owner: "acme", name: "app" })).toBeNull();
    expect(cloudRunRepo({ owner: "acme", name: "app" })).toBeNull();
    expect(cloudRunRepo(null)).toBeNull();
  });
});

describe("cloudRunPollIntervalMs", () => {
  const HOUR = 60 * 60_000;
  const run = (state: string, launchedAt: number): ZmCloudRun => ({
    runId: "r",
    target: "claude-cloud",
    sessionUrl: "",
    repo: "acme/app",
    launchedAt,
    state,
    note: null,
    pullRequest: null,
  });

  it("asks every minute for the first hour, then every ten minutes for a pull request left open", () => {
    expect(cloudRunPollIntervalMs(run("pr-opened", 0), HOUR)).toBe(60_000);
    expect(cloudRunPollIntervalMs(run("pr-opened", 0), HOUR + 1)).toBe(10 * 60_000);
  });

  it("keeps asking every minute until the first answer", () => {
    expect(cloudRunPollIntervalMs(undefined, 5 * HOUR)).toBe(60_000);
  });

  it("slows a run that is still not settled after the hour, whatever its state", () => {
    expect(cloudRunPollIntervalMs(run("running", 0), HOUR + 1)).toBe(10 * 60_000);
    expect(cloudRunPollIntervalMs(run("running", 0), HOUR)).toBe(60_000);
  });
});
