import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ProviderInstanceId, ScheduledTaskId, ThreadId } from "@t3tools/contracts";
import { AUTOMATION_PRESETS, presetFile } from "@t3tools/zm-client/automationPresets";
import { AUTOMATION_TEMPLATES, templateFile } from "@t3tools/zm-client/automationTemplates";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import * as SecretRequests from "../../secrets/SecretRequests.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as CloudRuns from "../cloudRuns/CloudRuns.ts";
import { CloudRunTarget } from "../cloudRuns/contract.ts";
import * as Automations from "./Automations.ts";
import { parseRunTarget, readAutomationFile, settingsJsonOf } from "./automationFile.ts";
import * as AutomationStore from "./AutomationStore.ts";
import { ZmRunTargets } from "./runTargets.ts";
import * as RunTargets from "./runTargets.ts";
import {
  agreedHash,
  applyFieldsPatch,
  applySettingsPatch,
  compileRecord,
  fileOf,
  intent,
  recordOf,
  recordPatch,
  zmRefusal,
} from "./record.ts";
import { dryRunTask } from "./recordDryRun.ts";

// Shapes from the automations inventory (the automations inventory).
const FILES = {
  agent: `---
name: sentry-triage
description: Reads 24 h of prod Sentry errors; files or updates Production-bugs beads.
labels: [agents, harbor]
family: bead-hygiene
desk: sengi-marketing
share: off
team: harbor
on: daily around 05:00 America/Los_Angeles
engine: {id: claude, model: sonnet, effort: medium}
skills: [sentry-triage]
done: [Each new issue has a Production-bugs bead]
target: zm:dev-05
timeout-minutes: 30
safe-outputs: {bead-write: 20, pr-merge: 0}
owner: harbor-921e5.4
digest: {every: 3 runs}
project: project:test
runtime-mode: full-access
---

Read the last 24 hours of production errors.
File or update a Production-bugs bead for each new issue.
`,
  report: `---
name: e2e
description: Browser artifact and Playwright e2e on Sengi.
labels: [tests]
family: nightly-suite
on: 17 9 * * * UTC
action: report
owner: harbor
digest: {every: 7d}
project: project:test
runtime-mode: full-access
---
`,
  manual: `---
name: owner-packet
labels: [business]
on: {manual: true}
engine: {id: claudeAgent, model: claude-haiku-5-5}
engine-fallback:
  - {id: codex, model: gpt-5}
  - {id: claudeAgent, model: claude-sonnet-5-5}
concurrency: allow
enabled: false
project: project:test
runtime-mode: auto
---

Build the owner packet.
`,
  webhook: `---
name: ci-red
labels: [watchdogs]
on:
  webhook:
    filters:
      - {path: headers.x-github-event, op: equals, value: workflow_run}
      - {path: body.workflow_run.conclusion, op: in, value: [failure, timed_out]}
      - {path: body.repository.full_name, op: in, value: ["{{scope.repos}}"]}
    dedupe: {coalesce-key: "{{body.workflow_run.head_sha}}", coalesce-window-seconds: 300}
engine: {id: claudeAgent, model: claude-haiku-5-5}
scope: harbor
project: project:test
runtime-mode: auto-accept-edits
interaction-mode: plan
noop: expected
---

Find why {{body.workflow_run.name}} failed and fix it.
`,
  run: `---
name: nightly-e2e
labels: [tests]
on:
  schedule:
    - {cron: 17 9 * * *}
action: run
run: {script: test:e2e, ref: main, args: [--shard, 1/4]}
target: run:e2e-box
catch-up: 12h
project: project:test
workspace: {type: worktree, baseRef: main, startFromOrigin: true}
runtime-mode: full-access
permissions: {contents: read}
---

Runs the e2e suite on a clean checkout of main.
`,
  settings: `---
name: growth-unit
on: {manual: true}
action: run
run: {script: growth-unit}
settings:
  max_posts: {type: number, value: 3, help: Posts per run at most}
  channel: {type: enum, value: x, options: [x, linkedin]}
  dry-run: {type: boolean, value: false}
  query: {type: string, value: it's "quoted" $(x)}
  lead.window: {type: duration, value: 12h, min: 1h}
target: run:growth-box
project: project:test
runtime-mode: full-access
---
`,
  approvedRun: `---
name: release-smoke
on:
  schedule:
    - {cron: 0 6 * * *}
action: run
run: {script: smoke, ref: release}
target: run:smoke-box
approve: owner
project: project:test
runtime-mode: full-access
---

Waits for the owner before it spends compute.
`,
};

// A preset plus what the file adds: the file reads back the same, the task holds the whole set.
const PRESET_FILE = `---
name: ci-failures
labels: [watchdogs]
on:
  webhook:
    preset: github-workflow-failed
    filters:
      - {path: body.workflow_run.head_branch, op: equals, value: main}
    dedupe: {coalesce-key: "{{body.workflow_run.head_sha}}"}
engine: {id: claudeAgent, model: claude-sonnet-5-5}
project: project:test
runtime-mode: full-access
---

Find why {{body.workflow_run.name}} failed on main.
`;

const services = Layer.provideMerge(
  ScheduledTaskService.layer,
  Layer.mergeAll(
    ManagedPolicy.layerTest(),
    Layer.mock(ThreadLaunchService.ThreadLaunchService)({
      isNonGitProject: () => Effect.succeed(false),
    }),
    Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      isScratchProject: () => Effect.succeed(false),
    }),
    Layer.mock(ThreadManagementService.ThreadManagementService)({}),
    Layer.mock(SecretRequests.SecretRequests)({}),
    // What the cloud runs the file tools build for themselves need.
    Layer.mock(PtyAdapter.PtyAdapter)({}),
    Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
    ServerSettings.ServerSettingsService.layerTest(),
    ServerConfig.layerTest("/projects", { prefix: "z3-automation-file-test-" }),
    NodeCrypto.layer,
    Scheduler.layer,
  ),
).pipe(Layer.provideMerge(NodeServices.layer));

/** The clock is set before the scheduler starts, or it replays every poll since 1970. */
const withServices = <A, E>(
  body: Effect.Effect<A, E, Layer.Success<typeof services> | SqlClient.SqlClient>,
) =>
  Effect.scoped(
    TestClock.setTime(Date.parse("2026-11-05T12:00:00Z")).pipe(
      Effect.andThen(Layer.build(services)),
      Effect.flatMap((context) => Effect.provideContext(body, context)),
    ),
  ).pipe(Effect.provide(SqlitePersistence.layerMemory));

describe("automation files", () => {
  it.effect.each(Object.entries(FILES))("%s round-trips through the store", ([, file]) =>
    withServices(
      Effect.gen(function* () {
        const automations = yield* Automations.make;
        const saved = yield* automations.putFile({ text: file });
        assert.equal(saved.text, file);
        assert.equal((yield* automations.getFile(saved.taskId)).text, file);
        const again = yield* automations.putFile({ taskId: saved.taskId, text: saved.text });
        assert.equal(again.text, file);
      }),
    ),
  );

  it.effect("saves `target: cloud:<name>` for an environment added to the server", () =>
    withServices(
      Effect.gen(function* () {
        const cloudRuns = yield* CloudRuns.make().pipe(
          Effect.provideService(ZmRunTargets, RunTargets.unavailable),
        );
        yield* cloudRuns.addEnvironment({
          name: "team-pool",
          label: "",
          // Codex records no account, so adding it never starts a CLI.
          adapter: "codex-cloud",
          login: null,
          environmentId: "env_team",
        });
        const automations = yield* Automations.make;
        const saved = yield* automations.putFile({
          text: FILES.agent.replace("target: zm:dev-05", "target: cloud:team-pool"),
        });
        assert.include(saved.text, "target: cloud:team-pool");
      }),
    ),
  );

  it.effect("runs an agent file that names no engine on Claude Sonnet, never Codex", () =>
    withServices(
      Effect.gen(function* () {
        const automations = yield* Automations.make;
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService;
        const { text } = yield* automations.putFile({
          text: "---\nname: nightly-notes\non: hourly\nproject: project:test\nruntime-mode: auto\n---\n\nWrite the notes.\n",
        });
        const selection = (yield* scheduled.list()).tasks[0]?.modelSelection;
        assert.equal(selection?.instanceId, "claudeAgent");
        assert.equal(selection?.model, "claude-sonnet-5-5");
        assert.include(text, "engine: {id: claudeAgent, model: claude-sonnet-5-5}");
      }),
    ),
  );

  it.effect("drops schedule text a later edit outside the file made stale", () =>
    withServices(
      Effect.gen(function* () {
        const automations = yield* Automations.make;
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService;
        const { taskId } = yield* automations.putFile({ text: FILES.agent });
        const task = (yield* scheduled.list()).tasks[0];
        if (task === undefined) return assert.fail("no task");
        yield* scheduled.upsert({
          ...task,
          id: ScheduledTaskId.make(taskId),
          schedule: { type: "interval", everyMs: 3_600_000 },
        });
        const { text } = yield* automations.getFile(taskId);
        assert.include(text, "\non: hourly\n");
        const [summary] = (yield* automations.list()).automations;
        assert.deepInclude(summary, {
          scheduleText: "hourly",
          desk: "sengi-marketing",
          share: "off",
        });
      }),
    ),
  );

  it.effect("lifts a desk, share and team an older save kept as unknown keys", () =>
    withServices(
      Effect.gen(function* () {
        const automations = yield* Automations.make;
        const sql = yield* SqlClient.SqlClient;
        const { taskId } = yield* automations.putFile({ text: FILES.agent });
        yield* sql`UPDATE zm_automation_meta SET meta_json = json_set(
          json_remove(meta_json, '$.desk', '$.share', '$.team'),
          '$.extra', json('{"desk": "sengi-marketing", "share": false, "team": "harbor"}'))
          WHERE task_id = ${taskId}`;
        const [summary] = (yield* automations.list()).automations;
        assert.deepInclude(summary, { desk: "sengi-marketing", share: "off" });
        assert.equal((yield* automations.getFile(taskId)).text, FILES.agent);
      }),
    ),
  );

  it.effect("drops catch-up when an edit elsewhere makes the schedule an interval", () =>
    withServices(
      Effect.gen(function* () {
        const automations = yield* Automations.make;
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService;
        const { taskId, text: saved } = yield* automations.putFile({ text: FILES.run });
        assert.include(saved, "\ncatch-up: 12h\n");
        const task = (yield* scheduled.list()).tasks[0];
        if (task === undefined) return assert.fail("no task");
        yield* scheduled.upsert({
          ...task,
          id: ScheduledTaskId.make(taskId),
          schedule: { type: "interval", everyMs: 3_600_000 },
        });
        const { text } = yield* automations.getFile(taskId);
        assert.notInclude(text, "catch-up");
        // The file it writes saves back unchanged.
        assert.equal((yield* automations.putFile({ taskId, text })).text, text);
      }),
    ),
  );

  it.effect("fills a preset's webhook fields and writes back only what the file changed", () =>
    withServices(
      Effect.gen(function* () {
        const automations = yield* Automations.make;
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService;
        const saved = yield* automations.putFile({ text: PRESET_FILE, secret: "s3cret" });
        assert.equal(saved.text, PRESET_FILE);
        const task = (yield* scheduled.list()).tasks[0];
        if (task === undefined || task.schedule.type !== "webhook") return assert.fail("no task");
        assert.deepEqual(task.schedule.signature, {
          header: "x-hub-signature-256",
          encoding: "hex",
          prefix: "sha256=",
        });
        assert.deepEqual(task.schedule.dedupe, {
          replayKey: "{{headers.x-github-delivery}}",
          coalesceKey: "{{body.workflow_run.head_sha}}",
        });
        assert.deepEqual(task.schedule.filters, [
          { path: "headers.x-github-event", op: "equals", value: "workflow_run" },
          { path: "body.action", op: "equals", value: "completed" },
          {
            path: "body.workflow_run.conclusion",
            op: "in",
            value: ["failure", "timed_out", "startup_failure"],
          },
          { path: "body.workflow_run.head_branch", op: "equals", value: "main" },
        ]);
        assert.isTrue(task.webhook?.hasSecret);
        // A later save without the secret keeps the stored one.
        const again = yield* automations.putFile({ taskId: saved.taskId, text: saved.text });
        assert.equal(again.text, PRESET_FILE);

        // An edit elsewhere drops a preset filter: the file can't say that, so it names no preset.
        yield* scheduled.upsert({
          ...task,
          id: ScheduledTaskId.make(saved.taskId),
          schedule: { ...task.schedule, filters: task.schedule.filters?.slice(1) ?? [] },
        });
        const { text } = yield* automations.getFile(saved.taskId);
        assert.notInclude(text, "preset:");
        assert.include(text, "header: x-hub-signature-256");
        assert.include(text, 'session-key: "{{body.repository.full_name}}');
        const reread = yield* automations.putFile({ taskId: saved.taskId, text });
        assert.equal(reread.text, text);
      }),
    ),
  );

  it.effect(
    "needs the signing secret a preset's signature checks, and a signature for a secret",
    () =>
      withServices(
        Effect.gen(function* () {
          const automations = yield* Automations.make;
          const unsigned = yield* Effect.flip(automations.putFile({ text: PRESET_FILE }));
          assert.include(unsigned.message, "signing secret");
          const stray = yield* Effect.flip(automations.putFile({ text: FILES.agent, secret: "s" }));
          assert.equal(stray._tag, "AutomationFileError");
          const listed = yield* ScheduledTaskService.ScheduledTaskService.pipe(
            Effect.flatMap((service) => service.list()),
          );
          assert.lengthOf(listed.tasks, 0);
        }),
      ),
  );

  it.effect.each(AUTOMATION_PRESETS.map((preset) => [preset.id, preset] as const))(
    "saves the new file the %s preset opens",
    ([, preset]) =>
      withServices(
        Effect.gen(function* () {
          const automations = yield* Automations.make;
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService;
          const saved = yield* automations.putFile({
            text: presetFile(preset, "project:test"),
            ...(preset.signature === null ? {} : { secret: "s3cret" }),
          });
          const task = (yield* scheduled.list()).tasks[0];
          assert.equal(task?.schedule.type, "webhook");
          if (task?.schedule.type !== "webhook") return;
          assert.equal(task.schedule.signature?.header ?? null, preset.signature?.header ?? null);
          assert.lengthOf(task.schedule.filters ?? [], preset.filters.length);
          assert.include(saved.text, `preset: ${preset.id}`);
          assert.notInclude(saved.text, "session-key");
          assert.equal((yield* automations.getFile(saved.taskId)).text, saved.text);
        }),
      ),
  );

  it.effect.each([
    ...AUTOMATION_TEMPLATES.map((template) => [template.id, template] as const),
    ["a project-level template", { ...AUTOMATION_TEMPLATES[0]!, level: "project" }],
    ["a workspace-level template", { ...AUTOMATION_TEMPLATES[0]!, level: "workspace" }],
  ] as const)("saves the file %s writes and reads it back the same", ([, template]) =>
    withServices(
      Effect.gen(function* () {
        const automations = yield* Automations.make;
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService;
        const text = templateFile(
          template,
          { projectId: "project:test", scope: "harbor" },
          { Caps: "1 job" },
        );
        const saved = yield* automations.putFile({ text });
        const task = (yield* scheduled.list()).tasks[0];
        assert.equal(task?.schedule.type, "fixed_time");
        assert.equal(task?.workspaceStrategy.type, "worktree");
        assert.equal(text.includes("scope: harbor"), template.level === "project");
        assert.include(text, `template: ${template.id}@${template.version}`);
        assert.include(task?.prompt ?? "", "## Settings");
        assert.equal(saved.text, text);
        assert.equal((yield* automations.getFile(saved.taskId)).text, text);
      }),
    ),
  );

  it.effect.each([
    ["no frontmatter", "Just a prompt."],
    [
      "a secret",
      FILES.webhook.replace(
        "    filters:",
        "    signature: {header: x, encoding: hex, prefix: '', secret: hunter2}\n    filters:",
      ),
    ],
    ["schedule and webhook", FILES.webhook.replace("on:\n", "on:\n  schedule: hourly\n")],
    ["an empty agent prompt", FILES.agent.split("---\n\n")[0] + "---\n"],
    ["a digest cadence it cannot read", FILES.agent.replace("every: 3 runs", "every: weekly")],
    ["a digest with no cadence", FILES.agent.replace("digest: {every: 3 runs}", "digest: true")],
    ["an unreadable schedule", FILES.agent.replace("daily around", "sometimes around")],
    [
      "safe-outputs as a list",
      FILES.agent.replace("{bead-write: 20, pr-merge: 0}", "[bead-write]"),
    ],
    ["an unknown safe-outputs kind", FILES.agent.replace("pr-merge: 0", "pr-open: 1")],
    ["a safe-outputs count past 1000", FILES.agent.replace("bead-write: 20", "bead-write: 1001")],
    ["an unknown preset", PRESET_FILE.replace("github-workflow-failed", "jenkins")],
    [
      "a scope that is not a zm project slug",
      FILES.webhook.replace("scope: harbor", "scope: On Call"),
    ],
    [
      "a scope placeholder outside an in list",
      FILES.webhook.replace(
        'op: in, value: ["{{scope.repos}}"]',
        'op: equals, value: "{{scope.repos}}"',
      ),
    ],
    [
      "a scope placeholder other than scope.repos",
      FILES.webhook.replace('["{{scope.repos}}"]', '["{{scope.repo}}"]'),
    ],
    [
      "a session key and a thread",
      FILES.webhook
        .replace(
          "    filters:",
          '    session-key: "{{body.workflow_run.head_branch}}"\n    filters:',
        )
        .replace("project: project:test", "project: project:test\nthread: thread:1"),
    ],
    [
      "thread-mode new_thread with a thread",
      FILES.agent.replace(
        "project: project:test",
        "project: project:test\nthread: thread:1\nthread-mode: new_thread",
      ),
    ],
    [
      "an unknown thread-mode",
      FILES.agent.replace("project: project:test", "project: project:test\nthread-mode: forever"),
    ],
    [
      "a session key kept in one thread",
      FILES.webhook
        .replace("    filters:", '    session-key: "{{body.issue.id}}"\n    filters:')
        .replace("project: project:test", "project: project:test\nthread-mode: continue"),
    ],
    [
      "an engine fallback kept in one thread",
      FILES.manual.replace("runtime-mode: auto", "runtime-mode: auto\nthread-mode: fresh_session"),
    ],
    [
      "a session key on a reporting task",
      FILES.report.replace(
        "on: 17 9 * * * UTC",
        'on: {schedule: 17 9 * * * UTC, webhook: {session-key: "{{body.id}}"}}',
      ),
    ],
    [
      "an engine fallback on a zm machine target",
      FILES.agent.replace("skills:", "engine-fallback: [claudeAgent]\nskills:"),
    ],
    [
      "an engine fallback with no model",
      FILES.manual.replace("  - {id: codex, model: gpt-5}", "  - grok"),
    ],
    [
      "an engine fallback on a bound thread",
      FILES.manual.replace("project: project:test", "project: project:test\nthread: thread:1"),
    ],
    [
      "a desk that is not one slug",
      FILES.agent.replace("desk: sengi-marketing", "desk: Sengi Marketing"),
    ],
    [
      "a desk longer than zm takes",
      FILES.agent.replace("desk: sengi-marketing", `desk: ${"a".repeat(49)}`),
    ],
    ["a share other than on or off", FILES.agent.replace("share: off", "share: team")],
    ["a team that is not a zm project", FILES.agent.replace("team: harbor", "team: Harbor Team")],
    [
      "a session key that is not a template",
      FILES.webhook.replace("    filters:", "    session-key: issue\n    filters:"),
    ],
  ] as const)("refuses a file with %s", ([, file]) =>
    withServices(
      Effect.gen(function* () {
        const automations = yield* Automations.make;
        const result = yield* Effect.flip(automations.putFile({ text: file }));
        assert.equal(result._tag, "AutomationFileError");
        assert.lengthOf(
          (yield* ScheduledTaskService.ScheduledTaskService.pipe(
            Effect.flatMap((service) => service.list()),
          )).tasks,
          0,
        );
      }),
    ),
  );
});

const runFile = (lines: string) =>
  `---\nname: nightly-e2e\non: hourly\naction: run\n${lines}project: project:test\n---\n`;
const read = (text: string) =>
  readAutomationFile(text, {
    existing: null,
    localZone: "UTC",
    nowMs: Date.parse("2026-11-05T12:00:00Z"),
    cloudNames: ["claude-cloud", "codex-cloud", "cursor-cloud", "team-pool"],
  });

describe("action: run files", () => {
  it("reads a script, a ref and args against a run target, with or without a project", () => {
    for (const target of ["run:e2e-box", "run:zm-core/e2e.box_2"]) {
      const result = read(runFile(`run: {script: test:e2e}\ntarget: ${target}\n`));
      assert.isTrue(result.ok, JSON.stringify(result));
      if (result.ok) {
        assert.equal(result.meta.target, target);
        assert.deepEqual(result.meta.run, { script: "test:e2e" });
      }
    }
    assert.deepEqual(parseRunTarget("run:pc/e2e"), { project: "pc", binding: "e2e" });
    assert.deepEqual(parseRunTarget("run:e2e"), { project: null, binding: "e2e" });
  });

  it("refuses a run with no run target, a bad one, or a bad run block", () => {
    const refused = (lines: string, message: string) => {
      const result = read(runFile(lines));
      assert.isFalse(result.ok, lines);
      if (!result.ok) assert.include(result.error, message, lines);
    };
    refused("run: {script: a}\n", "needs `target: run:<binding>`");
    refused("run: {script: a}\ntarget: this\n", "needs `target: run:<binding>`");
    refused("run: {script: a}\ntarget: zm:m1\n", "needs `target: run:<binding>`");
    refused("run: {script: a}\ntarget: run:Box\n", "needs `target: run:<binding>`");
    refused("run: {script: a}\ntarget: run:a/b/c\n", "needs `target: run:<binding>`");
    refused("target: run:box\n", "needs `run:");
    refused("run: test\ntarget: run:box\n", "`run` must be a map");
    refused("run: {ref: main}\ntarget: run:box\n", "`run.script` is required");
    refused("run: {script: 'a b'}\ntarget: run:box\n", "`run.script`");
    refused("run: {script: 'a;rm -rf /'}\ntarget: run:box\n", "`run.script`");
    refused("run: {script: '$(x)'}\ntarget: run:box\n", "`run.script`");
    refused("run: {script: a, ref: 'main branch'}\ntarget: run:box\n", "`run.ref`");
    refused("run: {script: a, args: [1]}\ntarget: run:box\n", "`run.args`");
    refused("run: {script: a, cmd: x}\ntarget: run:box\n", "`run.cmd` is not supported");
  });
});

describe("settings", () => {
  const withSettings = (lines: string) =>
    runFile(`run: {script: a}\ntarget: run:box\nsettings:\n${lines}`);

  it("reads each type, keeps a type zm adds later whole, and hands the values over sorted", () => {
    const result = read(FILES.settings);
    assert.isTrue(result.ok, JSON.stringify(result));
    if (!result.ok) return;
    assert.deepEqual(result.meta.settings["lead.window"], {
      type: "duration",
      value: "12h",
      min: "1h",
    });
    assert.equal(
      settingsJsonOf(result.meta.settings),
      '{"channel":"x","dry-run":false,"lead.window":"12h","max_posts":3,"query":"it\'s \\"quoted\\" $(x)"}',
    );
    assert.isNull(settingsJsonOf({}));
  });

  it("refuses what zm would refuse", () => {
    const refused = (lines: string, message: string) => {
      const result = read(withSettings(lines));
      assert.isFalse(result.ok, lines);
      if (!result.ok) assert.include(result.error, message, lines);
    };
    refused("  - a\n", "`settings` must be a map");
    refused("  a b: {type: string, value: x}\n", "`settings.a b`: a key is");
    refused("  a: 3\n", "`settings.a` must be a map with `type` and `value`");
    refused("  a: {value: 3}\n", "`settings.a` must be a map with `type` and `value`");
    refused("  a: {type: number}\n", "`settings.a.value` is required");
    refused("  a: {type: number, value: null}\n", "`settings.a.value` is required");
    refused("  a: {type: number, value: '3'}\n", "`settings.a.value` is not a number");
    refused("  a: {type: number, value: .inf}\n", "`settings.a.value` is not a number");
    refused("  a: {type: string, value: 3}\n", "is not a string (quote it)");
    refused("  a: {type: boolean, value: yes}\n", "is not a boolean");
    refused("  a: {type: enum, value: z, options: [x, y]}\n", "must be one of its options: x, y");
    refused("  a: {type: enum, value: x}\n", "an enum lists 1 to 50 options");
    refused("  a: {type: enum, value: x, options: [x, x]}\n", "lists an option twice");
    refused("  a: {type: string, value: x, options: [x]}\n", "only an enum has options");
    refused("  a: {type: string, value: x, min: 1}\n", "`settings.a.min` is not supported");
    refused('  a: {type: string, value: x, help: "two\\nlines"}\n', "must be one line of text");
    refused(
      Array.from({ length: 51 }, (_, i) => `  k${i}: {type: boolean, value: true}\n`).join(""),
      "at most 50 keys",
    );
    // zm counts the map as Go writes it, `<` as six bytes: 584 of them are 3,504.
    refused(`  a: {type: string, value: "${"<".repeat(584)}"}\n`, "come to 3512 bytes");
    assert.isTrue(read(withSettings(`  a: {type: string, value: "${"<".repeat(582)}"}\n`)).ok);
  });
});

describe("target: cloud", () => {
  const cloud = (target: string) => FILES.agent.replace("target: zm:dev-05", `target: ${target}`);

  it("reads a built-in target or a named cloud environment on an agent task", () => {
    for (const target of ["cloud:claude-cloud", "cloud:team-pool"]) {
      const result = read(cloud(target));
      assert.isTrue(result.ok, JSON.stringify(result));
      if (result.ok) assert.equal(result.meta.target, target);
    }
  });

  it("refuses an unknown cloud, a task that starts no agent, a fallback or a bound thread", () => {
    const refused = (text: string, message: string) => {
      const result = read(text);
      assert.isFalse(result.ok, text);
      if (!result.ok) assert.include(result.error, message, text);
    };
    refused(
      cloud("cloud:nowhere"),
      "`target: cloud:nowhere` names no cloud target or environment; known: claude-cloud, codex-cloud, cursor-cloud, team-pool.",
    );
    refused(cloud("cloud:potluck"), "names no cloud target or environment");
    refused(
      FILES.report.replace("action: report", "action: report\ntarget: cloud:claude-cloud"),
      "applies to an agent task",
    );
    const manual = FILES.manual.replace(
      "project: project:test",
      "project: project:test\ntarget: cloud:claude-cloud",
    );
    refused(manual, "can't follow `target: cloud:<name>`");
    refused(
      cloud("cloud:claude-cloud").replace(
        "project: project:test",
        "project: project:test\nthread: thread:1",
      ),
      "has no thread here",
    );
  });
});

describe("approve: owner", () => {
  const approved = (extra: string) =>
    runFile(`run: {script: test:e2e}\ntarget: run:box\napprove: owner\n${extra}`);

  it("reads on an action: run task, and is null when absent", () => {
    const result = read(approved(""));
    assert.isTrue(result.ok, JSON.stringify(result));
    if (result.ok) assert.equal(result.meta.approve, "owner");
    const plain = read(runFile("run: {script: test:e2e}\ntarget: run:box\n"));
    assert.isTrue(plain.ok);
    if (plain.ok) assert.isNull(plain.meta.approve);
  });

  it("refuses anything but owner, and any other action", () => {
    const bad = read(approved("").replace("approve: owner", "approve: anyone"));
    assert.isFalse(bad.ok);
    if (!bad.ok) assert.include(bad.error, "`approve` must be `owner`");
    const agent = read(
      "---\nname: a\non: hourly\napprove: owner\nproject: project:test\n---\nDo it\n",
    );
    assert.isFalse(agent.ok);
    if (!agent.ok) assert.include(agent.error, "only applies with `action: run`");
  });
});

describe("catch-up", () => {
  const daily = (extra: string, on = "daily at 05:00") =>
    `---\nname: sweep\non: ${on}\n${extra}project: project:test\n---\nSweep.\n`;

  it("reads a duration on a time-of-day schedule, and is null when absent", () => {
    const result = read(daily("catch-up: 12h\n"));
    assert.isTrue(result.ok, JSON.stringify(result));
    if (result.ok) assert.equal(result.meta.catchUp, "12h");
    const plain = read(daily(""));
    assert.isTrue(plain.ok);
    if (plain.ok) assert.isNull(plain.meta.catchUp);
  });

  it("refuses an unreadable or out-of-range window, and a schedule with no time of day", () => {
    for (const value of ["soon", "12", "0m", "30s", "8d", "[12h]"]) {
      const result = read(daily(`catch-up: ${value}\n`));
      assert.isFalse(result.ok, value);
      if (!result.ok) assert.include(result.error, "`catch-up` must be a duration");
    }
    const hourly = read(daily("catch-up: 12h\n", "hourly"));
    assert.isFalse(hourly.ok);
    if (!hourly.ok) assert.include(hourly.error, "applies to a schedule at a time of day");
  });
});

describe("zm records", () => {
  const context = {
    localZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    nowMs: Date.parse("2026-11-05T12:00:00Z"),
    cloudNames: CloudRunTarget.literals,
  };
  const withMode = (text: string, mode: string) =>
    text.replace(/\n---\n/, `\nthread-mode: ${mode}\n---\n`);
  const sources: ReadonlyArray<readonly [string, string, string | undefined]> = [
    ...Object.entries(FILES).map(([name, text]) => [name, text, undefined] as const),
    ["a preset with additions", PRESET_FILE, "s3cret"],
    ...AUTOMATION_PRESETS.map(
      (preset) =>
        [
          `preset ${preset.id}`,
          presetFile(preset, "project:test"),
          preset.signature === null ? undefined : "s3cret",
        ] as const,
    ),
    ...AUTOMATION_TEMPLATES.map(
      (template) =>
        [
          `template ${template.id}`,
          templateFile(template, { projectId: "project:test", scope: "harbor" }),
          undefined,
        ] as const,
    ),
  ];
  const cases = sources.flatMap(([name, text, secret]) =>
    ["new_thread", "continue", "fresh_session"].map(
      (mode) => [`${name}, ${mode}`, withMode(text, mode), secret, mode] as const,
    ),
  );

  it.effect.each(cases)(
    "%s splits into a record and joins back unchanged",
    ([, text, secret, mode]) =>
      withServices(
        Effect.gen(function* () {
          const automations = yield* Automations.make;
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService;
          const saved = yield* Effect.result(automations.putFile({ text, secret }));
          if (saved._tag === "Failure") {
            // A session key (the preset's own, too) or an engine fallback needs a fresh thread.
            assert.notStrictEqual(mode, "new_thread");
            return assert.include(saved.failure.message, "`thread-mode` is `new_thread`");
          }
          const task = (yield* scheduled.list()).tasks[0];
          if (task === undefined) return assert.fail("no task");
          const row = yield* AutomationStore.readMeta(task.id);
          const result = dryRunTask(task, row, context);
          assert.deepEqual([result.keptDiff, result.rebuiltDiff, result.zmRefuses], [[], [], null]);
          assert.isTrue(result.ok);
          // `team` stays on this machine: gaining or losing one leaves the record as it was.
          const team = row.meta.team === null ? "harbor" : null;
          const moved = dryRunTask(task, { ...row, meta: { ...row.meta, team } }, context);
          assert.deepEqual([moved.keptDiff, moved.rebuiltDiff, moved.team], [[], [], team]);
          assert.strictEqual(moved.agreedHash, result.agreedHash);
          if (mode === "new_thread") return;
          // After its first run binds a thread, where `continue` no longer writes its mode.
          const bound = { ...task, threadId: ThreadId.make("thread:bound") };
          const after = dryRunTask(bound, row, context);
          assert.deepEqual([after.keptDiff, after.rebuiltDiff], [[], []]);
          assert.strictEqual(after.agreedHash, result.agreedHash);
        }),
      ),
  );

  it.effect("a task rescheduled outside the file round-trips despite its stale schedule text", () =>
    withServices(
      Effect.gen(function* () {
        const automations = yield* Automations.make;
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService;
        yield* automations.putFile({ text: FILES.run });
        const task = (yield* scheduled.list()).tasks[0];
        if (task === undefined) return assert.fail("no task");
        const row = yield* AutomationStore.readMeta(task.id);
        const moved = { ...task, schedule: { type: "interval" as const, everyMs: 7_200_000 } };
        const result = dryRunTask(moved, row, context);
        assert.deepEqual([result.keptDiff, result.rebuiltDiff, result.zmRefuses], [[], [], null]);
      }),
    ),
  );

  it("names what zm would refuse in a record", () => {
    const refused = (change: Partial<Parameters<typeof zmRefusal>[0]>) =>
      zmRefusal({
        name: "Nightly",
        enabled: true,
        owner: null,
        fields: { on: { schedule: "daily at 05:00" } },
        body: "",
        ...change,
      });
    assert.deepEqual(
      [
        refused({}),
        refused({ name: " " }),
        refused({ name: "\u0085" }),
        refused({ owner: "a\nb" }),
        refused({ body: "x".repeat(65537) }),
        refused({ fields: { on: "daily at 05:00" } }),
        refused({ fields: { settings: {} } }),
        refused({ fields: { on: { webhook: { secret: "s3cret" } } } }),
        refused({ fields: { on: { webhook: { signature: { "secret-ref": "x" } } } } }),
      ],
      [
        null,
        "name is required",
        "name is required",
        "owner must be one line of text",
        "body is over 65536 bytes",
        "fields.on must be a map",
        "fields.settings is a top-level key of the record",
        "a webhook's signing secret is in fields",
        "a webhook's signing secret is in fields",
      ],
    );
  });

  it.effect("a cloud task keeps a one-thread mode set elsewhere, since it never binds one", () =>
    withServices(
      Effect.gen(function* () {
        const automations = yield* Automations.make;
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService;
        yield* automations.putFile({
          text: FILES.agent.replace("target: zm:dev-05", "target: cloud:claude-cloud"),
        });
        const task = (yield* scheduled.list()).tasks[0];
        if (task === undefined) return assert.fail("no task");
        const row = yield* AutomationStore.readMeta(task.id);
        const result = dryRunTask({ ...task, threadMode: "continue" }, row, context);
        assert.deepEqual([result.keptDiff, result.rebuiltDiff], [[], []]);
      }),
    ),
  );

  it.effect(
    "a bound thread is checked as the scheduler keeps it, and the refusal names the way out",
    () =>
      withServices(
        Effect.gen(function* () {
          const automations = yield* Automations.make;
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService;
          const cloud = FILES.agent.replace("target: zm:dev-05", "target: cloud:claude-cloud");
          yield* automations.putFile({ text: cloud });
          const task = (yield* scheduled.list()).tasks[0];
          if (task === undefined) return assert.fail("no task");
          const bound = {
            ...task,
            threadId: ThreadId.make("thread:1"),
            threadMode: "continue" as const,
          };
          const withLine = (line: string) =>
            readAutomationFile(
              cloud.replace("project: project:test", `project: project:test\n${line}`),
              {
                existing: bound,
                ...context,
              },
            );
          // `thread: null` keeps the bound thread in the scheduler, so it is refused the same way.
          const cleared = withLine("thread: null");
          assert.isFalse(cleared.ok);
          if (!cleared.ok) assert.include(cleared.error, "write `thread-mode: new_thread`");
          assert.isTrue(withLine("thread-mode: new_thread").ok);
          // A move to another project drops the thread, so nothing is left to refuse.
          assert.isTrue(
            readAutomationFile(cloud.replace("project: project:test", "project: project:other"), {
              existing: bound,
              ...context,
            }).ok,
          );
        }),
      ),
  );

  it.effect("a session key is checked against the thread mode the task already has", () =>
    withServices(
      Effect.gen(function* () {
        const automations = yield* Automations.make;
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService;
        const keyed = FILES.webhook.replace(
          "    filters:",
          '    session-key: "{{body.issue.id}}"\n    filters:',
        );
        yield* automations.putFile({ text: keyed });
        const task = (yield* scheduled.list()).tasks[0];
        if (task === undefined) return assert.fail("no task");
        const bound = {
          ...task,
          threadId: ThreadId.make("thread:1"),
          threadMode: "continue" as const,
        };
        // Set elsewhere (the form, MCP): the file that leaves the mode out is refused.
        const kept = readAutomationFile(keyed, {
          existing: { ...task, threadMode: "continue" },
          ...context,
        });
        assert.isFalse(kept.ok);
        if (!kept.ok) assert.include(kept.error, "`thread-mode` is `new_thread`");
        // Saying new_thread clears the bound thread, so the key is allowed again.
        const fixed = readAutomationFile(
          keyed.replace("project: project:test", "project: project:test\nthread-mode: new_thread"),
          { existing: bound, ...context },
        );
        assert.isTrue(fixed.ok);
        if (fixed.ok) assert.isNull(fixed.input.threadId ?? null);
      }),
    ),
  );

  it.each([
    ["a key changed", { on: "hourly", labels: ["a"] }, { on: "daily", labels: ["a"] }],
    ["a key removed", { on: "hourly", labels: ["a"] }, { on: "hourly" }],
    [
      "a nested key removed",
      { on: { webhook: { preset: "sentry", "session-key": "x" } } },
      { on: { webhook: { preset: "sentry" } } },
    ],
    [
      "a null written",
      { on: { webhook: { preset: "sentry" } } },
      { on: { webhook: { preset: "sentry", signature: null } } },
    ],
    ["a list shortened", { labels: ["a", "b"] }, { labels: ["a"] }],
  ] as const)("a fields patch rebuilds the new fields (%s)", (_name, from, to) => {
    const base = { name: "job", enabled: true, owner: null, body: "Do it." };
    const patch = recordPatch({ ...base, fields: from }, { ...base, fields: to });
    if (patch === null) return assert.fail("no patch");
    assert.deepEqual(applyFieldsPatch(from, patch), to);
  });

  it.each([
    ["added", undefined, { a: { type: "number", value: 1 } }],
    ["a value changed", { a: { type: "number", value: 1 } }, { a: { type: "number", value: 2 } }],
    [
      "options shortened",
      { a: { type: "enum", value: "x", options: ["x", "y"] } },
      { a: { type: "enum", value: "x", options: ["x"] } },
    ],
    [
      "one removed",
      { a: { type: "number", value: 1 }, b: { type: "boolean", value: true } },
      {
        a: { type: "number", value: 1 },
      },
    ],
    ["all removed", { a: { type: "number", value: 1 } }, undefined],
  ] as const)("a settings patch rebuilds the new settings (%s)", (_name, from, to) => {
    const base = { name: "job", enabled: true, owner: null, body: "Do it.", fields: {} };
    const content = (settings: typeof from | typeof to) =>
      settings === undefined ? base : { ...base, settings };
    const patch = recordPatch(content(from), content(to));
    if (patch === null) return assert.fail("no patch");
    assert.deepEqual(Object.keys(patch), ["settings"]);
    assert.deepEqual(applySettingsPatch(from, patch) ?? {}, to ?? {});
    // A record without settings hashes as it did before settings existed.
    assert.strictEqual(agreedHash(base), agreedHash({ ...base, settings: {} }));
    assert.notStrictEqual(agreedHash(content(from)), agreedHash(content(to)));
  });

  it.effect.each([
    ["at a time of day", { type: "fixed_time", timeOfDay: "05:00" }],
    ["once", { type: "once", runAt: "2026-11-06T09:00:00.000Z" }],
    ["on an interval", { type: "interval", everyMs: 3_600_000 }],
  ] as const)("a task made outside the file (%s) round-trips", ([, schedule]) =>
    withServices(
      Effect.gen(function* () {
        const scheduled = yield* ScheduledTaskService.ScheduledTaskService;
        const { task } = yield* scheduled.upsert({
          title: "made in the form",
          prompt: "Do the thing.",
          enabled: true,
          schedule,
          projectId: ProjectId.make("project:test"),
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
          runtimeMode: "full-access",
          interactionMode: "default",
        });
        const result = dryRunTask(task, AutomationStore.EMPTY_META_ROW, context);
        assert.deepEqual([result.keptDiff, result.rebuiltDiff], [[], []]);
      }),
    ),
  );

  it.effect(
    "the hash and patch follow intent, not Mezze's pause, a thread binding or a DST re-save",
    () =>
      withServices(
        Effect.gen(function* () {
          const automations = yield* Automations.make;
          const scheduled = yield* ScheduledTaskService.ScheduledTaskService;
          yield* automations.putFile({ text: FILES.agent });
          const task = (yield* scheduled.list()).tasks[0];
          if (task === undefined) return assert.fail("no task");
          const { meta } = yield* AutomationStore.readMeta(task.id);
          const on = recordOf(task, meta, { autoPausedAt: null, hold: null });
          const paused = recordOf({ ...task, enabled: false }, meta, {
            autoPausedAt: "2026-11-05T11:00:00Z",
            hold: null,
          });
          const off = recordOf({ ...task, enabled: false }, meta, {
            autoPausedAt: null,
            hold: null,
          });
          assert.strictEqual(agreedHash(paused), agreedHash(on));
          assert.notStrictEqual(agreedHash(off), agreedHash(on));

          // `team` is never a record's: compiled here, the meta it lands on keeps its own.
          assert.strictEqual(meta.team, "harbor");
          assert.notProperty(on.fields, "team");
          const stray = { ...on, fields: { ...on.fields, team: "elsewhere" } };
          assert.strictEqual(agreedHash(stray), agreedHash(on));
          const teamOver = (local: { readonly team: string | null } | null) => {
            const read = compileRecord(stray, true, local, { existing: task, ...context });
            return read.ok ? read.meta.team : read.error;
          };
          assert.deepEqual(
            [teamOver(meta), teamOver({ team: "sengi" }), teamOver({ team: null }), teamOver(null)],
            ["harbor", "sengi", null, null],
          );

          // A `continue` task's first run binds its thread; the file then drops `thread-mode`.
          const unbound = recordOf({ ...task, threadMode: "continue" }, meta, {
            autoPausedAt: null,
            hold: null,
          });
          const bound = recordOf(
            { ...task, threadId: ThreadId.make("thread-1"), threadMode: "continue" },
            meta,
            { autoPausedAt: null, hold: null },
          );
          assert.strictEqual(unbound.fields["thread-mode"], "continue");
          assert.isUndefined(bound.fields["thread-mode"]);
          assert.strictEqual(agreedHash(bound), agreedHash(unbound));
          assert.notStrictEqual(agreedHash(unbound), agreedHash(on));
          // zm deleting `thread-mode` means what `thread` implies, in the applied file as in the hash.
          const { "thread-mode": _mode, ...withoutMode } = unbound.fields;
          const deleted = { ...unbound, fields: withoutMode };
          const applied = readAutomationFile(fileOf(deleted), {
            existing: { ...task, threadMode: "continue" },
            ...context,
          });
          assert.isTrue(applied.ok);
          if (applied.ok) assert.strictEqual(applied.input.threadMode, "new_thread");
          assert.strictEqual(agreedHash(deleted), agreedHash(on));

          if (task.schedule.type !== "fixed_time") return assert.fail("not a time of day");
          const resaved = { ...task.schedule, timeOfDay: "06:00" };
          const dst = recordOf(
            { ...task, schedule: resaved },
            { ...meta, compiledSchedule: resaved },
            {
              autoPausedAt: null,
              hold: null,
            },
          );
          assert.strictEqual(agreedHash(dst), agreedHash(on));

          assert.isNull(recordPatch(on, paused));
          const renamed = { ...on, name: "renamed", fields: { ...on.fields, labels: ["agents"] } };
          assert.deepEqual(recordPatch(on, renamed), {
            name: "renamed",
            fields: { labels: ["agents"] },
          });
          assert.deepEqual(recordPatch(on, off), { enabled: false });
          assert.deepEqual(
            [
              intent({ enabled: true, autoPausedAt: null, hold: null }),
              intent({ enabled: false, autoPausedAt: "2026-11-05T11:00:00Z", hold: null }),
              intent({ enabled: false, autoPausedAt: null, hold: "stop" }),
              intent({ enabled: false, autoPausedAt: null, hold: null }),
            ],
            [true, true, true, false],
          );
          assert.include(fileOf(off), "enabled: false");
        }),
      ),
  );
});
