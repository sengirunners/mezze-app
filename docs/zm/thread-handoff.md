# Thread hand-off

Bead zm-eakh.16.59, built to its AGENT DECISION of 2026-11-19 (engineering defaults an owner may
reverse). User guide: [docs/user/long-chats.md](../user/long-chats.md#agent-threads-hand-off-at-milestones).

Why: in one week on an owner's machine, 49 Opus or Fable sessions that mostly waited and re-read
held 24.9 percent of all Claude tokens. Compaction ([compaction-budget.md](compaction-budget.md))
keeps such a session alive but still re-reads its summary and tail every turn. A hand-off resets
that to the work item's state.

## How it works

- **When.** At a milestone (a child bead closed or a PR merged) and only when the thread's context
  at its last turn is above 200,000 tokens (`HANDOFF_CONTEXT_TOKENS`), below the 300,000
  compaction budget so a hand-off comes first. Never on size alone.
- **Who decides.** The agent. The server cannot see beads, so it only adds a hint to a turn of a
  thread that may hand off once that thread's last measured context is above the threshold
  (`withHandoffHint`, on the turn's server note beside the restart note). The hint states the
  milestone rule; continuations and slash commands get none.
- **State.** The agent posts one bead comment headed HANDOFF STATE (goal, done, open, next step,
  live children and PRs). The server writes nothing to the work item.
- **The new thread.** `t3_thread_transfer` fork with `seedText` (`zm/handoff/handOff.ts`):
  `thread.fork` with `freshContext`, so the fork keeps the setup (project, worktree, model, modes)
  and `fork` lineage but has no `forkedFrom` and no context transfer; then its first message is the
  seed text, sent from the old thread; then the old thread settles (at its turn end when its own
  agent asks). It is not archived, and the sidebar shows the fork as any fork.
- **Which threads.** Only ones an agent started (`createdBy: agent`, `creationSource: mcp`), which
  covers threads an agent launched or forked and runs of a scheduled task an agent made; there is
  no separate scheduled creation source. A person's own thread, a delegated child (its parent
  tracks it) and a side chat never hand off; the tool refuses them.

## Not covered

- zm sessions: the zm daemon starts them outside Z3's threads, so neither the hint nor the tool
  reaches them.
- A scheduled task that keeps delivering to one thread still delivers to the old thread after a
  hand-off.
