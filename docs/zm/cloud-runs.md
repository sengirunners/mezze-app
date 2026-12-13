# Cloud runs

`cloud_run_launch`, `cloud_run_status`, `cloud_run_diff`, `cloud_run_send`, `cloud_run_cancel` and `cloud_run_environments` are MCP
tools that let an agent in a Mezze thread hand a task to an agent in a sandbox that is not this
machine, steer it with one more message, then read the result back
(code: [`apps/server/src/zm/cloudRuns/`](../../apps/server/src/zm/cloudRuns/), bead zm-eakh.16.48).
Automations and delegated agents reach them the same way. For one command on a leased box, use
[remote runs](remote-runs.md) instead.

People see the newest ten under Cloud runs in Automations, on the desktop and the phone, each with
the environment it ran in. That section reads each run's state only while it is open, because
every read asks GitHub for the run's pull request (or Codex for its task). The client RPCs are
`zm.cloudRuns` (the newest ten, or with `repo` the newest ten of one repo), `zm.cloudRunStatus`
(one run by id), `zm.cloudRunLaunch` (a run from a project's checkout), `zm.cloudRunSend` (one
more message to a run's session), `zm.cloudRunDiff` (a Codex cloud run's change), and
`zm.cloudEnvironments` with
`zm.cloudEnvironmentAdd`, `Discover`, `Capture`, `Relabel` and `Remove`.

## From the composer

A person starts one from a new draft: the composer's Run on menu lists the draft's server's cloud
environments beside its machines, one group per product (Claude cloud, then Codex cloud)
([`apps/web/src/zm/cloudRunOn/`](../../apps/web/src/zm/cloudRunOn/)). A cloud environment is not an
environment in upstream's sense (a connected server), so it never enters the connection catalog:
the group is added to upstream's pickers by seams, and send branches before it starts a thread.
Choosing one pins the draft to its machine (Auto balance would move it to another server, whose
list does not have it); choosing a machine or Auto balance leaves it. Sending calls
`zm.cloudRunLaunch` with the draft's text as the brief and clears the composer; the draft stays a
draft. While it is chosen, the composer hides its model, effort and permission controls, which a
cloud run does not use, and Send stops answering to anything they would have cleared (several
models with none selected, a permission ceiling, a provider that cannot send, attachments, a
thread's rewind or feedback upload); what still disables it is the connection, a machine change,
a project still cloning, and cloud's own refusals, each with its reason. The run starts from the
project's folder as the vendor reaches it on GitHub, not from the branch or worktree picked for a new
thread. The choice is kept per draft for the session only.

Each launch shows as a line in the composer's notice stack, under the composer, rather than a
message: there is no thread, and replies are read on claude.ai (owner decision on bead
zm-eakh.16.47.7, "a status line with a link"). The line reads its run with `zm.cloudRunStatus` from
the server that launched it, so neither moving the draft nor the list's ten-run window loses it,
and stops once the run is done, ready, failed or cancelled; a run launched over an hour ago that has not
settled (its pull request waits on a person) is read every ten minutes instead of every minute. After a reload the lines come back from the server's
runs of this project's repo (`zm.cloudRuns` with `repo`, no polling), so a server busy with other
repos does not push them out of the newest ten: its Claude and Codex cloud runs from the last 24 hours,
matched by the GitHub repo `owner/name`; a line you hid stays hidden until the next reload. What the brief cannot carry (images, files,
terminal output, preview notes, review comments, other threads, machine context, a reply) is refused before sending, as is a project with no Git
checkout and an environment removed since it was chosen. A failed launch puts the text back with
the reason in plain words; if the person has typed something new meanwhile, the line keeps the
text and offers to put it back.

A Codex cloud run's line names Codex cloud, settles on Ready or Failed from the task's own state,
and says how big its change is. **Show the diff** reads `zm.cloudRunDiff` (`codex cloud diff`) only
while it is open. Applying the change to the checkout is left out: it changes a person's files,
can conflict with what they changed since, and the task's page on chatgpt.com already offers it
(and a pull request); Message is not offered, since Codex has no way to take one (below).

## Sending a follow-up

A person, an agent or an automation can send one more message to a Claude cloud session Mezze
started: the `cloud_run_send` tool, `zm.cloudRunSend` and `CloudRuns.send(runId, message)` (one
service method behind both). A run the ledger does not know is refused; so is a target whose
adapter has no `send` (optional on the contract) and an empty message. It goes as the login the run
started with, which the run recorded; a run from before that, whose environment was removed since,
is refused, since the wrong login would not find the session. The message is never logged or kept: the ledger and logs hold no copy.
The answer says it was queued and that its reply is read on claude.ai, since Claude Code documents
no way to read a session's replies from a script. Codex cloud has no `send`: `codex cloud` offers
`exec`, `status`, `list`, `diff` and `apply`, and no way to add a message to a task, so a follow-up
is written on the task's page.

On the desktop and web clients a started run's status line in the composer and each Claude row of
Automations > Cloud runs has a **Message** button that opens a small reply box (Send, or Ctrl/Cmd+Enter),
then shows **Sent** or the failure words ([`ZmCloudRunReply.tsx`](../../apps/web/src/zm/cloudRunOn/ZmCloudRunReply.tsx)).
It needs the same permission as launching. The phone's Cloud runs list has the same button on each
Claude row; its box lives in the row and closes with it.

## Cloud environments

A run's place is one name, written the same in `target: cloud:<name>` (automation files), the
tool's `environment` and the app: a built-in target (below), where `claude-cloud` runs as the server's own Claude
login in that login's default environment (`codex-cloud` and `cursor-cloud` refuse), or a cloud environment a person named under Automations >
Cloud environments. An environment (`environments.ts`, kept in `zm-cloud-environments.json` beside
the runs) has a name, a label, the target that runs it, the login that starts it (a provider
instance of that product, whose home holds that account's sign-in, or the server's own) and the
vendor's environment id, absent for that login's default. Environments belong to one account, which
is why each names its login. Codex cloud has no default environment, so a Codex environment must
have an id, and the built-in `codex-cloud` target alone refuses to launch, saying so. Ids are opaque: they are checked only for shape, so one is never read as
a flag or a path. Removing an environment leaves tasks that name it to be refused when they fire.

A Claude environment also records the account its login was signed in to when it was added
(`account`: an opaque id that is a hash of the email, a hash of the organization id when the CLI
names one (it does not always), and a label: the email, with the organization's name when
there is one; never a token). Another email is another account; an organization tells two
accounts apart only when the CLI named one both times, so a sign-in whose organization shows up
later is not refused as another account. It comes from the CLI's own
answer, `claude auth status` run as that login (`claudeLogins.ts`), and is left out when the CLI
does not answer or nobody is signed in; Codex has no equivalent that names an account (`codex
login status` does not), so a Codex environment records nothing. Records without it keep working.
`CloudRuns.launch` compares it with a fresh `claude auth status` before anything starts and
refuses a mismatch with `cloudAccountMismatchWords` (both labels, then the two ways out: sign in
to the recorded account, or add an environment for the current one), so a person, an
automation row and `cloud_run_launch` get the same sentence. `zm.cloudEnvironments` and
`cloud_run_environments` list each environment's `account` as `{ label, now, matches }`, asked
once per login on each read (no cache: a re-login shows at once); `matches` is null when the check
could not run, which never refuses a launch. Relabelling keeps the account; an environment with
none recorded is not checked, so re-add it to protect it.

Claude Code lists a login's environments only in its interactive `/remote-env` picker, which saves
the pick to `remote.defaultEnvironmentId` in that login's user settings; there is no list command
or API. So Add offers them by name: **List this account's environments** (`zm.cloudEnvironmentDiscover`)
starts claude in a terminal as that login, types `/remote-env`, reads the picker's screen, presses
Esc and leaves, and the person picks one, which fills the id and defaults the label to its name.
Nothing is saved in the picker: Enter is sent once, to run the command, and only after the typed
command shows in claude's input (any other screen, such as a question, ignores typing and its Enter
would answer it); it is never sent inside the picker. A cold claude can drop keys typed before its input is ready, so
a command that does not show is cleared and typed again (three tries) before listing fails. The
screen is terminal text, not a contract, so every reading of it is in `claudeScreen.ts` and the
screen itself is reassembled by `terminalScreen.ts`, a small cursor-and-text emulator, never by
matching the raw byte stream. The picker is recognised by its content (name lines each followed by an
id line, or the empty state, with the cancel hint), never its title, which Claude Code rewords
between releases. A screen it cannot read is an error that carries the screen's last
lines, never an empty list; an account with none gets an empty list, and the form says it has no
cloud environments yet.

The listing has a time limit (a minute) and says why it failed, with the `claude --version` it ran
on (the form folds the screen away and says an id can still be typed or captured): claude exited, the picker never
appeared, the picker is laid out differently than this reads, or claude stopped at its "trust this
folder" question. That last one is the folder it starts in: the project used most recently, else the
server's own working directory, and Claude Code must already trust it (run claude there once and
accept). The login's environment has no parent Claude session's variables (`claudeLogins.ts`) and no
`ANTHROPIC_*` or `MCP_*` ones: with them the picker lists nothing. Capture (read the id `/remote-env`
saved in the login's settings file) and typing an id stay as fallbacks. The listing is app-only:
agents have no tool for it, since it starts a terminal session of a person's login.

Codex prints no environment list, only `codex cloud`'s interactive picker shows them, and that
picker reads ChatGPT's `backend-api/wham/environments`. So Discover and Compute
(`codexEnvironmentList.ts`) make that same read-only GET with the login's own `auth.json` sign-in
(the CODEX_HOME its `codex cloud` runs use, else `~/.codex`, so it lists the account runs
launch as), to that fixed origin with redirects and trace headers off. It never
refreshes or writes the sign-in: an expired one is reported, and running codex in that login
renews it. API-key sign-ins and managed instances are not listed.

Compute lists what each login can reach, saved or not (`zm.cloudReach`, `reach.ts`): one cache
per server, keyed by target and login, that a read refreshes in the background when its last
listing is over 30 minutes old (5 after a failure), one listing at a time. A server nobody reads
Compute on never lists. A saved environment counts as reachable when its login's last listing
names its id, and as no longer listed when a listing that worked does not; a failed listing knows
nothing, so it shows no environments. Discover needs operate permission because it lists on demand;
this read needs only read permission because it never forces a listing: the cache paces them, at
most one per login per 30 minutes whoever asks. Its names and ids are what Compute's readers see.

zm keeps its own per-project opt-in for cloud tasks (`project.toml` `[cloud]`, `zm project cloud`).
The two are separate today; nothing here reads or writes zm's.

## One contract, one adapter per target

`contract.ts` is what a target implements: the product's name for words on screen, how its result
comes back (a pull request, or its own diff), whether an environment needs an id, launch (answers a
session id and link) as one of its logins and in an environment, the logins it has, and optionally
the environments a login has (`listEnvironments`, Discover) and the environment a login picked
(Capture), live state (`running`, `waiting-on-prompt`, `ready`, `failed`, `cancelled`, with the
change's size; no adapter reports `waiting-on-prompt` today), the change itself (`diff`), a follow-up `send` and cancel. Reading or steering a run
needs its login and environment id, which each run records at launch, so removing or re-adding its
environment never reads it as another account; a run from before that falls back to its named
environment, and one removed since is refused. A target without a way to stop a session says how to
stop it by hand. Every target is in one table in `CloudRuns.ts`, with an adapter or the reason it
has none:

| Target         | Today                                                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `claude-cloud` | Launches and takes follow-up messages. No live state or cancel: Claude Code documents neither for scripts (archive from the session page). |
| `codex-cloud`  | Launches, reports state and the change's size, and reads the diff. No follow-up messages or cancel: the CLI has neither.                   |
| `cursor-cloud` | No adapter yet.                                                                                                                            |

Grok, OpenCode, Antigravity and Kiro have no cloud runtime to target.

## The result is a pull request, or Codex cloud's diff

Codex cloud reports a task's state and change, so its brief ends by asking for an account of what
was done, its status reads the task (no pull request is looked for), and an automation's run
settles from that state: Ready succeeds with the task's link and the change's size, Failed and Cancelled fail.
A Claude run's automation row succeeds when its pull request exists and fails when that pull request
was closed without merging (`settleRun.ts`).

Claude cloud reports nothing to scripts, so its brief ends by asking for one pull request
whose body carries `Z3-Run: <run id>` (any line naming both counts, however styled) and ends with
what the run did. Status finds it with
`gh pr list --search` on the run's repo and answers its URL, head SHA, state and body (without the
marker line) as the summary: `pr-opened` while it is open, `done` once merged or closed. Before
it exists the run counts as `running`, and `note` says so, since a vendor that reports nothing may
be waiting on a prompt or have ended. A launch needs a checkout of a GitHub repo, for either
target: both start from the repo as GitHub has it.

Runs are kept in `zm-cloud-runs.json` under the T3 home's userdata folder (the last 200; an
unreadable file is reported, never replaced), and a launch with `bead` comments the session link on
that work item.

## Claude Code cloud

`claude --cloud "<brief>" --permission-mode auto`, run in a pseudo-terminal because the CLI refuses
to create a session without one; a server without a terminal answers so at launch. For a named
environment with an id it adds `--settings '{"remote":{"defaultEnvironmentId":"<id>"}}'`: Claude Code
picks a new session's environment from that setting, for Anthropic-hosted (`env_`) and self-hosted
(`ccpool_`) ids alike, and reads it from `--settings` for both (`--environment` takes self-hosted ids
only). `claudeCloud.ts` builds that argv in one place. The brief must directly follow `--cloud`, or the CLI reads it as a
session to attach to. Auto is the most permissive mode a cloud session takes; bypassPermissions is
refused there. When the Claude GitHub app can reach the repo, the session starts from the branch as
pushed, else from the newest commit GitHub has, so unpushed work is not in it; the launch's `notice`
carries the CLI's line saying which (`zm.cloudRunLaunch` answers it; the composer does not show it). Without that access the CLI uploads the checkout (100 MB at
most). A failed launch answers the CLI's own words. The launch returns when the CLI exits (seconds
after the link) or a minute after the link, and fails if no link comes within 10 minutes (a
question in its terminal); Claude Code's question whether to trust a folder it has never started
in fails it at once, saying so. A session it created is recorded even if the caller gives up. It
runs as the environment's login: a Claude provider instance's binary and Claude home (without an
inherited `CLAUDE_CODE_OAUTH_TOKEN`, which would sign in as another account), or the server's own
`claude` login, as one-shot calls use, for a built-in target or an environment that names none.
The sandbox has no zm, bd or hub, so the prompt has to stand alone.

A follow-up is `claude -p --cloud <session id> --output-format json` with the message on stdin (so
one that starts with a dash is never read as a flag), as a plain child process: it needs no
terminal. It runs as the login the run's environment names (or the server's own for a built-in
target), without a parent Claude session's variables or, for a provider instance, an inherited
token. The CLI queues the message and exits without waiting; it prints `{"ok":true,...}`, or
`{"ok":false,"error":...}` for a session that is missing or archived, or, for a configuration
problem such as no sign-in, text on stderr with no JSON. Failures answer the CLI's own words, and
success is never taken from output alone (the exit code must agree). A message is at most 20,000
characters; the CLI gets a minute. `stream-json` is not supported for this.

## Codex cloud

`codex cloud` is marked experimental in its own help and needs a ChatGPT sign-in (an API key is
refused); `codexCloud.ts` drives it. `codex cloud exec --env=<id> [--branch=<branch>] -- "<brief>"`
submits a task and prints its link (`https://chatgpt.com/codex/tasks/<task id>`); the brief rides
after `--`, so one that starts with a dash is never read as a flag. Every call runs in a private
empty folder, removed after, because `codex cloud` appends to an `error.log` in its working
directory, which must not land in a person's checkout; so the checkout's branch
(`git symbolic-ref --short HEAD`) is passed explicitly, since codex would read its own folder's,
and a checkout on no branch starts from the repo's default (origin's HEAD), else main. State comes from `codex cloud list --json --env=<id>`
(each task's `status`: `pending`, `ready`, `applied` or `error`, and `summary` with files changed
and lines added and removed) and, for a task older than the list's newest 20, from
`codex cloud status <id>`, whose leading `[STATE]` tag is the state (it exits 1 for every state but
ready) and whose third line is the size. `applied` counts as ready; an answer with neither is an
error carrying the CLI's words, so a sign-in or network failure never reads as a failed task.

It runs as the environment's login: a Codex provider instance's binary with its environment and
Codex home as a new session of that instance gets it (its home setting or CODEX_HOME, its shadow
home, and for the default instance the ChatGPT account picked under Codex accounts), or the
server's own `codex` with the server's environment. A managed Codex provider is not offered: it
signs in per session through the server, and no home holds a sign-in a plain call could use. Every
call sets `NO_COLOR`, since the output is parsed. Only a real ChatGPT login proves the task link,
the list's shape and the diff end to end; tests use a stand-in codex.
