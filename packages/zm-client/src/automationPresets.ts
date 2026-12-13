// Source presets (zm-eakh.16.3): each fills upstream's webhook fields for one kind of sender, plus
// `session-key`, which sends later events about one thing into one thread. The server's file
// reader and the web's New from preset share this list (docs/zm/automations.md).

export type PresetFilter =
  | {
      readonly path: string;
      readonly op: "equals" | "notEquals" | "startsWith";
      readonly value: string;
    }
  | { readonly path: string; readonly op: "in"; readonly value: ReadonlyArray<string> }
  | { readonly path: string; readonly op: "exists" };

export interface PresetSignature {
  readonly header: string;
  readonly encoding: "hex" | "base64";
  readonly prefix: string;
}

export interface PresetDedupe {
  readonly replayKey?: string;
  readonly coalesceKey?: string;
  readonly coalesceWindowSeconds?: number;
}

export interface AutomationPreset {
  readonly id: string;
  /** Menu text. */
  readonly label: string;
  /** What fires it and how to point the sender at the task's URL, for the new file's description. */
  readonly description: string;
  /** `report` records the sender's result; `agent` starts an agent per event. */
  readonly action: "agent" | "report";
  readonly signature: PresetSignature | null;
  readonly filters: ReadonlyArray<PresetFilter>;
  readonly dedupe: PresetDedupe | null;
  /** Events whose key renders the same continue the thread the first one started. */
  readonly sessionKey: string | null;
  /** The body of a new file: the agent's prompt, or for `report` a note. */
  readonly prompt: string;
}

/** Z3's own senders (the email worker, a test reporter) sign like GitHub, under their own name. */
const Z3_SIGNATURE: PresetSignature = {
  header: "x-z3-signature-256",
  encoding: "hex",
  prefix: "sha256=",
};

const GITHUB_SIGNATURE: PresetSignature = {
  header: "x-hub-signature-256",
  encoding: "hex",
  prefix: "sha256=",
};

const GITHUB_WORKFLOW_RUN: ReadonlyArray<PresetFilter> = [
  { path: "headers.x-github-event", op: "equals", value: "workflow_run" },
  { path: "body.action", op: "equals", value: "completed" },
];

export const AUTOMATION_PRESETS: ReadonlyArray<AutomationPreset> = [
  {
    id: "sentry",
    label: "Sentry issue",
    description:
      "A new or regressed Sentry issue. Sentry: Settings > Developer Settings > internal integration, webhook URL = this task's URL, Issue events on; its client secret is the signing secret.",
    action: "agent",
    signature: { header: "sentry-hook-signature", encoding: "hex", prefix: "" },
    filters: [
      { path: "headers.sentry-hook-resource", op: "equals", value: "issue" },
      { path: "body.action", op: "in", value: ["created", "unresolved"] },
    ],
    dedupe: { replayKey: "{{headers.request-id}}" },
    sessionKey: "{{body.data.issue.id}}",
    prompt: [
      "Sentry issue {{body.data.issue.shortId}} ({{body.action}}): {{body.data.issue.title}}",
      "Project {{body.data.issue.project.slug}}, level {{body.data.issue.level}}, culprit {{body.data.issue.culprit}}.",
      "{{body.data.issue.web_url}}",
      "",
      "Find the cause in this project, then file or update the bug. Later events for this issue arrive in this thread.",
    ].join("\n"),
  },
  {
    id: "sentry-alert",
    label: "Sentry alert rule",
    description:
      "A Sentry issue alert rule fired. Sentry: an internal integration with Alert Rule Action on, webhook URL = this task's URL, then add it as an alert rule's action; its client secret is the signing secret.",
    action: "agent",
    signature: { header: "sentry-hook-signature", encoding: "hex", prefix: "" },
    filters: [{ path: "headers.sentry-hook-resource", op: "equals", value: "event_alert" }],
    dedupe: { replayKey: "{{headers.request-id}}" },
    sessionKey: "{{body.data.event.issue_id}}",
    prompt: [
      "Sentry alert {{body.data.triggered_rule}}: {{body.data.event.title}}",
      "{{body.data.event.web_url}}",
      "",
      "Find the cause in this project, then file or update the bug. Later alerts for this issue arrive in this thread.",
    ].join("\n"),
  },
  {
    id: "github-workflow-failed",
    label: "GitHub workflow failed",
    description:
      "A GitHub Actions run ended in failure. GitHub: repo Settings > Webhooks > Add, payload URL = this task's URL, content type application/json, a secret, event Workflow runs.",
    action: "agent",
    signature: GITHUB_SIGNATURE,
    filters: [
      ...GITHUB_WORKFLOW_RUN,
      {
        path: "body.workflow_run.conclusion",
        op: "in",
        value: ["failure", "timed_out", "startup_failure"],
      },
    ],
    dedupe: { replayKey: "{{headers.x-github-delivery}}" },
    sessionKey:
      "{{body.repository.full_name}} {{body.workflow_run.path}} {{body.workflow_run.head_branch}}",
    prompt: [
      "{{body.workflow_run.name}} ended {{body.workflow_run.conclusion}} on {{body.workflow_run.head_branch}} ({{body.repository.full_name}}, {{body.workflow_run.event}}, commit {{body.workflow_run.head_sha}}).",
      "{{body.workflow_run.html_url}}",
      "",
      "Read the failed jobs' logs, find the cause and fix it or say who should. Later failures of this workflow on this branch arrive in this thread.",
    ].join("\n"),
  },
  {
    id: "github-workflow",
    label: "GitHub workflow result",
    description:
      "Records each GitHub Actions run's result. GitHub: repo Settings > Webhooks > Add, payload URL = this task's URL, content type application/json, a secret, event Workflow runs. Add a filter on body.workflow_run.path to keep one workflow.",
    action: "report",
    signature: GITHUB_SIGNATURE,
    filters: GITHUB_WORKFLOW_RUN,
    dedupe: { replayKey: "{{headers.x-github-delivery}}" },
    sessionKey: null,
    prompt: "Records each run's conclusion; the job runs on GitHub.",
  },
  {
    id: "email",
    label: "Email",
    description:
      "An email to an address Cloudflare Email Routing sends to the Mezze email worker, which posts it here signed with the task's secret (docs/zm/automations.md).",
    action: "agent",
    signature: Z3_SIGNATURE,
    filters: [{ path: "body.messageId", op: "exists" }],
    dedupe: { replayKey: "{{body.messageId}}" },
    sessionKey: "{{body.thread}}",
    prompt: [
      "Email from {{body.from}} to {{body.to}}, subject: {{body.subject}}",
      "",
      "{{body.text}}",
      "",
      "Do what it asks if it is for you; otherwise say who it is for. Replies in this conversation arrive in this thread.",
    ].join("\n"),
  },
  {
    id: "failing-test",
    label: "Failing test",
    description:
      'A test failed. The test job posts {"status": "failed", "test", "file", "error", "url", "run", "branch"} to this task\'s URL, signed with the task\'s secret (docs/zm/automations.md).',
    action: "agent",
    signature: Z3_SIGNATURE,
    filters: [
      { path: "body.status", op: "equals", value: "failed" },
      { path: "body.test", op: "exists" },
    ],
    dedupe: { replayKey: "{{body.run}} {{body.file}} {{body.test}}" },
    sessionKey: "{{body.file}} {{body.test}}",
    prompt: [
      "Test failed: {{body.test}} in {{body.file}} on {{body.branch}}.",
      "{{body.error}}",
      "{{body.url}}",
      "",
      "Find out whether the test or the code is wrong and fix it. Later failures of this test arrive in this thread.",
    ].join("\n"),
  },
];

export const findAutomationPreset = (id: string): AutomationPreset | undefined =>
  AUTOMATION_PRESETS.find((preset) => preset.id === id);

/** A new automation file that uses the preset, for the file editor. */
export const presetFile = (preset: AutomationPreset, projectId: string): string => {
  const lines = [
    "---",
    `name: ${preset.id}`,
    `description: ${JSON.stringify(preset.description)}`,
    `labels: [${preset.action === "report" ? "tests" : "agents"}]`,
    "on:",
    "  webhook:",
    `    preset: ${preset.id}`,
    ...(preset.action === "report" ? ["action: report"] : []),
    ...(preset.action === "agent" ? ["engine: {id: claudeAgent, model: claude-sonnet-5-5}"] : []),
    `project: ${projectId}`,
    "runtime-mode: full-access",
    "---",
    "",
    preset.prompt,
    "",
  ];
  return lines.join("\n");
};
