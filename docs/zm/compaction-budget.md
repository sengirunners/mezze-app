# Compaction budget

Bead zm-eakh.16.58 ("build the automatic shortening", decided in Z3 on 2026-11-18). User guide:
[docs/user/long-chats.md](../user/long-chats.md).

Why: in one week on an owner's machine, Claude requests sent with more than 200,000 tokens of
context were 52.9 percent of all tokens. Compacting Opus and Fable requests above 300,000 down to
150,000 would have saved about 18 percent. Most of that context is cache reads by long-lived
coordinator and lane threads that mostly wait and re-read.

## How it works

The budget is upstream's per-instance **Auto-compact after** value (`ClaudeSettings.autoCompactWindow`),
read differently: empty means Z3's 300,000 (`packages/zm-client/src/compactionBudget.ts`), `off`
means Claude's own window, and a number is applied the way upstream applies it (flag settings,
which outrank the person's own files). Upstream's code never sees `off`: `zmClaudeCompactionOptions`
turns it into upstream's empty value when the driver creates the adapter, and carries the budget
beside the settings.

Per new Claude process, the adapter's window resolver (`resolveAutoCompactWindow`, which mirrors
Claude Code's precedence across the launch arguments' settings, the local, project and user
settings files and the environment) runs first. Only when it finds nothing of the person's, no
`CLAUDE_CODE_AUTO_COMPACT_WINDOW` anywhere and no auto-compaction switch, does it fall back to the
budget; the process then gets `CLAUDE_CODE_AUTO_COMPACT_WINDOW` in its environment. The process
environment is the lowest place Claude reads that variable, so a settings file's `env` still
replaces it, and Z3 never overwrites one the server or instance already passes. `--autocompact`
in the instance's launch arguments, which the resolver does not read, turns the budget off for
that instance. The live process remembers the window it got (`zmCompactionWindow`), and the
context meter reports from it, so the meter and the process agree until the process closes.

Two limits follow from the variable outranking every settings key. A `/autocompact` typed in a
session that runs on the budget is saved but applies from that thread's next process, not the
running one. And the resolver does not read managed (policy) settings, so a managed
`autoCompactWindow` key loses to the budget; a managed `env` entry still wins. The settings card's
status (`zm/compactionBudget/status.ts`) checks the resolver's sources in its order, minus a
project's files, since the card names no project.

Facts from Claude Code 2.1.327 and its docs (model-config, "Set the auto-compact window"): the
variable outranks `/autocompact`, `--autocompact` and `autoCompactWindow`; values run from 100,000
to 1,000,000; the window is capped at the model's context, so 300,000 changes nothing on a 200K
model; Claude compacts about 33,000 tokens short of the window. `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`
is a percentage of whatever window is in force and can only lower it; Z3 leaves it alone.

## Where it applies

Every Claude session ClaudeAdapterV2 opens: a person's thread, a delegated child and an automation
run all open their process in the adapter's `openQuery`. Not covered, on purpose:

- Z3's one-shots (`zm/claudeOneShot.ts`) and upstream's text generation are one request with no
  session, so they never compact.
- Claude cloud runs run on Anthropic's machines, which compact as the conversation nears the limit.
- zm sessions: the zm daemon starts the agent, and its create request carries no environment.

## Other providers

`ZM_COMPACTION_SUPPORT` records one decision per driver with its reason; each provider's settings
card shows it, and a test fails when a built-in driver has none. Codex has a documented size,
`model_auto_compact_token_limit`, but as a fixed count it does not cap at the model's window, so a
fixed 300,000 would make a smaller-window model compact later rather than sooner; it stays in the
person's Codex config. No other adapter has a size to set.

## Showing the cost

Bead zm-eakh.16.60: a budget nobody can see gets ignored. `zm.threadTokens`
(`zm/compactionBudget/threadTokens.ts`) answers, per environment, each unarchived thread active in
the last 7 days with its context now (the newest `tokenUsage` of the thread's active provider
thread, as the context meter picks it) and its spend (`turnTokenUsage` input, cache included, plus
output and `otherUsage`, of turns that ended in the window or still run). Thread `updated_at` moves
with every run event, so it bounds the threads read; each thread's turns come through the provider
turns' thread index, never the message tables. One read per environment serves every sidebar row
and the header, refreshed each minute.

A thread is marked when its context passes where its own session compacts (`autoCompactThreshold`,
which only Claude under a window reports) or, without one, Z3's 300,000, so a thread on `off` or on
another provider is held to the budget too: the mark is about what each message re-reads.

## Only a real session proves

That a session Z3 starts actually compacts near the budget: open a long thread on a 1M-context
model with no window of your own and watch for its compaction near 267,000 tokens of context.
