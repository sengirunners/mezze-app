# Run on a cloud computer: Claude cloud and Codex cloud

Use Claude cloud or Codex cloud if your account has access. Check your provider’s
terms and usage limits first. Add an environment, then choose it under **Run on**
in a new thread or name it in an automation file.

## Before you start

1. **Claude: connect GitHub to your Claude account.** Go to claude.ai/connect-github, or run
   `/web-setup` in Claude Code. Without it Claude cannot clone a private repository and no pull
   request comes back.
2. **Codex: make a Codex cloud environment for the repository** at chatgpt.com/codex. An account
   with none has nothing to send a task to.
3. **Claude: let Claude Code trust the project's folder.** Run `claude` in it once and accept its
   "trust this folder" question. Until then Claude Code stops at that question and the run never
   starts.

Both also need the project to be a Git checkout of a repository on GitHub, and Claude Code (or
`codex login` with a ChatGPT sign-in, not an API key) to be signed in on the machine that runs the
Mezze app server. Codex cloud is marked experimental in Codex's own help.

## Add an environment

The **Run on** menu shows a cloud group only once the server has an environment for it, so add the
first one under **Automations > Cloud environments**:

1. Choose **Claude cloud** or **Codex cloud**.
2. Give it a name (up to 40 lowercase letters, digits and dashes; this is what an automation file
   uses) and, if you like, a label (what menus show).
3. Pick the account: this server's own login, or a Claude or Codex provider you set up under
   **Settings > Providers**.
4. Pick the environment by name, or type its id.
   - Claude: press **List this account's environments** and choose one. The Mezze app starts Claude Code
     as that account for a few seconds, opens its own `/remote-env` picker and reads the names;
     nothing is changed in Claude Code. A new Claude Code release can reword that screen and make
     listing fail; the error says so. Typing the id still works, and so does **Capture**, which
     reads the environment you last picked with `/remote-env` in a terminal. Leave the id empty
     to use the account's default environment.
   - Codex: Codex has no default environment, so an id is required. The list button reads the
     environments your ChatGPT account has, and the id you pick fills in.
5. Press **Add**.

The **Compute** panel lists the environments each account can reach, whether or not you have added them.

## If you use more than one Claude account

A Claude cloud environment belongs to the Claude account that was signed in when you added it.
The Mezze app asks Claude Code which account that was (`claude auth status`) and remembers the account's
email, and the organization's name if it has one; it never keeps a password or token. If you later
sign Claude Code in to a different account (to use another plan's limits, for example), that
environment is no longer yours to run in, and Claude would answer with an error that has nothing to do
with accounts, such as one about GitHub not being connected.

So the Mezze app checks first. **Run on** marks such an environment "(other Claude account)", Automations >
Cloud environments says which account it belongs to and which one is signed in now, and a run
into it is not started: it says the environment belongs to another Claude account than the one
Claude Code is signed in to, naming both. Either sign Claude Code in to the account named, or add
an environment from the account that is signed in now. Automations that target it fail with the
same words.

Environments added before this was recorded, and Codex cloud environments, are not checked. If
Claude Code does not answer when the Mezze app asks, the run starts as it always has and nothing is claimed.

## Send work

1. Start a new thread in the project and open **Run on** in the composer.
2. Pick the environment under **Claude cloud** or **Codex cloud**.
3. Write the task and send it.

Only your text goes. The cloud computer cannot see your machine, its files or terminals, or your
other threads, so describe everything it needs. Images, files, terminal output, preview notes,
review comments, other threads, machine context and a reply to a message are refused before sending, with the
reason; remove them or put what matters in the text. While a cloud environment is chosen, the
composer hides its model, effort and permission controls, because the cloud session does not use
them.

The task starts from the project's repository as GitHub has it, on the branch the project's folder
has checked out, as pushed. Commits you have not pushed are not in it. The branch or worktree
picked for a new thread does not change this.

The composer clears and a status line appears under it. To send the next message to a machine again,
pick that machine under **Run on**.

## Read the status line

The line names the product and the environment, then where the run is.

**Claude cloud**

- **Starting**, then **Running**. Claude does not report its progress to the Mezze app, so **Running**
  means no pull request has been found yet: the session may still be working, waiting for you on
  claude.ai, or may have ended without one.
- **Pull request open** once Claude opens one, and **Done** once it is merged or closed.
- **Open session** opens the session on claude.ai; **Pull request** opens the pull request.

**Codex cloud**

- **Running**, then **Ready** with the size of the change (for example +12 −3 in 2 files), or
  **Failed**.
- **Show the diff** reads the change. **Open task** opens the task on chatgpt.com, where you can
  apply the change or make a pull request from it. The Mezze app does not apply it to your folder.

**Could not read** means the server could not read the run's state. **Hide this status** hides a line. After a reload, this project's runs from the last day come back as
status lines (from the server's newest ten). Every run is listed under **Automations > Cloud runs**,
on the desktop and the phone, with the environment it ran in.

## Send a follow-up

A Claude cloud session takes follow-up messages. Press **Message** on its status line or on its
row under **Automations > Cloud runs** (on the phone too), write it and press **Send** (Ctrl or
Cmd+Enter works on the desktop). It
goes to the same session as the same Claude account, and shows **Sent** once Claude Code has queued
it. Messages are plain text up to 20,000 characters.

The Mezze app does not wait for an answer and cannot show it: **Open session** and read the reply on
claude.ai.

Codex cloud has no follow-up message here: write it on the task's page.

## Use it from an automation

In an automation file, name the environment as the task's target:

```markdown
---
name: nightly-dependency-check
on: daily around 05:00 America/Los_Angeles
target: cloud:team-pool
timeout-minutes: 120
project: <project id>
---

Update the patch versions of our dependencies, run the tests, and say what changed.
```

`team-pool` is the environment's name. The task's project supplies the repository, and the task
starts no thread. Saving the file refuses a name the server does not know, and lists the ones it does.
`target: cloud:claude-cloud` runs as the server's own Claude login in its default environment; for
Codex name an environment, since the built-in `codex-cloud` has no default one.

The run's row settles when the pull request opens (with its link and summary) or, for Codex, when
the task is ready (with its link and the size of the change). It fails if the pull request is closed
without merging, if Codex reports the task failed, or if there is no result by `timeout-minutes`
(24 hours when unset).

## What it cannot do

- Replies are read on claude.ai. The Mezze app shows the status line, not the conversation.
- Nothing in the Mezze app reads or stops a Claude session from outside; to stop one, archive it on its page.
- Codex cloud takes no follow-up message and cannot be stopped from the Mezze app.
- The Claude environment list reads Claude Code's own picker, so it can fail after a Claude Code
  update. Typing the id still works.

## When something goes wrong

If the run cannot start, your text comes back to the composer with the reason (or, if you have
already typed something new, the status line offers **Put the text back**).

| It says                                                                                                          | What to do                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| GitHub isn't connected to the Claude account | Connect GitHub at claude.ai/connect-github, or run `/web-setup` in Claude Code, then send again.                  |
| Claude Code doesn't trust this project's folder yet                                                              | Run `claude` in the folder once and accept the question, then send again.                                         |
| Claude Code isn't signed in on this server                                                                       | Sign in to Claude Code on that machine, then send again.                                                          |
| This server can't open a terminal                                                                                | Claude Code needs a terminal to start a cloud session; run the server where one is available.                     |
| Codex isn't signed in to a ChatGPT account on this server                                                        | Run `codex login` there with ChatGPT, then send again.                                                            |
| The ChatGPT account has no Codex cloud environment with that id                                                  | Check the id under **Automations > Cloud environments**, and that the environment exists at chatgpt.com/codex.    |
| Codex cloud has no default environment                                                                           | Add a Codex environment with its id and run there.                                                                |
| The environment belongs to another Claude account than the one Claude Code is signed in to now                   | Sign Claude Code in to the account it names, or add an environment for the account signed in now.                 |
| That cloud environment was removed, or is gone                                                                   | Choose another under **Run on**.                                                                                  |
| Claude cloud needs a Git checkout (or: this project's checkout isn't a GitHub repository)                        | A cloud run needs one: its result comes back as a pull request there.                                             |
| Claude Code did not show its environment list, or its picker is not laid out the way the Mezze app reads         | Type the environment's id instead.                                                                                |
| Claude Code stops at its "trust this folder" question before it can list environments                            | Run `claude` once in your most recently used project's folder and accept.                                         |
| Not sent, followed by Claude Code's own words (an archived or missing session)                                   | Nothing can be sent to it; read what it did on claude.ai.                                                         |
| The connection dropped before the server answered                                                                | The run or message may have gone. Look under **Automations > Cloud runs**, or on claude.ai, before sending again. |
