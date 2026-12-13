# Remote runs

`remote_run` is an MCP tool that lets an agent in a Mezze thread run a command, such as a test suite or a
build, on a leased remote machine instead of this machine. It drives the
[Crabbox](https://github.com/openclaw/crabbox) CLI, which owns providers, SSH keys, host-key pinning,
syncing and cleanup (code: [`apps/server/src/zm/runners/`](../../apps/server/src/zm/runners/)).

One call:

1. leases a box with `crabbox warmup --slug … --keep` from the thread's checkout, unless a warm one
   for the same checkout, provider, class and arch is idle;
2. runs `crabbox run --id … --timing-json -- sh -c …`, which syncs the checkout as it is
   (uncommitted and untracked files too, ignored files not) and runs the command in the thread's
   subfolder. The command reaches crabbox as one argument and is only interpreted on the box;
3. returns the exit code and the last 20,000 characters of output; the full output is in
   `zm-runner-logs/` under the T3 home's userdata folder.

The lease stays warm for the next run until it is idle for 10 minutes, unless the call passes
`keepWarm: false`. Crabbox's own idle timeout is set to 15 minutes, so a reused lease is never one
Crabbox is about to expire. A run that fails in Crabbox rather than in the command (no timing record,
or an `errorKind` other than `command-exit`) returns an error with the output tail instead of an exit
code, and gets `crabbox stop`; so does a run that times out or is interrupted. Stopping Mezze stops every
lease it holds.

Every lease Mezze may hold is listed in `zm-runner-leases.json` in the userdata folder, from before
warmup starts (by slug) until `crabbox stop` succeeds (by id). At start, Mezze stops whatever a crash or
a failed stop left there, and retries for a day before logging that a lease needs stopping by hand.
Some providers keep billing a machine Crabbox's idle guard only powered off. Mezze does not run
`crabbox cleanup`, which sweeps every untracked Crabbox machine, not just Mezze's.

## Setup

Install Crabbox on the machine running Mezze (`brew install openclaw/tap/crabbox`) and pick a provider
in its config (`crabbox providers recommend`, then `crabbox config`). Provider credentials live in
Crabbox's config, not Mezze's. The tool's `provider`, `class` and `arch` pass straight through to
`crabbox warmup`; without them Crabbox's config decides.

## Limits

- The tool returns when the command ends; output is not streamed into the agent's context while it
  runs. Watch the log file for progress.
- Only git checkouts can be synced. Artifacts are not copied back.
