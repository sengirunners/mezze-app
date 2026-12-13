import { baseAnswers, FIXTURE_NOW, type ZmFixtureScenario } from "../scenario.ts";

const minutesAgo = (minutes: number) => Date.parse(FIXTURE_NOW) - minutes * 60_000;

const environment = { name: "web-app", label: "Web app" };
const codexEnvironment = { name: "web-codex", label: "Web app (Codex)" };

const running = {
  runId: "run-claude-1",
  target: "claude-cloud",
  environment,
  sessionUrl: "https://claude.ai/code/session_01demo",
  repo: "ivo/demo",
  launchedAt: minutesAgo(12),
  state: "running",
  note: null,
  pullRequest: null,
};

export const cloudRuns: ZmFixtureScenario = {
  name: "cloud-runs",
  about:
    "A Claude cloud and a Codex cloud environment: a running Claude run, a finished one and a ready Codex one; the accounts reach two more.",
  machines: [
    {
      machine: "ivos-mac",
      person: "ivo",
      answers: {
        ...baseAnswers(),
        "zm.cloudEnvironments": {
          environments: [
            { ...environment, adapter: "claude-cloud", login: null, environmentId: "env_01demo" },
            { ...codexEnvironment, adapter: "codex-cloud", login: null, environmentId: "env_web" },
          ],
          adapters: [
            {
              target: "claude-cloud",
              product: "Claude cloud",
              logins: [],
              captures: true,
              discovers: true,
              needsEnvironmentId: false,
            },
            {
              target: "codex-cloud",
              product: "Codex cloud",
              logins: [],
              captures: false,
              discovers: true,
              needsEnvironmentId: true,
            },
          ],
        },
        "zm.cloudReach": {
          logins: [
            {
              target: "claude-cloud",
              login: null,
              label: "this server's Claude login",
              checkedAt: minutesAgo(4),
              checking: false,
              error: null,
              environments: [
                { name: "Web app", environmentId: "env_01demo" },
                { name: "Data pipeline", environmentId: "env_02demo" },
              ],
            },
            {
              target: "codex-cloud",
              login: null,
              label: "this server's Codex login",
              checkedAt: minutesAgo(4),
              checking: false,
              error: null,
              environments: [{ name: "ivo/demo", environmentId: "e_demo" }],
            },
          ],
        },
        "zm.cloudRuns": {
          runs: [
            running,
            {
              ...running,
              runId: "run-claude-0",
              sessionUrl: "https://claude.ai/code/session_00demo",
              launchedAt: minutesAgo(90),
              state: "pr-opened",
              pullRequest: {
                url: "https://github.com/ivo/demo/pull/7",
                state: "open",
                summary: "Fix the signup form's empty email error",
              },
            },
            {
              ...running,
              runId: "run-codex-0",
              target: "codex-cloud",
              environment: codexEnvironment,
              sessionUrl: "https://chatgpt.com/codex/tasks/task_demo",
              launchedAt: minutesAgo(200),
              state: "ready",
              diff: { files: 2, added: 12, removed: 3 },
            },
          ],
        },
        "zm.cloudRunStatus": running,
        "zm.cloudRunLaunch": {
          runId: running.runId,
          sessionUrl: running.sessionUrl,
          notice: null,
        },
        "zm.cloudRunDiff": {
          runId: "run-codex-0",
          sessionUrl: "https://chatgpt.com/codex/tasks/task_demo",
          diff: 'diff --git a/src/signup.ts b/src/signup.ts\n--- a/src/signup.ts\n+++ b/src/signup.ts\n@@ -1,3 +1,4 @@\n+if (email.trim() === "") return "Enter an email";\n',
        },
        "zm.cloudRunSend": {
          runId: running.runId,
          sessionUrl: running.sessionUrl,
          note: "Sent. Claude Code queued it; its reply is read on claude.ai.",
        },
      },
    },
  ],
};
