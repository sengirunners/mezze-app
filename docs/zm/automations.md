# Automations

Bead zm-eakh.16. Plan: the automations and compute plan in the private ops repo.

A Z3 automation is an upstream scheduled task plus brick rows keyed by its id
(`apps/server/src/zm/automations/`). Upstream's scheduler stays the only thing that fires it.
`scheduled_tasks` is the store of the task, unless the server keeps definitions as zm records
(below), where it is the copy that fires.

## Automations as zm records

Decision: zm's `docs/decisions/2026-11-15-automations-as-zm-records.md`.
`Z3_AUTOMATION_STORE=zm` (with `Z3_AUTOMATION_PROJECTS`, a comma or space separated list of zm
projects, else the brick's `zm-automation-projects.json` in the state dir, else `Z3_ZM_PROJECT`; default
`z3`; the mode may also come from the brick's `zm-automation-store.json`, which `Z3_AUTOMATION_STORE`
overrides) makes those
projects' zm records the store of each definition and this home's tasks a one-way copy (`Projection.ts`, every 15 s, apart
from the tick). Runs, digests, webhook tokens and signing secrets stay here. Only a job whose file
names `team: <project>` with that project on the list is published there; a job with no `team`,
or a team off the list, stays a local job written and fired as in `z3` mode, and
`zm.automationRecords` gives each off-list one its reason. `zm` with an empty list publishes and
claims nothing. A list file that can't be read, or a name that is no slug, keeps the store `z3`,
since an empty list would take every job back. `zm.automationPublishPlan` (and the
`automation_publish_plan` tool) reads, writing nothing, where each job would go and who could read
it; `zm.automationTeamSet` / `set_automation_team` set or clear `team` through a file save;
`zm.automationProjectsSet` edits the projects file and applies it to the running server: the next
look claims an added project and publishes its jobs, and takes a removed project's jobs back (the
env list wins and the call refuses; a `z3` server that started with nothing listed claims nothing,
so only a restart applies it). With a non-empty list `put_scheduled_task_file` refuses a new job that has
neither `team:` in its file nor `visibility: "this_machine"` (`publishPlan.ts`). An agent may also
set `team` on an existing job (`set_automation_team`, or a put with `team:`), but only to a project a
person put on the list; a job naming an unlisted project stays on this machine and publishes once
that project is listed.

- **One scheduler per home.** Each install has an id kept with its userdata path, zm's name for
  the machine (`GET /v0/health`) and the OS machine id (`/etc/machine-id`, macOS `IOPlatformUUID`);
  a change of any is a new install (a machine id it can't read keeps the id, and then fires only
  once zm confirms the claim). It claims its home and keeps the confirmed claim in the state
  dir. In `zm` mode it fires, projects and writes the door only while that copy names it; a claim
  it can't read skips every firing (the check runs first in `beforeRun`, outside its catch). The
  claim, its copy and the import are per project under one install id; a task fires on its
  link's project, so a refusal in one project stops only that project's jobs, and the door is
  written only while every listed project is held (and one is listed). `z3` mode claims too when a list is set, but a refusal only clears the copy. A dev server
  claims only with `Z3_AUTOMATION_SYNC=1`.
- **Writers.** The runtime's one scheduled-task layer value is wrapped (`ZmStoreScheduledTasks.ts`,
  one seam): upstream's tag becomes a wrapper whose upsert, enable, delete, thread delete and
  thread move write the record first, then apply it here. The brick's own writers come from the
  same layer (`ZmDefinitionStore.ts`, `ZmLocalTaskState.ts`) so none reaches the wrapper.
- **Holds.** Z3's own pause leaves the record on and sets `hold = auto` on the link row; a person's
  enable, a repair, a fix lane's "fixed" or an approved resume (`resume_rev`) ends it, back to the
  record's `enabled`. A save's `enabled` counts only when it differs from the task's, so a paused
  task saved as shown stays paused.
- **zm down.** Tasks keep firing from the last copy; edits are refused ("zm unreachable, not
  saved"), though a save that turns a task off still turns it off here. A stop, and a delete or
  move that followed a thread's, are held on the link and pushed when zm answers. A create zm
  does not confirm in time is looked up before the answer; saving it again reuses its task id.
- **Switch and rollback.** The first `zm` start imports this home's tasks by task id, resumably;
  writes wait for its marker. Local goes over zm only for a task this install linked whose record
  has not moved; both moved is a `conflict` that holds only that task. A task whose record zm
  refuses stays unlinked and keeps firing. Back to `z3`, every link
  goes stale and the next `zm` start imports again.
- **Publish, unpublish, move.** Each look reconciles. A job naming a listed project with no link
  is sent to zm once that project's import ran. A link whose job's `team` no longer names its
  project is unpublished: the record is tombstoned, then the link dropped; the fact is held on the
  link first, so a restart between the two finishes it. The task stays, and so does its next run.
  A move is an unpublish and a publish, in one look. A job linked before `team` existed (named
  once, at the first look after the upgrade) or built here from a record made elsewhere takes its
  record's project as its `team`, so neither is taken back. A project taken off the list is still claimed
  and looked at until its links are unpublished. zm keeps a tombstone under the task id, so a job
  moved back to a project it left can't be published there again; copy its file into a new one.
- **Secrets.** A signed webhook's secret is kept in memory for the one apply after its record
  write; a record made elsewhere waits for `zm.automationSecretSet`. `zm.automationRecords` shows
  the claim, links, holds and unapplied records.

## Runs and health

- `zm_automation_runs` holds a row per firing. Upstream's `lastRunStatus` says only whether a
  thread was dispatched; a row stays `running` until that thread's turn ends, then becomes
  `succeeded` (with the first line of the agent's last message), `failed`, `expired` (past
  `timeout-minutes`) or `lost` (thread deleted). The loop in `Automations.ts` settles rows every
  15 seconds from the orchestration projections, and interrupts the turn of an `expired` run
  that is still working, so it stops writing and never overlaps the next firing.
- A run that succeeds settles its thread out of the sidebar's active list through upstream's
  `thread.auto-settle`, so a `new_thread` task does not flood the sidebar. Only a thread the
  task started and no person wrote in settles, and only with nothing waiting on the user: no
  failed turn, pending request, open (or not yet known) pull request, pin, snooze or opt-out.
  It shows in the sidebar's Settled shelf and in the task's Runs; its next message unsettles it.
- A row's id is `run:<task id>:<started at>`, stable across restarts and replays, and the row
  keeps the task id, the thread id and the task's `createdBy` when it fired. Usage attribution
  (zm-eakh.16.11) joins on these.
- Health is computed, not stored: paused when the task is off, degraded after any failure in a
  row, healthy otherwise. Three failures in a row turn the task off and stamp `auto_paused_at`.
  Provider DNS, refused-connection and connection-reset errors stay in run history and show the
  task degraded, but do not count toward that streak. A scheduled fixed-time or one-time run that
  failed that way before doing any work (Claude's "API Error" reply and worktree preparation are
  not work) retries through the scheduler, one pending retry per task, waiting as long as the
  outage has lasted (five minutes up to an hour) and giving up 12 hours after the missed run. A
  retry still pending past that, because the server was not running, is skipped like a missed run.
  Turning it back on moves `health_reset_at` past the old failures at the next firing, so it
  does not pause again on the next single failure. Reporting tasks are never auto-paused: their
  job runs elsewhere, and pausing would only drop its reports.
- A task's first failure stamps `incident_at`; a success (or turning it back on) clears it. Web
  clients banner each new `incidentAt` once, through zm's alerts and T3's Notifications setting.
- An auto-paused agent task gets one repair (`repair.ts`): a `claude -p` Sonnet call with no
  tools reads the file and the failing runs' final replies and may only rewrite the prompt to fix
  a command, tighten scope, add a dedupe step or a cutoff. Nothing else in the task changes, and
  the server, not the model, applies it, then turns the task on and runs it once. One repair per
  task per day; a task repaired that day pauses on its first failure. The old and new prompt go
  on the owner bead as an AGENT DECISION. It is skipped while a fix agent works on the task.
  Agents reach the same method through `repair_scheduled_task`.
- Nothing sits in Needs you unattended (zm-eakh.16.35). A loop apart from the tick (`heal`, every
  30 seconds) gives a task in trouble (a failure, Z3's pause, a one-time job that failed, a policy
  block while on) a fix agent: a Claude Opus thread at full access, in a worktree when the project
  is a repo, with the file, the failing runs and the owner bead (`fixLane.ts`). It finds the root
  cause (prompt, script, environment, infrastructure), fixes it, reruns the task once, records it
  on the bead, or asks a person on the bead when only a person can unblock it. Its last line
  (`FIXED:`, `ASKED: <id>`, `RETIRED:`, `REPORTING: <bead>`, `HELD: <bead>`) says which; `RETIRED`
  turns the task off and ends the trouble. A task with no `owner:` gets a bead filed (`bd create`
  in the project's checkout) and written to its file on its first trouble; a named person or team
  stays, and asks then go without an item. A person's pause ends the trouble: its failures stop
  counting.
- The agent is started by a flip to failing, not by the trouble lasting (zm-eakh.16.36): one per
  flip (where the streak of failures began), keyed on that flip's first error line with numbers
  masked. When it ends without fixing the job, the same failure flips again later, three agents
  already started that day, or none can start here, Z3 files one ask itself, recommending turning
  the job off; an answered ask starts an agent that reads the answer, past those limits. A job
  labelled `advisory` (it blocks no merge) gets the ask "make it a signal, or pause it" instead.
- `signal: <bead>` marks a job whose red is its report (a canary, a watchdog): a failure is
  commented on that bead once per flip, never paused, and gets no agent or ask while the bead is
  open. Once the bead closes, a red is trouble again. A fix agent sets it and answers `REPORTING`.
- `HELD: <bead>` says an open bead someone works on already owns the cause: Z3 leaves the job to
  it, checking the bead every 5 minutes, and once it closes a job still failing gets an agent.
- `digest: {every: <N> runs}` (up to 50; `1 run` is every run) or `{every: <N>d}` asks for a job
  digest. A loop apart from the tick (a slow Sonnet call never holds runs from settling) checks
  every 5 minutes: N ended runs since the last digest, or N days and one run since. One `claude -p`
  Sonnet call reads only those runs' final replies (a script job's: what it reported, such as
  `z3-report`'s summary, and it never proposes a prompt edit for one); the server counts runs and
  failures, and stores the digest in `zm_automation_digests` (10 kept per task). A prompt edit it
  proposes follows the repair's limits and shares its one-a-day budget; other suggestions, or an
  edit past the budget, go in one zm ask on the owner bead, beside a DIGEST comment there. The
  newest digest and its suggestions show on the phone's row and in the web's run history (the
  only place they reach a person whose job has no owner bead), and `get_scheduled_task_file`
  returns it, so the Automation tuner can read digests instead of run threads.
- Each agent run that succeeded on a schedule or webhook gets an outcome (zm-n7bt): `acted`, or
  `noop` when it found nothing or only restated a known state. A Haiku judge reads its final
  reply (`outcomeJudge.ts`, `Z3_OUTCOME_JUDGE` picks the model, `off` turns it off), in a loop
  apart from the tick, at most five runs a minute and only runs from the last day. No answer is
  `held`, never retried and never counted. Ten `noop`s in a row, whatever fires the job, file one
  comment with an agent's brief on the owner bead and one ask: stop the repeat wakes, or mark the
  job `noop: expected`, which silences the ask. Z3 never pauses or repairs a job for it; the next
  `acted` run re-arms the ask. Rows show "found nothing ×N" from three, and
  `get_scheduled_task_file` returns each run's `outcome` and `noopStreak`.
- Skip-while-running needs a check inside upstream's `runTask` before it marks the task running,
  so it is a seam (`ScheduledTaskHooks.ts`), not an observer. Without the hooks layer the seam
  does nothing, which keeps upstream's tests and other builds unchanged.
- Runs the hooks never saw (from before the brick, or a run that died between upstream's mark
  and record) are reconstructed from the task's last run when the list is read, with trigger
  `unknown`; a later hook record of the same firing replaces them.
- A Claude run starts no background work: no `run_in_background`, no auto-backgrounding, no
  Monitor (`scheduledRunBackground.ts`). Claude Code prompts the agent again when such a task
  ends, so one that outlived the run used to start a second turn ("Background task completed.")
  nobody had asked for. An agent's own follow-ups on that thread keep the rule; a person's next
  message gets background tasks back. Long commands run in the foreground, under Bash's timeout.

## Run marker

A provider session a scheduled task's run starts carries `T3CODE_RUN_KIND=scheduled` and
`T3CODE_SCHEDULED_TASK_ID=<task id>` next to `T3CODE_THREAD_ID` (`runEnvironment.ts`), so a
hook or command can tell automation from chat (hub's wake hook can leave out the personal-mail
line there). Other providers do not set it.

- Claude gets it in the CLI's process env, which its hooks inherit. It rides the process the
  background-work rule above opens: agent follow-ups on it keep the marker, and a person's next
  message reopens the process without it. A run that keeps an already-running process (one with
  background work) has no marker.
- Codex gets it in the thread's shell env, which reaches the commands it runs but not the
  app-server every thread shares. That env is fixed per loaded thread, so a person's turns in a
  thread a scheduled run started or resumed still carry `T3CODE_RUN_KIND=scheduled` until the
  thread is loaded again; a hook that must not miss a person should not rely on it for Codex.

## The file

`automationFile.ts` reads and writes a task as Markdown with YAML frontmatter on GitHub Agentic
Workflows' field names; the body is the prompt. Fields upstream's task has no column for live in
`zm_automation_meta`, and unknown frontmatter keys are kept there too, so a file written by the
server reads back to the same task. Clients edit it through `zm.automationFile*`, agents through
`get_scheduled_task_file` and `put_scheduled_task_file`.

- Upstream schedules are an interval or a time of day in the server's zone. `on.schedule`
  compiles to one of those (`schedule.ts`); the text is kept beside the compiled schedule and is
  what the list shows. Cron beyond `M H * * DOW` and `*/N * * * *` is refused rather than run
  approximately. A time in another zone is converted for today, and the loop recompiles it when
  an offset changes. If the task's schedule no longer matches what the text compiled to, it was
  edited elsewhere, and the file shows the stored schedule instead of the stale text.
- `catch-up: <duration>` (`12h`, `90m`, `1d`; 1m to 7d, a time-of-day schedule only) is how
  late a missed firing may still run (zm-eakh.16.37). Upstream skips a time-of-day firing it
  notices more than 10 minutes late (the server down at that hour) and moves to the next slot;
  that stays the default. With a window, a missed slot runs once, late, while the newest missed
  slot is inside it: several missed slots run once, because the run moves the task to its next
  slot after now, and a slot older than the window is skipped as upstream does. Keep it shorter
  than the gap between slots (`12h` for a daily job), like a systemd timer's `Persistent=true`
  bounded to one catch-up. A window under 10 minutes counts as 10, so the key never skips what
  upstream would run. On the day a zoned schedule's offset changes (DST), until the loop re-saves it, its
  stored times are an hour off; a late firing then follows upstream's 10-minute rule, as with no key,
  rather than run a slot it cannot place (`recompiledSchedule`). The re-save places the next run itself
  (`zmHooks.nextRunAt` in upsert, `placeRecompiledRun`, zm-eakh.16.38): walking the text's true slots
  in its own zone from the last run, it keeps the newest missed slot while it is inside the window (so
  an outage across the change is caught up), else the next slot, and never a slot the last run began
  up to two hours before (the old offset ran it; without this a fall-back near the zone's midnight ran
  that day twice). A Run now within two hours before a true slot on that one day counts as that slot. The late run still meets `concurrency: skip`: if a run is still going (or its row
  has not settled yet after a crash), the catch-up is skipped to the next slot. The file drops the
  key if the schedule is edited elsewhere to one without a time of day. It is a seam
  (`zmHooks.isMissedRun` in `runDueTasks`, `catchUp.ts`).
- `manual: true` alone is a one-time run in 9999, because upstream has no manual-only trigger
  and Run now refuses webhook tasks.
- `action: report` is a webhook task; `on.schedule` there only says when to expect a report.
  Tasks that start no agent may omit `engine`; they hold a placeholder model. An agent task without `engine` runs
  Claude Sonnet (`claudeAgent`, `claude-sonnet-5-5`), never Codex, whose credits are scarce.
- `engine-fallback: [<engine>, ...]` (same shape as `engine`) moves an agent run whose root turn
  fails with a usage limit or a sign-out, as the provider's adapter classifies it, to the next
  engine: the same task prompt in a fresh thread, on the same run row and timeout. The old thread
  is settled first with `expectedLatestRunId`, so neither limit auto-resume nor
  `UsageLimitRecoveryWorker`'s account switch can continue it beside the new engine; when a
  continuation got there first, the row follows that turn instead. The row keeps the engine that
  ran and the ones it left with why, and fails, naming each, only when every engine has. Refused
  with `thread`, `session-key` or `target: zm:`, whose runs do not start fresh threads.
- An agent task with `target: cloud:<name>`, where the name is a built-in target (`claude-cloud`, which runs as
  the server's own login in its default environment; `codex-cloud` and `cursor-cloud` refuse with
  the reason) or a cloud environment named under Automations > Cloud environments, Claude's or
  Codex's (see [cloud runs](cloud-runs.md)), starts no thread. Saving the file refuses a name
  the server does not know, listing the known ones; a run whose environment was removed since is
  refused when it fires, saying so. Its prompt, with skills, `done:` and
  scope filled in, goes to a cloud run seeded from the task's project as GitHub has it (the pushed
  branch, else the newest commit). The row holds `cloud:<run id>` and settles when the run's pull
  request opens (its link and summary are the result), a Codex cloud task is ready (its link and the
  change's size are the result), the run fails or is cancelled, or its pull request is closed without merging, or
  `timeout-minutes` (else 24 hours) passes with no result. Refused with a webhook trigger, `thread`, `session-key` or
  `engine-fallback`.
- An agent task with `target: zm:<machine>` launches its thread through the enabled zm provider
  instance whose Machine is that one (Settings > Providers > Add zm), so zm starts the session there
  (zm-core SPEC 8 "Sessions on other machines"): the run row and thread work as for any agent
  task. The engine's agent and model carry over (`claudeAgent` runs `claude:<model>`, `codex` runs
  `codex:<model>`); zm takes no effort or other options. With no such instance the firing fails and
  says so, as it does when two enabled zm providers name the machine. Set Approvals to Never on a
  provider kept for runs nobody watches (it applies to every thread of that provider). The session
  runs in the project's checkout on that machine: a `workspace` worktree is still made on the home,
  only to name the project, and the session does not use it. A task bound
  to its thread keeps that thread's provider, so a changed target applies to fresh threads only.
  An agent task's `skills` are named before its prompt, and its `done` conditions are listed after
  it with a request to end on `DONE: yes` or `DONE: no (<why>)`; a run that settles without
  `DONE: yes` fails with that reason (`runPrompt.ts`, eval `evals/zm-automation-done`).
  `safe-outputs` caps an agent run's writes per kind, `{bead-write: 20, zm-ask: 1}`, each 0 to
  1000 (`safeOutputs.ts`). On `target: zm:<machine>`, zm enforces `bead-write`, `zm-ask` and
  `mail-send`: provider-zm starts the run's session with them (any of the three the file leaves out
  is 0), and zm refuses the write past a cap, so the agent's `DONE: no (<why>)` names it. A zm
  whose answer does not echo the caps is too old: the session is stopped and the run fails. A
  capped run also fails on an attached session, or on a thread whose live session started without
  those caps (stop it and the next run starts it capped). zm
  counts writes whose `Zm-As` is the session, a guardrail against an over-eager run, not a
  boundary. `pr-merge`, `pr-close`, `hub-dispatch` and `hub-send` happen outside zm and are only as
  narrow as the zm provider's Tools; a run on this machine's own agents has no caps.
- `action: run` starts a pushed script on a zm run target (SPEC 20) and needs
  `run: { script, ref?: main, args? }` and `target: run:<binding>` (or `run:<project>/<binding>`).
  Each firing calls `zm target acquire` with a request id from the task id and start time, so a
  retry never starts a second run, and `--ttl` from `timeout-minutes`. The row stays `running`
  with its handle; the loop settles it by `zm target status` (ended: exit 0 succeeded, else
  failed; expired; reclaimed and released: failed; lost) and releases it past `timeout-minutes`.
  A refused acquire is a failed run. A status call that fails leaves the row running.
  `approve: owner` (only with `action: run`) gates each firing through a zm ask: the firing opens
  one ask (approve or decline) and records a `running` row holding the ask and the acquire payload,
  so skip-while-running covers it. Settle reads `zm ask show`: approve acquires with the stored
  request id (the time limit counts from then); decline ends `skipped`; no answer within 24 h or
  `timeout-minutes`, whichever is shorter, withdraws the ask and ends `skipped`. A failing zm
  leaves it waiting until the deadline, after which an unreadable ask ends the row too. The row
  is recorded before zm is asked, so an overlapping firing is skipped. Known limit: zm refuses
  note cards with ids, paths or file names, so a script, ref or binding that looks like one makes
  the card fall back to plain words naming only the task (arguments and time limit stay in words).
- `settings: {<key>: {type, value, options?, help?}}` are a job's own values (zm-eakh.16.52.3):
  `type` is `string`, `number`, `boolean` or `enum` (with its `options`), checked as zm checks
  them (at most 50 keys of letters, digits, `_`, `.`, `-`; the `{key: value}` map at most 3,500
  bytes as Go's JSON writes it). A type Z3 does not know is kept whole. In `zm` mode they are the
  record's top-level `settings`, never in `fields`, and a save sends only the changed ones as a
  merge patch. An `action: run` firing hands its script the map, keys sorted, as one last
  argument `--settings-json=<json>` after `run.args`: one argv element of `zm target acquire`,
  which Z3 spawns without a shell. A job with no settings gets no extra argument. The run row
  keeps the map it handed over (`settings`), so a later edit does not rewrite history.
- `desk: <slug>` (lowercase letters, digits and dashes, at most 48, as zm takes it) puts the job
  on one desk, a group that may span homes and owners in the zm project; the list groups by it.
  `share: off` asks that the job's runs and findings stay off its desk (on by default) and its
  row says "Not shared". Both ride to zm in the record's `fields` like any key. A home that keeps
  its automations in zm sends a shared job's settled runs and published blocks to its record about
  once a minute (a `z3` home sends none); `share: off` sends nothing and drops what zm holds, and
  sharing turned off in zm writes `share: off` into the file, so only a change back to on shares.
- The file never carries a webhook secret: a signature keeps the stored secret, or takes a
  `secret-ref` from `request_secret`.
- The MCP put follows `schedule_task`'s rule: the task runs at modes no broader than the
  caller's, binds only to its current thread or the caller's, and linked callers are refused.
  Its tools are registered beside `layerTools`, not in it, so upstream's committed agent
  context budget measures only upstream's tools.

## Reporting jobs

A job that runs elsewhere (a systemd timer, a launchd job, a workflow) gets an `action: report`
task and posts its result to the task's webhook URL:

```sh
curl -fsS -X POST "$Z3_REPORT_URL" -H 'content-type: application/json' \
  -d "{\"exit\": $?, \"summary\": \"$(tail -1 job.log)\", \"url\": \"$RUN_URL\"}"
```

`status` (success, failure, skipped, ...), `exit` (0 succeeds) or GitHub's `conclusion` sets the
run's status; `summary` is its one-line result and `url` links the job's own log. The hook in
`runTask` records the run in place of a launch, so the delivery log, token, signature, filters
and dedupe are upstream's. A failed report counts toward degraded health but never pauses the
task.

## Source presets

`on.webhook.preset` fills upstream's webhook fields for one kind of sender
(`@t3tools/zm-client/automationPresets`, which the server's file reader and the surface's New from
preset share). The file's own `signature` and `dedupe` keys replace the preset's one by one, its
`filters` add to the preset's, and `signature: null` or `session-key: null` drop the preset's.
The file read back shows the preset plus what differs; once a task is edited past what that can
say (a preset filter or dedupe key removed elsewhere), it shows every field and no preset.

| Preset                   | Fires on                                                          | Signature                            | Session key                    |
| ------------------------ | ----------------------------------------------------------------- | ------------------------------------ | ------------------------------ |
| `sentry`                 | Issue webhook, `created` or `unresolved`                          | `sentry-hook-signature`, hex         | `{{body.data.issue.id}}`       |
| `sentry-alert`           | An issue alert rule's action                                      | `sentry-hook-signature`, hex         | `{{body.data.event.issue_id}}` |
| `github-workflow-failed` | `workflow_run` completed as failure, timed_out or startup_failure | `x-hub-signature-256`, `sha256=` hex | repo, workflow file, branch    |
| `github-workflow`        | Every `workflow_run` completed, for `action: report`              | `x-hub-signature-256`, `sha256=` hex | none                           |
| `email`                  | A message the email worker posts                                  | `x-z3-signature-256`, `sha256=` hex  | `{{body.thread}}`              |
| `failing-test`           | A test job's post with `status: failed`                           | `x-z3-signature-256`, `sha256=` hex  | file and test name             |

Every preset sets a replay key (the sender's delivery id, the message id, or run plus test), so a
redelivery does not run twice. A signed preset needs the task's signing secret: the file editor's
Signing secret field (stored with the task, never in the file), `secret-ref` from `request_secret`
for agents, or upstream's task form.

```markdown
---
name: ci-failures
labels: [watchdogs]
on:
  webhook:
    preset: github-workflow-failed
    filters: [{ path: body.workflow_run.head_branch, op: equals, value: main }]
project: <project id>
---

{{body.workflow_run.name}} failed on main: {{body.workflow_run.html_url}}. Find the cause.
```

A reporting task on `github-workflow` records each run's conclusion, `<name> #<n> <conclusion> on
<branch>` and the run's link, so a workflow that cannot post (one that runs only on pull requests)
reports through a repo webhook instead. One task records one workflow: add a filter on
`body.workflow_run.path`, and give the repo one webhook per task (GitHub allows 20 per event). The
delivery log keeps 64 KiB of the body, which a `workflow_run` payload fits in.

### Session keys

`on.webhook.session-key` is a template like the dedupe keys. A delivery whose key renders the same
as an earlier one's goes into the thread that one started, queued behind its turn if it is still
running, instead of a new thread; a key that does not render (a missing field, or a body the
delivery log cut at 64 KiB) starts a thread of its own. The key is read from the delivery log, so
it may use the body and headers without credentials in their names. Concurrency applies per key: a
keyed task never skips an event because another key's run is going. A run row keeps its key's hash;
once its thread is deleted, or its row is past the 200 kept per task, the next event starts afresh.
A keyed task can't name `thread`, and only agent tasks take a key.

### Scope

`scope: <zm project slug>` ties a task to the repos zm lists for that project
(`zm github ls -P <slug> --json`), so adding a repo there reaches every task scoped to it with no
prompt edit. `{{scope.repos}}` in the prompt becomes those repos, `owner/a, owner/b`, on scheduled
and webhook runs alike, never inside text copied from the request. In a filter's `in` list (its
only place in a filter) it stands for the same repos, compared ignoring case (for a `[]` path, any
element). Z3 asks zm at most once a minute per project. Without a scope
or a list (zm down, or a zm too old for `-P`), the prompt says the list is unavailable and the
filter fails closed: the delivery log shows `scope repos unavailable` or `repo not in scope`.

```yaml
scope: harbor
on:
  webhook:
    preset: github-workflow-failed
    filters: [{ path: body.repository.full_name, op: in, value: ["{{scope.repos}}"] }]
```

### Email

`packages/zm-client/src/emailWorker.ts` is a Cloudflare Email Worker
(`packages/zm-client/email-worker/wrangler.toml` deploys it). It posts each message as
`{from, to, fromHeader, subject, date, messageId, inReplyTo, thread, text, truncated}`, where
`thread` is the conversation's first message id (References, else In-Reply-To, else its own) and
`text` is the first plain-text part (else the HTML as text, at most 24,000 characters). It signs
with the `Z3_HOOK_SECRET` Worker secret and posts to `Z3_HOOK_URL`; `FORWARD_TO` keeps a copy.
`from` is the envelope sender; filter on it to take mail from known senders only.

### Failing tests

A test job posts to a `failing-test` task, signed with its secret:

```sh
body=$(jq -nc --arg test "$TEST" --arg file "$FILE" --arg error "$ERROR" --arg url "$RUN_URL" \
  --arg run "$RUN_ID" --arg branch "$BRANCH" \
  '{status: "failed", test: $test, file: $file, error: $error, url: $url, run: $run, branch: $branch}')
sig=$(printf %s "$body" | openssl dgst -sha256 -hmac "$Z3_HOOK_SECRET" -hex | sed 's/^.* //')
curl -fsS -X POST "$Z3_HOOK_URL" -H 'content-type: application/json' \
  -H "x-z3-signature-256: sha256=$sig" -d "$body"
```

## Templates

A template (`@t3tools/zm-client/automationTemplates`, the list's New from template) is a whole
scheduled job any project can apply (zm-eakh.16.40; sharing them is zm-eakh.16.39). Applying one
writes a plain automation file whose prompt opens with `## Settings`, the per-project values, so a
project edits those lines and keeps the shared steps. Nothing in a template names a host or a
person. The file keeps `template: <id>@<version>` only as provenance: nothing links back, so a
template change reaches a project when its file is rewritten, and the version shows a copy is behind.

A template's level says what it works on, and the file format needs no field for it: `repo` is one
codebase; `project` also writes `scope:` (the zm project, so `{{scope.repos}}` and webhook filters
cover its repos); `workspace` is one person's job (their digest, machines or agents), applied from
the automations home's project. Every level runs in a fresh worktree, never a live checkout.
Settings are the variables: a value lives in the prompt the run reads, and frontmatter such as `on:`
is edited in place, so there is no typed variables block or `{{vars.*}}` substitution.

- `test-prune` (weekly, Opus) judges the test files the report lists as unjudged against the
  project's Doctrine and opens one deletions-only draft PR, never merged, with an adversarial review
  requested; an open `test-prune` bead skips the week. `ci-trim` (nightly, optional) moves PR jobs
  that cost minutes and never were the only red check off the PR path.
- Their report is `packages/zm-client/src/testPruneReport.ts`, one file that imports only `node:`
  modules: a run fetches it with `gh api` (the `Report source` setting) and runs it with Node's type
  stripping, so a repo applies the template without vendoring a script. It is harbor's
  `scripts/test-prune-report.mjs` without the critical-list config; harbor keeps its own pruner.
- t3code applies `test-prune` with Doctrine `AGENTS.md` § Verifying and `docs/internals/15_testing.md`,
  Kept list `packages/zm-fork/test-prune-kept.json`, Upstream `https://github.com/pingdotgg/t3code main`
  (only the fork's own tests are judged: deleting upstream's would conflict every sync) and Checks
  `vp i`, then `vp run check:changed origin/main`. It does not apply `ci-trim`: every PR check is a
  step of zm-ci's required `gate` job ([ZM-SEAMS.md](../../ZM-SEAMS.md#ci)), which the trim never demotes.

## The list

The Automations surface in the right panel (web and desktop) joins upstream's live task list with
`zm.automations`. Failing, auto-paused, failed one-time and policy-blocked (while on) jobs sit
under Needs you, open, unless someone owns them: a row a fix agent works on stays there saying
"Agent fixing" (its thread), while one reporting to its `signal` bead, held by a live bead or asked
about on Decisions moves to its group saying "Reporting → <bead>", "Held by <bead>" or "Asked
you". A person's pause and a finished one-time job, shown Done, are not trouble. The
rest fold into purpose groups by first label (tests, watchdogs, agents, upkeep, business, then
other), with siblings sharing a `family` folded into one row and a one-line roll-up per group. A
first label of `services` lists a daemon apart with its health only. Group by Purpose, Desk,
Project or Runs on (`target`), and filter by label. Grouping lives in `@t3tools/zm-client/automationList`
so the phone can render the same sections. Run ticks are static colours; nothing animates.

Team, above the machines, lists every automation record in zm (`zm.automationTeam`) across
every project zm lists, so it shows teammates' jobs on machines
this client never connects to; it shows what this machine's zm may read. It is
read-only; a job on this machine is changed in its own list. Rows group by the record's `desk`,
or, for this machine's jobs while zm's list carries none, the file's. Each row names its home,
owner and project, the last and next run from the home's health post (a post older than two
days says only when the machine last reported), and "Also on <home>" when
a job of the same name runs on another home in the project (a factual match on the name, not a
judgement that the jobs do the same thing). Other homes' runs have no output link until desks
share runs. It stays empty until homes keep their automations in zm. An open named desk links to
its desk page, one link per project it has jobs in. A desk of more than 8 rows starts folded to one
line, "N jobs, M failing · K machines" (failing is `teamRunLine`'s warning tone: a failed last run
or a machine that reports the job not healthy), and opens on a tap, on the phone too; a smaller
desk starts open. The phone also lists this machine's claim per project (`zm.automationRecords`).

**Visible to** is the file's `team` and `share` as one choice per row, in the row's menu and in the
task form: Only this machine (no `team`), a project with job and health only (`share: off`), or a
project with job, health and run results (`@t3tools/zm-client/automationVisibility`). It offers
the projects this machine claims and saves through `zm.automationTeamSet`, which takes an optional
`share`. **Review and publish** (the panel's More menu) reads `zm.automationPublishPlan`: jobs by
the project that would read them with those readers named, what they would see, and the jobs it
cannot publish, each with its reason. Active jobs a listed project would read start ticked, at the
run-results level their file's `share` says, which each row can change; a job that is turned off or
finished never starts ticked. Publish makes one `automationTeamSet` per project and level, always
with `share`, so a job never goes out sharing run results its row did not show, and a
published job ticked to come back goes with `team: null`, which hides it at once while zm keeps its
copy up to 30 days; a failed job is named with its reason. **Publishing to zm** (a section of each
machine's list) edits the projects file (`zm.automationProjectsSet`) and shows the claim per
project, and switches the store through `zm.automationStoreSet`, which writes `zm-automation-store.json`
beside the projects file. `Z3_AUTOMATION_STORE` still wins and the file is read at start, so that
call never changes the running server's mode and always answers `restartNeeded`; the plan carries
the saved mode (`storeFile`), and the section says when the saved store or list differs from what runs, when an env variable wins, and when the
projects file is unreadable.

The desk page (`/zm/desks/<project>/<slug>` on web, `desks/<environmentId>/<project>/<slug>` on
the phone) reads `zm.automationDesk`, zm's `GET /v0/automation-desks`: each job's health, newest
eight shared runs and blocks. It lists exceptions first (failing or paused jobs, blocks with an
alert, stale blocks, and an ask a block names), then the blocks by `order`, then the jobs on one
line with a tick strip each, folded: jobs that need a look stay open, healthy jobs with a run on
record fold under "N jobs, all healthy", and healthy jobs with no run on record (not in the shared
runs, and no last-run time in the health post) fold under a neutral "N jobs, no run recorded",
because health only means a job's settings loaded; that raises no exception. The page has no button
that decides. A job whose sharing is
off shows its health only. Anything the page cannot read (`validateBlock`, `validateRun`) is left
out and counted. With no jobs it says zm holds none on that desk yet; before homes keep their
automations in zm (and zm has the desk routes) it shows zm's own error. `/zm/desk-preview` draws
the same page on fixture data.

`zm desks snapshot <desk> -P <project> --out <file|->` renders the desk page once to one static
HTML file, for `zm ask new --attach` or a report. zm owns the page: its layout, the rule that a job
whose sharing is not `on` is left out whole, and the 1 MiB limit. `t3 zm desk-snapshot <project>
<desk> [--out file]` only runs that command (`deskSnapshot.ts`) and passes its page or summary on (with `--out` that is zm's summary text, not the old tab line); on a
zm without `desks snapshot` it says to update zm and renders nothing itself.
New and a row's title open upstream's task form (exported from `ScheduledTasksSettings.tsx`, the
one seam); the file editor stays behind New from file and Edit as file. Under the text it shows
`on.webhook.filters` as rows that rewrite the text on each edit (`@t3tools/zm-client/automationFilters`),
with the preset's own filters locked and fields suggested from the preset's and prompt's placeholders.
